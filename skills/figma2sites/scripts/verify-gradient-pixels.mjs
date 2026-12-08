import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const args = process.argv.slice(2);

function argOf(name, fallback) {
  const index = args.indexOf(name);
  if (index === -1) return fallback;
  return args[index + 1];
}

const designPath = argOf('--design', null);
const htmlPath = argOf('--html', null);
const cdpEndpoint = argOf('--cdp', process.env.FIGMA_CDP_ENDPOINT || null);
const colorTolerance = Number(argOf('--tolerance', '12'));
const sampleCount = Number(argOf('--samples', '9'));

if (!designPath || !htmlPath) {
  console.error('Usage: verify-gradient-pixels.mjs --design <node.json> --html <index.html> --cdp <endpoint> [--tolerance 12] [--samples 9]');
  process.exit(1);
}

if (!cdpEndpoint) {
  console.error('缺少 CDP 端点：传 --cdp <endpoint> 或设 FIGMA_CDP_ENDPOINT');
  process.exit(1);
}

const design = JSON.parse(fs.readFileSync(designPath, 'utf8'));

function collectEntries(root) {
  const entries = [];
  (function walk(node, ancestors) {
    if (!node) return;
    entries.push({ node, ancestors });
    if (Array.isArray(node.children)) {
      node.children.forEach((child) => walk(child, ancestors.concat([node])));
    }
  })(root, []);
  return entries;
}

function hasHiddenAncestor(ancestors) {
  return ancestors.some((ancestor) => ancestor.visible === false);
}

const vectorTypes = ['VECTOR', 'BOOLEAN_OPERATION', 'ELLIPSE', 'LINE', 'STAR', 'REGULAR_POLYGON'];

function interpolateStops(stops, t) {
  if (stops.length === 0) return null;
  const sorted = stops.slice().sort((a, b) => a.position - b.position);
  if (t <= sorted[0].position) return sorted[0].color;
  if (t >= sorted[sorted.length - 1].position) return sorted[sorted.length - 1].color;

  for (let index = 0; index < sorted.length - 1; index += 1) {
    const left = sorted[index];
    const right = sorted[index + 1];
    if (t < left.position || t > right.position) continue;
    const span = right.position - left.position;
    if (span <= 0.0001) return right.color;
    const ratio = (t - left.position) / span;
    return {
      r: left.color.r + (right.color.r - left.color.r) * ratio,
      g: left.color.g + (right.color.g - left.color.g) * ratio,
      b: left.color.b + (right.color.b - left.color.b) * ratio,
      a: (left.color.a === undefined ? 1 : left.color.a) + ((right.color.a === undefined ? 1 : right.color.a) - (left.color.a === undefined ? 1 : left.color.a)) * ratio
    };
  }
  return sorted[sorted.length - 1].color;
}

