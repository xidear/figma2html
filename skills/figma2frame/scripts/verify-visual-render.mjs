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

if (!designPath || !htmlPath) {
  console.error('Usage: verify-visual-render.mjs --design <node.json> --html <index.html> --cdp <endpoint>');
  console.error('也可以设置环境变量 FIGMA_CDP_ENDPOINT 代替 --cdp');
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

function boxesOverlap(a, b, tolerance) {
  const tol = tolerance === undefined ? 1 : tolerance;
  const ox = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const oy = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (ox <= tol || oy <= tol) return null;
  return { width: ox, height: oy, area: ox * oy };
}

const entries = collectEntries(design);
const nodeById = new Map(entries.map((entry) => [entry.node.id, entry]));

const designOverlapPairs = new Set();
for (const entry of entries) {
  const node = entry.node;
  if (!node.children || node.children.length < 2) continue;
  if (node.visible === false || hasHiddenAncestor(entry.ancestors)) continue;
  const visibleChildren = node.children.filter((child) => child.visible !== false && child.absoluteBoundingBox);
  for (let i = 0; i < visibleChildren.length; i += 1) {
    for (let j = i + 1; j < visibleChildren.length; j += 1) {
      const a = visibleChildren[i];
      const b = visibleChildren[j];
      const overlap = boxesOverlap(a.absoluteBoundingBox, b.absoluteBoundingBox, 1);
      if (!overlap) continue;
      designOverlapPairs.add(a.id + '|' + b.id);
      designOverlapPairs.add(b.id + '|' + a.id);
    }
  }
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
    const { default: WebSocketImpl } = await import('node:ws').catch(() => ({ default: null }));
    const SocketImpl = WebSocketImpl || globalThis.WebSocket;
    if (!SocketImpl) throw new Error('需要 Node 22+ 的全局 WebSocket');

    await new Promise((resolve, reject) => {
      this.socket = new SocketImpl(this.webSocketUrl);
      this.socket.onopen = () => resolve();
      this.socket.onerror = (event) => reject(new Error('WebSocket error'));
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

const evaluateExpression = `(() => {
  const doc = document;
  const win = window;
  const root = doc.querySelector('[data-id]');
  if (!root) return { error: 'no root node' };
  const rootRect = root.getBoundingClientRect();
  const rootWidthReport = { actual: Math.round(rootRect.width), actualHeight: Math.round(rootRect.height) };
  const allNodes = [...doc.querySelectorAll('[data-id]')];
  const visibleNodes = allNodes.filter((element) => {
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const style = win.getComputedStyle(element);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    let parent = element.parentElement;
    while (parent) {
      if (win.getComputedStyle(parent).display === 'none') return false;
      parent = parent.parentElement;
    }
    return true;
  });

  const brokenImages = [];
  for (const image of doc.images) {
    if (!image.complete || image.naturalWidth === 0) {
      brokenImages.push({ id: image.getAttribute('data-id') || '(no id)', src: image.getAttribute('src') });
    }
  }

  const overflows = [];
  for (const element of visibleNodes) {
    if (element === root) continue;
    const parent = element.parentElement;
    if (!parent) continue;
    const parentStyle = win.getComputedStyle(parent);
    const clips = parentStyle.overflow === 'hidden' || parentStyle.overflowX === 'hidden' || parentStyle.overflowY === 'hidden';
    if (!clips) continue;
    const childRect = element.getBoundingClientRect();
    const parentRect = parent.getBoundingClientRect();
    const isRootParent = parent === root;
    const boundRect = isRootParent ? rootRect : parentRect;
    const overflowRight = Math.round(childRect.right - boundRect.right);
    const overflowBottom = Math.round(childRect.bottom - boundRect.bottom);
    const overflowLeft = Math.round(boundRect.left - childRect.left);
    const overflowTop = Math.round(boundRect.top - childRect.top);
    if (Math.max(overflowRight, overflowBottom, overflowLeft, overflowTop) > 2) {
      overflows.push({ id: element.getAttribute('data-id'), parentId: parent.getAttribute('data-id'), overflowRight, overflowBottom, overflowLeft, overflowTop });
    }
  }

  const nowrapOverflow = [];
  for (const element of visibleNodes) {
    const style = win.getComputedStyle(element);
    if (style.whiteSpace !== 'nowrap' || style.overflow !== 'hidden') continue;
    if (element.scrollWidth > element.clientWidth + 2) {
      nowrapOverflow.push({
        id: element.getAttribute('data-id'),
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth,
        text: (element.textContent || '').trim().slice(0, 20),
        textOverflow: style.textOverflow
      });
    }
  }

  const overlaps = [];
  const parentGroups = new Map();
  for (const element of visibleNodes) {
    const parent = element.parentElement;
    if (!parent) continue;
    if (!parentGroups.has(parent)) parentGroups.set(parent, []);
    parentGroups.get(parent).push(element);
  }
  for (const [parent, children] of parentGroups) {
    for (let i = 0; i < children.length; i += 1) {
      for (let j = i + 1; j < children.length; j += 1) {
        const a = children[i].getBoundingClientRect();
        const b = children[j].getBoundingClientRect();
        const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (ox <= 1 || oy <= 1) continue;
        const area = ox * oy;
        const minArea = Math.min(a.width * a.height, b.width * b.height);
        const ratio = minArea > 0 ? area / minArea : 0;
        if (ratio < 0.05) continue;
        overlaps.push({
          parentId: parent.getAttribute('data-id') || '(root)',
          aId: children[i].getAttribute('data-id'),
          bId: children[j].getAttribute('data-id'),
          aText: (children[i].textContent || '').trim().slice(0, 12),
          bText: (children[j].textContent || '').trim().slice(0, 12),
          overlapW: Math.round(ox),
          overlapH: Math.round(oy),
          ratio: Math.round(ratio * 100)
        });
      }
    }
  }

  return { totalNodes: allNodes.length, visibleNodes: visibleNodes.length, rootWidthReport, brokenImages, overflows, nowrapOverflow, overlaps };
})()`;

async function main() {
  const versionInfo = await fetchJson(cdpEndpoint + '/json/version');
  const pageTargets = await fetchJson(cdpEndpoint + '/json/list');
  const pageTarget = pageTargets.find((target) => target.type === 'page');
  if (!pageTarget) throw new Error('没有可用的 page target');

  const session = new CdpSession(pageTarget.webSocketDebuggerUrl);
  await session.connect();

  try {
    await session.send('Page.enable');
    await session.send('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 2, mobile: true });

    const fileUrl = pathToFileURL(path.resolve(htmlPath)).href;
    await session.send('Page.navigate', { url: fileUrl });

    let payload = null;
    let lastError = null;
    let lastProbe = null;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      try {
        const probe = await session.send('Runtime.evaluate', {
          expression: `JSON.stringify({
            verdict: (document.readyState === 'complete' && document.querySelector('[data-id]')) ? 'ready' : 'waiting',
            readyState: document.readyState,
            href: location.href,
            dataIdCount: document.querySelectorAll('[data-id]').length
          })`,
          returnByValue: true
        });
        lastProbe = probe && probe.result ? probe.result.value : JSON.stringify(probe);
        const probeState = probe && probe.result && typeof probe.result.value === 'string' ? JSON.parse(probe.result.value) : null;
        if (!probeState || probeState.verdict !== 'ready') continue;

        const evaluation = await session.send('Runtime.evaluate', { expression: evaluateExpression, returnByValue: true, awaitPromise: true });
        const candidate = evaluation && evaluation.result ? evaluation.result.value : undefined;
        if (candidate && !candidate.error && typeof candidate.visibleNodes === 'number') {
          payload = candidate;
          break;
        }
        if (candidate && candidate.error) lastError = candidate.error;
        if (!candidate) lastError = 'payload 为空，原始: ' + JSON.stringify(evaluation).slice(0, 300);
      } catch (error) {
        lastError = error.message;
      }
    }

    if (!payload) {
      throw new Error('页面求值失败' + (lastError ? ': ' + lastError : '（超时）') + ' 最后一次 probe=' + lastProbe);
    }

    console.log('=== 视觉渲染门禁（R-8.14）===');
    console.log('设计稿本身重叠的兄弟对: ' + (designOverlapPairs.size / 2));
    console.log('可见节点: ' + payload.visibleNodes + ' / ' + payload.totalNodes);
    console.log('');

    const realOverlaps = payload.overlaps.filter((item) => !designOverlapPairs.has(item.aId + '|' + item.bId));
    const explainedOverlaps = payload.overlaps.filter((item) => designOverlapPairs.has(item.aId + '|' + item.bId));

    const findings = [];

    const designRootBox = design.absoluteBoundingBox || {};
    const expectedWidth = Math.round(designRootBox.width || 0);
    const expectedHeight = Math.round(designRootBox.height || 0);
    const actualWidth = payload.rootWidthReport ? payload.rootWidthReport.actual : 0;
    const actualHeight = payload.rootWidthReport ? payload.rootWidthReport.actualHeight : 0;

    if (expectedWidth > 0 && Math.abs(actualWidth - expectedWidth) > 1) {
      findings.push({
        kind: 'root-width-mismatch',
        id: design.id,
        detail: '根节点实际宽度 ' + actualWidth + 'px，设计稿 ' + expectedWidth + 'px，差 ' + (actualWidth - expectedWidth) + 'px；容器被外部样式挤压'
      });
    }
    if (expectedHeight > 0 && Math.abs(actualHeight - expectedHeight) > 1) {
      findings.push({
        kind: 'root-height-mismatch',
        id: design.id,
        detail: '根节点实际高度 ' + actualHeight + 'px，设计稿 ' + expectedHeight + 'px，差 ' + (actualHeight - expectedHeight) + 'px'
      });
    }

    for (const item of payload.brokenImages) {
      const entry = nodeById.get(item.id);
      const box = entry ? entry.node.absoluteBoundingBox : null;
      const tiny = box && (box.width < 3 || box.height < 3);
      findings.push({
        kind: tiny ? 'broken-image-tiny' : 'broken-image',
        id: item.id,
        detail: '图片加载失败: ' + item.src + (tiny ? '（节点 ' + Math.round(box.width) + 'x' + Math.round(box.height) + '，小于 3px）' : '')
      });
    }

    for (const item of payload.overflows) {
      const entry = nodeById.get(item.id);
      const parentEntry = nodeById.get(item.parentId);
      const childBox = entry ? entry.node.absoluteBoundingBox : null;
      const parentBox = parentEntry ? parentEntry.node.absoluteBoundingBox : null;

      let designAlsoOverflows = false;
      if (childBox && parentBox) {
        const designOverflowRight = (childBox.x + childBox.width) - (parentBox.x + parentBox.width);
        const designOverflowBottom = (childBox.y + childBox.height) - (parentBox.y + parentBox.height);
        const designOverflowLeft = parentBox.x - childBox.x;
        const designOverflowTop = parentBox.y - childBox.y;
        const designWorst = Math.max(designOverflowRight, designOverflowBottom, designOverflowLeft, designOverflowTop);
        const parentClips = parentEntry && parentEntry.node.clipsContent === true;
        designAlsoOverflows = parentClips && designWorst > 1;
      }

      findings.push({
        kind: designAlsoOverflows ? 'overflow-by-design' : 'overflow',
        id: item.id,
        detail:
          '在父 [' + item.parentId + '] 内溢出 R' + item.overflowRight + ' B' + item.overflowBottom +
          ' L' + item.overflowLeft + ' T' + item.overflowTop +
          (designAlsoOverflows ? '（设计稿本身即裁切，属预期）' : '')
      });
    }

    for (const item of realOverlaps) {
      findings.push({
        kind: 'sibling-overlap',
        id: item.aId + ' vs ' + item.bId,
        detail:
          '同级重叠 ' + item.overlapW + 'x' + item.overlapH + ' (' + item.ratio + '%)，设计稿无此重叠；text=' +
          JSON.stringify(item.aText) + ' / ' + JSON.stringify(item.bText)
      });
    }

    for (const item of payload.nowrapOverflow) {
      const entry = nodeById.get(item.id);
      const designStyle = entry && entry.node.style ? entry.node.style : null;
      const designWantsTruncation =
        designStyle &&
        (designStyle.textTruncation === 'ENDING' ||
          (designStyle.maxLines && designStyle.maxLines > 0)) &&
        item.textOverflow === 'ellipsis';

      findings.push({
        kind: designWantsTruncation ? 'text-truncated-by-design' : 'text-truncated',
        id: item.id,
        detail:
          '文字被裁切 scroll=' + item.scrollWidth + ' client=' + item.clientWidth +
          ' text=' + JSON.stringify(item.text) +
          (designWantsTruncation ? '（设计稿 textTruncation=ENDING，属预期）' : '')
      });
    }

    const grouped = {};
    for (const finding of findings) {
      grouped[finding.kind] = (grouped[finding.kind] || 0) + 1;
    }

    console.log('=== 统计 ===');
    console.log('根节点尺寸: 实际 ' + actualWidth + 'x' + actualHeight + '，设计 ' + expectedWidth + 'x' + expectedHeight);
    console.log('破图（严重）: ' + (grouped['broken-image'] || 0));
    console.log('破图（节点 < 3px）: ' + (grouped['broken-image-tiny'] || 0));
    console.log('溢出（非设计预期）: ' + (grouped['overflow'] || 0));
    console.log('溢出（设计稿本身裁切，已排除）: ' + (grouped['overflow-by-design'] || 0));
    console.log('同级重叠（设计稿无此重叠）: ' + (grouped['sibling-overlap'] || 0));
    console.log('同级重叠（设计稿本身重叠，已排除）: ' + explainedOverlaps.length);
    console.log('文字被裁切（非设计预期）: ' + (grouped['text-truncated'] || 0));
    console.log('文字被裁切（设计稿要求 ENDING，已排除）: ' + (grouped['text-truncated-by-design'] || 0));
    console.log('');

    const realProblems = findings.filter(
      (finding) =>
        finding.kind !== 'overflow-by-design' &&
        finding.kind !== 'broken-image-tiny' &&
        finding.kind !== 'text-truncated-by-design'
    );

    if (!payload.visibleNodes || payload.visibleNodes === 0) {
      console.log('=== 空转检测（R-8.17）===');
      console.log('产物里没有任何可见节点，门禁未执行任何比对，不许报 PASS。');
      console.log('');
      console.log('SKIP 0 / 0');
      process.exit(2);
    }

    if (realProblems.length === 0) {
      console.log('PASS 0 / ' + payload.visibleNodes);
      process.exit(0);
    }

    console.log('=== 问题明细（前 30）===');
    for (const finding of realProblems.slice(0, 30)) {
      console.log('[' + finding.kind + '] ' + finding.id);
      console.log('    ' + finding.detail);
    }
    if (realProblems.length > 30) {
      console.log('  ... 还有 ' + (realProblems.length - 30) + ' 条');
    }

    console.log('');
    console.log('FAIL ' + realProblems.length + ' / ' + payload.visibleNodes);
    process.exit(1);
  } finally {
    session.close();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
