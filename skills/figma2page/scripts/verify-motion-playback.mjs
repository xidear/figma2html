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
  console.error('Usage: verify-motion-playback.mjs --design <node.json> --html <index.html> --cdp <endpoint>');
  process.exit(1);
}

if (!cdpEndpoint) {
  console.error('缺少 CDP 端点：传 --cdp <endpoint> 或设 FIGMA_CDP_ENDPOINT');
  process.exit(1);
}

const design = JSON.parse(fs.readFileSync(designPath, 'utf8'));

function collectInteractiveIds(root) {
  const ids = new Set();
  (function walk(node) {
    if (!node || node.visible === false) return;
    const hasChildren = Array.isArray(node.children) && node.children.length > 0;
    if (hasChildren) {
      const box = node.absoluteBoundingBox || {};
      const width = box.width || 0;
      const height = box.height || 0;
      const solidFill = (node.fills || []).find((fill) => fill && fill.type === 'SOLID' && fill.visible !== false);
      const hasRadius = Boolean(node.cornerRadius) || (Array.isArray(node.rectangleCornerRadii) && node.rectangleCornerRadii.some((value) => value > 0));
      const hasTextChild = node.children.some((child) => child.type === 'TEXT' && child.visible !== false);
      if (solidFill && hasRadius && hasTextChild && width >= 40 && height >= 20) {
        ids.add(node.id);
      }
    }
    if (Array.isArray(node.children)) node.children.forEach(walk);
  })(root);
  return ids;
}

const interactiveIds = collectInteractiveIds(design);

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

const probeExpression = `(() => {
  const animations = document.getAnimations();
  const list = animations.map((animation, index) => {
    const target = animation.effect && animation.effect.target ? animation.effect.target : null;
    const timing = animation.effect ? animation.effect.getComputedTiming() : {};
    const keyframes = animation.effect ? animation.effect.getKeyframes() : [];
    return {
      index,
      name: animation.animationName || animation.transitionProperty || 'unknown',
      targetId: target ? target.getAttribute('data-id') : null,
      playState: animation.playState,
      currentTime: animation.currentTime,
      duration: timing.duration,
      iterations: timing.iterations,
      easing: keyframes.length > 0 ? keyframes[0].easing : (timing.easing || null),
      fill: timing.fill,
      properties: keyframes.length > 0 ? Object.keys(keyframes[0]).filter((key) => !['offset', 'computedOffset', 'easing', 'composite'].includes(key)) : []
    };
  });
  return JSON.stringify({ count: animations.length, list });
})()`;

const advanceExpression = (milliseconds) => `(async () => {
  const animations = document.getAnimations();
  const results = [];
  for (const animation of animations) {
    try {
      if (animation.playState === 'running') animation.pause();
    } catch (error) {
      results.push({ error: error.message });
    }
  }
  await new Promise((resolve) => setTimeout(resolve, 60));
  for (const animation of animations) {
    try {
      animation.currentTime = ${milliseconds};
    } catch (error) {
      results.push({ error: error.message });
    }
  }
  await new Promise((resolve) => setTimeout(resolve, 160));

  const samples = animations.map((animation) => {
    const target = animation.effect && animation.effect.target ? animation.effect.target : null;
    if (!target) return null;
    const style = getComputedStyle(target);
    const rect = target.getBoundingClientRect();
    return {
      targetId: target.getAttribute('data-id'),
      animationName: animation.animationName || animation.transitionProperty || 'unknown',
      currentTime: animation.currentTime,
      opacity: Math.round(parseFloat(style.opacity) * 1000) / 1000,
      transform: style.transform,
      rectTop: Math.round(rect.top * 100) / 100,
      rectLeft: Math.round(rect.left * 100) / 100,
      rectWidth: Math.round(rect.width * 100) / 100,
      rectHeight: Math.round(rect.height * 100) / 100
    };
  }).filter(Boolean);

  return JSON.stringify({ samples, errors: results });
})()`;

const layoutProperties = ['width', 'height', 'top', 'left', 'right', 'bottom', 'margin', 'padding'];