function expectedColorAt(fill, nodeWidth, nodeHeight, ratioX, ratioY) {
  const rawHandles = fill.gradientHandlePositions || [];
  const rawStops = (fill.gradientStops || []).map((stop) => ({
    position: stop.position,
    color: {
      r: Math.round(stop.color.r * 255),
      g: Math.round(stop.color.g * 255),
      b: Math.round(stop.color.b * 255),
      a: stop.color.a === undefined ? 1 : stop.color.a
    }
  }));
  if (rawHandles.length < 2 || rawStops.length === 0) return null;

  if (fill.type === 'GRADIENT_RADIAL' || fill.type === 'GRADIENT_DIAMOND') {
    const center = rawHandles[0];
    const edge = rawHandles[1];
    const rawRadiusX = Math.abs(edge.x - center.x) * nodeWidth;
    const rawRadiusY = Math.abs(edge.y - center.y) * nodeHeight;
    const radiusX = rawRadiusX > 0.5 ? rawRadiusX : Math.max(rawRadiusY, 0.5);
    const radiusY = rawRadiusY > 0.5 ? rawRadiusY : radiusX;
    const offsetX = (ratioX - center.x) * nodeWidth;
    const offsetY = (ratioY - center.y) * nodeHeight;
    const ratio = Math.sqrt((offsetX / radiusX) * (offsetX / radiusX) + (offsetY / radiusY) * (offsetY / radiusY));
    return interpolateStops(rawStops, ratio);
  }

  if (fill.type === 'GRADIENT_ANGULAR') {
    const center = rawHandles[0];
    const edge = rawHandles[1];
    const startAngleDegrees = (Math.atan2((edge.y - center.y) * nodeHeight, (edge.x - center.x) * nodeWidth) * 180) / Math.PI + 90;
    const offsetX = (ratioX - center.x) * nodeWidth;
    const offsetY = (ratioY - center.y) * nodeHeight;
    if (Math.abs(offsetX) < 0.5 && Math.abs(offsetY) < 0.5) return null;
    const cssAngleDegrees = (Math.atan2(offsetX, -offsetY) * 180) / Math.PI;
    let ratio = (cssAngleDegrees - startAngleDegrees) / 360;
    while (ratio < 0) ratio += 1;
    while (ratio >= 1) ratio -= 1;
    return interpolateStops(rawStops, ratio);
  }

  const rawStart = rawHandles[0];
  const rawEnd = rawHandles[1];
  const isVertical = Math.abs(rawStart.x - rawEnd.x) < 0.001;
  const isReversed = isVertical && rawStart.y > rawEnd.y;

  const start = isReversed ? rawEnd : rawStart;
  const end = isReversed ? rawStart : rawEnd;
  const stops = isReversed
    ? rawStops.slice().reverse().map((stop) => ({ position: 1 - stop.position, color: stop.color }))
    : rawStops;

  const vectorX = (end.x - start.x) * nodeWidth;
  const vectorY = (end.y - start.y) * nodeHeight;
  const lengthSquared = vectorX * vectorX + vectorY * vectorY;
  if (lengthSquared < 0.0001) return null;

  const pointX = ratioX * nodeWidth;
  const pointY = ratioY * nodeHeight;
  const fromStartX = pointX - start.x * nodeWidth;
  const fromStartY = pointY - start.y * nodeHeight;
  const projection = (fromStartX * vectorX + fromStartY * vectorY) / lengthSquared;

  return interpolateStops(stops, projection);
}

function compositeOver(foreground, background) {
  const alpha = foreground.a;
  const baseAlpha = background.a === undefined ? 1 : background.a;
  const outAlpha = alpha + baseAlpha * (1 - alpha);
  if (outAlpha <= 0.0001) return { r: 0, g: 0, b: 0, a: 0 };
  return {
    r: Math.round((foreground.r * alpha + background.r * baseAlpha * (1 - alpha)) / outAlpha),
    g: Math.round((foreground.g * alpha + background.g * baseAlpha * (1 - alpha)) / outAlpha),
    b: Math.round((foreground.b * alpha + background.b * baseAlpha * (1 - alpha)) / outAlpha),
    a: Math.round(outAlpha * 1000) / 1000
  };
}

function findBackdropColor(entry) {
  let backdrop = { r: 255, g: 255, b: 255, a: 1 };

  for (const ancestor of entry.ancestors) {
    if (!ancestor || ancestor.visible === false) continue;
    const ancestorFills = (ancestor.fills || []).filter((fill) => fill && fill.visible !== false);
    if (ancestorFills.some((fill) => fill.type === 'IMAGE')) {
      return { r: null, g: null, b: null, a: 1, hasImage: true };
    }
    if (ancestorFills.some((fill) => fill.type && String(fill.type).indexOf('GRADIENT') === 0)) {
      return { r: null, g: null, b: null, a: 1, hasGradientAncestor: true };
    }
    const solidFill = ancestorFills.find((fill) => fill.type === 'SOLID');
    if (!solidFill || !solidFill.color) continue;

    const ancestorOpacity = ancestor.opacity === undefined ? 1 : ancestor.opacity;
    const fillAlpha = (solidFill.color.a === undefined ? 1 : solidFill.color.a) * (solidFill.opacity === undefined ? 1 : solidFill.opacity) * ancestorOpacity;

    const layer = {
      r: Math.round(solidFill.color.r * 255),
      g: Math.round(solidFill.color.g * 255),
      b: Math.round(solidFill.color.b * 255),
      a: fillAlpha
    };
    backdrop = compositeOver(layer, backdrop);
  }

  const ownFills = (entry.node.fills || []).filter((fill) => fill && fill.visible !== false);
  const gradientIndex = ownFills.findIndex((fill) => fill.type && String(fill.type).indexOf('GRADIENT') === 0);
  const solidBelowGradient = ownFills
    .slice(0, gradientIndex < 0 ? ownFills.length : gradientIndex)
    .filter((fill) => fill.type === 'SOLID' && fill.color);

  for (const fill of solidBelowGradient) {
    const nodeOpacity = entry.node.opacity === undefined ? 1 : entry.node.opacity;
    const fillAlpha = (fill.color.a === undefined ? 1 : fill.color.a) * (fill.opacity === undefined ? 1 : fill.opacity) * nodeOpacity;
    backdrop = compositeOver(
      {
        r: Math.round(fill.color.r * 255),
        g: Math.round(fill.color.g * 255),
        b: Math.round(fill.color.b * 255),
        a: fillAlpha
      },
      backdrop
    );
  }

  return backdrop;
}

function hasImageSiblingUnderneath(entry) {
  const ancestors = entry.ancestors;
  if (ancestors.length === 0) return false;
  const parent = ancestors[ancestors.length - 1];
  if (!parent || !Array.isArray(parent.children)) return false;

  const selfBox = entry.node.absoluteBoundingBox;
  if (!selfBox) return false;

  const selfIndex = parent.children.findIndex((child) => child && child.id === entry.node.id);
  if (selfIndex <= 0) return false;

  for (let index = 0; index < selfIndex; index += 1) {
    const sibling = parent.children[index];
    if (!sibling || sibling.visible === false) continue;
    const siblingFills = (sibling.fills || []).filter((fill) => fill && fill.visible !== false);
    if (!siblingFills.some((fill) => fill.type === 'IMAGE')) continue;

    const siblingBox = sibling.absoluteBoundingBox;
    if (!siblingBox) continue;
    const overlapX = Math.min(selfBox.x + selfBox.width, siblingBox.x + siblingBox.width) - Math.max(selfBox.x, siblingBox.x);
    const overlapY = Math.min(selfBox.y + selfBox.height, siblingBox.y + siblingBox.height) - Math.max(selfBox.y, siblingBox.y);
    if (overlapX > 1 && overlapY > 1) return true;
  }
  return false;
}

const entries = collectEntries(design);

const gradientTargets = [];
for (const entry of entries) {
  const node = entry.node;
  if (node.visible === false || hasHiddenAncestor(entry.ancestors)) continue;
  if (node.isMask === true) continue;
  const box = node.absoluteBoundingBox || {};
  const width = box.width || 0;
  const height = box.height || 0;
  if (width < 20 || height < 20) continue;
  if (vectorTypes.indexOf(node.type) >= 0) continue;
  if (Array.isArray(node.children) && node.children.length > 0) continue;

  const gradientFill = (node.fills || []).find((fill) => fill && fill.type && String(fill.type).indexOf('GRADIENT') === 0 && fill.visible !== false);
  if (!gradientFill) continue;

  gradientTargets.push({ node, entry, fill: gradientFill, width, height });
}

if (gradientTargets.length === 0) {
  console.log('=== 渐变像素门禁（R-8.18）===');
  console.log('该设计稿没有需要像素验证的渐变容器（矢量渐变已转 SVG）。');
  console.log('');
  console.log('SKIP 0 / 0');
  process.exit(2);
}

async function fetchJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error('HTTP ' + response.status + ' for ' + url);
  return response.json();
}

class CdpSession {
  constructor(webSocketUrl) {
    this.webSocketUrl = webSocketUrl;
    this.nextId = 1;
    this.pending = new Map();
  }