async function main() {
  const pageTargets = await fetchJson(cdpEndpoint + '/json/list');
  const pageTarget = pageTargets.find((target) => target.type === 'page');
  if (!pageTarget) throw new Error('没有可用的 page target');

  const session = new CdpSession(pageTarget.webSocketDebuggerUrl);
  await session.connect();

  try {
    await session.send('Page.enable');

    const designRootBox = design.absoluteBoundingBox || {};
    await session.send('Emulation.setDeviceMetricsOverride', {
      width: Math.max(200, Math.round(designRootBox.width || 375)),
      height: Math.max(200, Math.round(designRootBox.height || 812)),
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

    const initialProbe = await session.send('Runtime.evaluate', { expression: probeExpression, returnByValue: true });
    const initial = JSON.parse(initialProbe.result.value);

    const findings = [];

    if (initial.count === 0) {
      console.log('=== 动效播放门禁（R-8.19）===');
      console.log('产物里没有任何可播放的动画。');
      console.log('');
      console.log('SKIP 0 / 0');
      process.exit(2);
    }

    let checkedAnimations = 0;

    for (const animation of initial.list) {
      checkedAnimations += 1;

      if (animation.duration === undefined || animation.duration === null || animation.duration <= 0) {
        findings.push({
          kind: 'animation-zero-duration',
          id: animation.targetId + ' / ' + animation.name,
          detail: '动画时长为 ' + animation.duration + '，等于不播放'
        });
        continue;
      }

      if (animation.easing === 'linear') {
        findings.push({
          kind: 'animation-linear-easing',
          id: animation.targetId + ' / ' + animation.name,
          detail: '缓动是 linear，缺少加减速；R-6.6 要求 ease / ease-out / ease-in'
        });
      }

      const animatedLayoutProperties = animation.properties.filter((property) => layoutProperties.some((item) => property.toLowerCase().startsWith(item)));
      if (animatedLayoutProperties.length > 0) {
        findings.push({
          kind: 'animation-layout-property',
          id: animation.targetId + ' / ' + animation.name,
          detail: '动画动布局属性 ' + animatedLayoutProperties.join(', ') + '，违反 R-6.7'
        });
      }

      if (animation.iterations === null || animation.iterations === Infinity || animation.iterations === 'Infinity') {
        findings.push({
          kind: 'animation-infinite',
          id: animation.targetId + ' / ' + animation.name,
          detail: '无限循环动画（iterations=null），静态还原不应有无限动画'
        });
      }
    }

    const zeroDurationIds = new Set(
      findings.filter((finding) => finding.kind === 'animation-zero-duration').map((finding) => finding.id)
    );

    const keyframesToCheck = [0, 0.5, 1];
    const timelineSamples = [];

    for (const ratio of keyframesToCheck) {
      const targetTime = Math.round(initial.list.reduce((max, item) => Math.max(max, item.duration || 0), 0) * ratio);
      const advanced = await session.send('Runtime.evaluate', {
        expression: advanceExpression(targetTime),
        returnByValue: true,
        awaitPromise: true
      });
      const payload = JSON.parse(advanced.result.value);
      timelineSamples.push({ ratio, targetTime, samples: payload.samples });
    }

    for (const animation of initial.list) {
      const series = timelineSamples
        .map((entry) => {
          const sample = entry.samples.find((item) => item.targetId === animation.targetId && item.animationName === animation.name);
          return sample ? {
            ratio: entry.ratio,
            opacity: sample.opacity,
            transform: sample.transform,
            rectTop: sample.rectTop,
            rectLeft: sample.rectLeft,
            rectWidth: sample.rectWidth,
            rectHeight: sample.rectHeight
          } : null;
        })
        .filter(Boolean);

      if (series.length < 2) continue;

      const opacityValues = series.map((item) => item.opacity);
      const transformValues = series.map((item) => item.transform);
      const topValues = series.map((item) => item.rectTop);
      const leftValues = series.map((item) => item.rectLeft);
      const widthValues = series.map((item) => item.rectWidth);
      const heightValues = series.map((item) => item.rectHeight);

      const opacityChanged = new Set(opacityValues).size > 1;
      const transformChanged = new Set(transformValues).size > 1;
      const positionChanged = new Set(topValues).size > 1 || new Set(leftValues).size > 1;
      const sizeChanged = new Set(widthValues).size > 1 || new Set(heightValues).size > 1;

      if (!opacityChanged && !transformChanged && !positionChanged && !sizeChanged) {
        if (zeroDurationIds.has(animation.targetId + ' / ' + animation.name)) continue;
        findings.push({
          kind: 'animation-no-visual-change',
          id: animation.targetId + ' / ' + animation.name,
          detail:
            '在 0% / 50% / 100% 三个时间点，opacity=' + JSON.stringify(opacityValues) +
            ' transform=' + JSON.stringify(transformValues) +
            ' 尺寸=' + JSON.stringify(widthValues) + 'x' + JSON.stringify(heightValues) +
            '，没有任何视觉变化，动画等于没播放'
        });
      }
    }

    const grouped = {};
    for (const finding of findings) {
      grouped[finding.kind] = (grouped[finding.kind] || 0) + 1;
    }

    console.log('=== 动效播放门禁（R-8.19）===');
    console.log('动画总数: ' + initial.count);
    console.log('时间点采样: 0% / 50% / 100%');
    console.log('可点击元素: ' + interactiveIds.size);
    console.log('');

    if (findings.length === 0) {
      console.log('PASS 0 / ' + checkedAnimations);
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
    console.log('FAIL ' + findings.length + ' / ' + checkedAnimations);
    process.exit(1);
  } finally {
    session.close();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