  async connect() {
    await new Promise((resolve, reject) => {
      this.socket = new WebSocket(this.webSocketUrl);
      this.socket.onopen = () => resolve();
      this.socket.onerror = () => reject(new Error('WebSocket error'));
      this.socket.onmessage = (event) => {
        const message = JSON.parse(event.data);
        if (message.id && this.pending.has(message.id)) {
          const { resolve: resolveCall, reject: rejectCall } = this.pending.get(message.id);
          this.pending.delete(message.id);
          if (message.error) rejectCall(new Error(message.error.message));
          else resolveCall(message.result);
        }
      };
    });
  }

  send(method, params, timeoutMilliseconds) {
    const id = this.nextId;
    this.nextId += 1;
    const effectiveTimeout = typeof timeoutMilliseconds === 'number' ? timeoutMilliseconds : 60000;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error('CDP 调用超时（' + effectiveTimeout + 'ms）: ' + method));
        }
      }, effectiveTimeout);
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        }
      });
      this.socket.send(JSON.stringify({ id, method, params: params || {} }));
    });
  }

  close() {
    if (this.socket) this.socket.close();
  }
}

const gridSize = Math.max(2, Math.round(Math.sqrt(sampleCount)));

const samplePlan = [];
let imageBackdropCount = 0;
let gradientAncestorCount = 0;
let maskedOutPointCount = 0;

function maskRangeOf(node, entry) {
  if (!entry || !Array.isArray(entry.ancestors)) return null;
  const parent = entry.ancestors[entry.ancestors.length - 1];
  if (!parent || !Array.isArray(parent.children)) return null;
  const maskNode = parent.children.find((child) => child && child.isMask === true);
  if (!maskNode) return null;
  const maskBox = maskNode.absoluteBoundingBox || {};
  if ((maskBox.width || 0) < 1 || (maskBox.height || 0) < 1) return null;
  return { box: maskBox, type: maskNode.type };
}

function isInsideMaskRange(maskRange, node, ratioX, ratioY) {
  const maskBox = maskRange.box;
  const nodeBox = node.absoluteBoundingBox || {};
  const nodeWidth = nodeBox.width || 0;
  const nodeHeight = nodeBox.height || 0;
  if (nodeWidth < 1 || nodeHeight < 1) return true;
  const pointX = (nodeBox.x || 0) + ratioX * nodeWidth;
  const pointY = (nodeBox.y || 0) + ratioY * nodeHeight;
  const tolerance = 0.5;
  if (maskRange.type === 'ELLIPSE') {
    const centerX = (maskBox.x || 0) + (maskBox.width || 0) / 2;
    const centerY = (maskBox.y || 0) + (maskBox.height || 0) / 2;
    const radiusX = (maskBox.width || 0) / 2;
    const radiusY = (maskBox.height || 0) / 2;
    const normalizedX = (pointX - centerX) / radiusX;
    const normalizedY = (pointY - centerY) / radiusY;
    return normalizedX * normalizedX + normalizedY * normalizedY <= 1;
  }
  return pointX >= (maskBox.x || 0) - tolerance
    && pointX <= (maskBox.x || 0) + (maskBox.width || 0) + tolerance
    && pointY >= (maskBox.y || 0) - tolerance
    && pointY <= (maskBox.y || 0) + (maskBox.height || 0) + tolerance;
}
for (const target of gradientTargets) {
  const backdrop = findBackdropColor(target.entry);
  if (backdrop.hasImage || hasImageSiblingUnderneath(target.entry)) {
    imageBackdropCount += 1;
    continue;
  }
  if (backdrop.hasGradientAncestor) {
    gradientAncestorCount += 1;
    continue;
  }
  const nodeOpacity = target.node.opacity === undefined ? 1 : target.node.opacity;
  const fillOpacity = target.fill.opacity === undefined ? 1 : target.fill.opacity;
  const effectiveOpacity = nodeOpacity * fillOpacity;

  const edgeInset = 0.06;
  const maskRange = maskRangeOf(target.node, target.entry);

  const points = [];
  let maskedOutCount = 0;
  for (let row = 0; row < gridSize; row += 1) {
    for (let column = 0; column < gridSize; column += 1) {
      const rawRatioX = gridSize === 1 ? 0.5 : column / (gridSize - 1);
      const rawRatioY = gridSize === 1 ? 0.5 : row / (gridSize - 1);
      const ratioX = edgeInset + rawRatioX * (1 - 2 * edgeInset);
      const ratioY = edgeInset + rawRatioY * (1 - 2 * edgeInset);
      if (maskRange && !isInsideMaskRange(maskRange, target.node, ratioX, ratioY)) {
        maskedOutCount += 1;
        continue;
      }
      const raw = expectedColorAt(target.fill, target.width, target.height, ratioX, ratioY);
      if (!raw) continue;
      const withOpacity = { r: raw.r, g: raw.g, b: raw.b, a: raw.a * effectiveOpacity };
      const expected = compositeOver(withOpacity, backdrop);
      points.push({ ratioX, ratioY, expected, backdrop });
    }
  }
  if (maskedOutCount > 0) maskedOutPointCount += maskedOutCount;
  samplePlan.push({ id: target.node.id, width: target.width, height: target.height, points });
}

const planJson = JSON.stringify(samplePlan);

const captureExpression = `(async () => {
  const plan = ${planJson};
  const results = [];

  for (const item of plan) {
    const element = document.querySelector('[data-id="' + item.id + '"]');
    if (!element) { results.push({ id: item.id, missing: true }); continue; }

    const rect = element.getBoundingClientRect();
    const samples = [];
    let occludedCount = 0;
    let imageCoveredCount = 0;

    const imageRects = [...document.querySelectorAll('img[data-id]')].map((image) => {
      const imageRect = image.getBoundingClientRect();
      return { left: imageRect.left, top: imageRect.top, right: imageRect.right, bottom: imageRect.bottom };
    });

    for (const point of item.points) {
      const clientX = rect.left + rect.width * point.ratioX;
      const clientY = rect.top + rect.height * point.ratioY;

      const coveredByImage = imageRects.some(
        (imageRect) => clientX >= imageRect.left && clientX <= imageRect.right && clientY >= imageRect.top && clientY <= imageRect.bottom
      );
      if (coveredByImage) {
        imageCoveredCount += 1;
        continue;
      }

      const topElement = document.elementFromPoint(clientX, clientY);
      const isCovered = topElement !== element && !element.contains(topElement);
      if (isCovered) {
        occludedCount += 1;
        continue;
      }
      samples.push({
        ratioX: point.ratioX,
        ratioY: point.ratioY,
        expected: point.expected,
        clientX: clientX + window.scrollX,
        clientY: clientY + window.scrollY
      });
    }
    results.push({
      id: item.id,
      rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
      samples,
      occludedCount,
      imageCoveredCount,
      totalCount: item.points.length
    });
  }
  return results;
})()`;

async function main() {
  const pageTargets = await fetchJson(cdpEndpoint + '/json/list');
  const pageTarget = pageTargets.find((target) => target.type === 'page');
  if (!pageTarget) throw new Error('没有可用的 page target');

  const session = new CdpSession(pageTarget.webSocketDebuggerUrl);
  await session.connect();

  try {
    await session.send('Page.enable');

    const designRootBox = design.absoluteBoundingBox || {};
    const rawWidth = Math.round(designRootBox.width || 375);
    const rawHeight = Math.round(designRootBox.height || 812);
    const screenshotHeightLimit = 6800;
    const viewportWidth = Math.min(4000, Math.max(200, rawWidth));
    const viewportHeight = Math.min(screenshotHeightLimit, Math.max(200, rawHeight));

    if (rawHeight > screenshotHeightLimit) {
      console.log('=== 画板过高（R-8.18.9）===');
      console.log('设计稿高度 ' + rawHeight + 'px 超过截图上限 ' + screenshotHeightLimit + 'px，像素采样不可信。');
      console.log('');
      console.log('SKIP 0 / 0');
      process.exit(2);
    }

    await session.send('Emulation.setDeviceMetricsOverride', {
      width: viewportWidth,
      height: viewportHeight,
      deviceScaleFactor: 1,
      mobile: false
    });

    const fileUrl = pathToFileURL(path.resolve(htmlPath)).href;
    await session.send('Page.navigate', { url: fileUrl });

    let ready = false;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      const probe = await session.send('Runtime.evaluate', {
        expression: `(document.readyState === 'complete' && document.querySelector('[data-id]')) ? 'ready' : 'waiting'`,
        returnByValue: true
      });
      if (probe && probe.result && probe.result.value === 'ready') {
        ready = true;
        break;
      }
    }
    if (!ready) throw new Error('页面未就绪');

    const animationsSettled = await session.send('Runtime.evaluate', {
      expression: `(async () => {
        const allAnimations = document.getAnimations();

        for (const animation of allAnimations) {
          if (animation.playState === 'running') {
            try {
              animation.finish();
            } catch (error) {
              // 无限循环动画不能 finish，跳过
            }
          }
        }

        await new Promise((resolve) => setTimeout(resolve, 250));

        const rootElement = document.querySelector('[data-id]');
        const beforeTop = rootElement ? rootElement.getBoundingClientRect().top : 0;
        await new Promise((resolve) => setTimeout(resolve, 200));
        const afterTop = rootElement ? rootElement.getBoundingClientRect().top : 0;

        const remaining = document.getAnimations().filter((animation) => animation.playState === 'running');

        return {
          rootTopBefore: Math.round(beforeTop * 100) / 100,
          rootTopAfter: Math.round(afterTop * 100) / 100,
          isStable: Math.abs(beforeTop - afterTop) < 0.5,
          stillRunning: remaining.length,
          totalAnimations: allAnimations.length
        };
      })()`,
      returnByValue: true,
      awaitPromise: true
    });
    const settleInfo = animationsSettled && animationsSettled.result ? animationsSettled.result.value : { stillRunning: 0, isStable: true, rootTopAfter: 0 };

    if (!settleInfo.isStable) {
      console.log('=== 布局不稳定（R-8.18.5）===');
      console.log('根节点位置在 200ms 内从 ' + settleInfo.rootTopBefore + ' 变为 ' + settleInfo.rootTopAfter + '，采样坐标不可信。');
      console.log('');
      console.log('SKIP 0 / 0');
      process.exit(2);
    }

    if (settleInfo.stillRunning > 0) {
      console.log('提示：' + settleInfo.stillRunning + ' / ' + settleInfo.totalAnimations + ' 个动画仍在运行（无限循环，不影响静态采样）');
    }
    console.log('根节点稳定位置: top=' + settleInfo.rootTopAfter);

    const capture = await session.send('Runtime.evaluate', { expression: captureExpression, returnByValue: true, awaitPromise: true });
    const captureResult = capture && capture.result ? capture.result.value : null;
    if (!captureResult) throw new Error('采样坐标获取失败');

    const screenshot = await session.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    const imageBuffer = Buffer.from(screenshot.data, 'base64');

    const findings = [];
    let comparedPoints = 0;
    let occludedPoints = 0;
    let imageCoveredPoints = 0;

    const { decodePng, readPixel } = await import('./png-decoder.mjs');
    const decoded = decodePng(imageBuffer);

    const maxSampleX = Math.max(...captureResult.flatMap((item) => (item.samples || []).map((sample) => sample.clientX)));
    const maxSampleY = Math.max(...captureResult.flatMap((item) => (item.samples || []).map((sample) => sample.clientY)));
    if (maxSampleX > decoded.width || maxSampleY > decoded.height) {
      console.log('=== 坐标系不一致（R-8.18.4）===');
      console.log('截图为 ' + decoded.width + 'x' + decoded.height + '，但采样坐标最大到 (' + Math.round(maxSampleX) + ',' + Math.round(maxSampleY) + ')。');
      console.log('说明设备度量覆盖未生效，像素比对不可信。');
      console.log('');
      console.log('SKIP 0 / 0');
      process.exit(2);
    }

    for (const item of captureResult) {
      if (item.missing) {
        findings.push({ kind: 'gradient-node-missing', id: item.id, detail: '产物里找不到该节点' });
        continue;
      }
      if (item.occludedCount !== undefined && item.occludedCount > 0) {
        occludedPoints += item.occludedCount;
      }
      if (item.imageCoveredCount !== undefined && item.imageCoveredCount > 0) {
        imageCoveredPoints += item.imageCoveredCount;
      }
      for (const sample of item.samples) {
        if (!sample.expected) continue;
        const pixelX = Math.round(sample.clientX);
        const pixelY = Math.round(sample.clientY);
        const pixel = readPixel(decoded, pixelX, pixelY);
        if (!pixel) continue;
        comparedPoints += 1;

        const distance = Math.sqrt(
          Math.pow(pixel.r - sample.expected.r, 2) +
          Math.pow(pixel.g - sample.expected.g, 2) +
          Math.pow(pixel.b - sample.expected.b, 2)
        );
        const alphaDelta = Math.abs(pixel.a - sample.expected.a);

        if (distance > colorTolerance || alphaDelta > 0.1) {
          findings.push({
            kind: 'gradient-pixel-mismatch',
            id: item.id,
            detail:
              '位置 (' + Math.round(sample.ratioX * 100) + '%, ' + Math.round(sample.ratioY * 100) + '%) ' +
              '期望 rgba(' + Math.round(sample.expected.r) + ',' + Math.round(sample.expected.g) + ',' + Math.round(sample.expected.b) + ',' + Math.round(sample.expected.a * 100) / 100 + ') ' +
              '实际 rgba(' + pixel.r + ',' + pixel.g + ',' + pixel.b + ',' + Math.round(pixel.a * 100) / 100 + ') ' +
              '距离=' + Math.round(distance)
          });
        }
      }
    }

    const grouped = {};
    for (const finding of findings) {
      grouped[finding.kind] = (grouped[finding.kind] || 0) + 1;
    }

    console.log('=== 渐变像素门禁（R-8.18）===');
    console.log('渐变容器: ' + gradientTargets.length);
    console.log('跳过（背景含图片，无法计算合成色）: ' + imageBackdropCount);
    console.log('跳过（祖先链含渐变，无法计算合成色）: ' + gradientAncestorCount);
    console.log('采样点数: ' + comparedPoints + '（每节点 ' + gridSize + 'x' + gridSize + ' 网格）');
    console.log('被遮挡跳过: ' + occludedPoints + '（上层元素覆盖，无法采样）');
    console.log('被图片覆盖跳过: ' + imageCoveredPoints + '（采样点落在图片上）');
    console.log('颜色容差: ' + colorTolerance + '  透明度容差: 0.1');
    console.log('');

    if (comparedPoints === 0) {
      console.log('=== 空转检测（R-8.17）===');
      console.log('所有渐变容器都因背景含图片或被遮挡而跳过，未执行任何像素比对，不许报 PASS。');
      console.log('');
      console.log('SKIP 0 / 0');
      process.exit(2);
    }

    if (findings.length === 0) {
      console.log('PASS 0 / ' + comparedPoints);
      process.exit(0);
    }

    console.log('=== 问题分类 ===');
    for (const kind of Object.keys(grouped).sort()) {
      console.log('  ' + kind + ': ' + grouped[kind]);
    }
    console.log('');

    console.log('=== 明细（前 20）===');
    for (const finding of findings.slice(0, 20)) {
      console.log('[' + finding.kind + '] ' + finding.id);
      console.log('    ' + finding.detail);
    }
    if (findings.length > 20) {
      console.log('  ... 还有 ' + (findings.length - 20) + ' 条');
    }

    console.log('');
    console.log('FAIL ' + findings.length + ' / ' + comparedPoints);
    process.exit(1);
  } finally {
    session.close();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
