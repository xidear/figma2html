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
const colorTolerance = Number(argOf('--color-tolerance', '3'));
const sizeTolerance = Number(argOf('--size-tolerance', '1'));

if (!designPath || !htmlPath) {
  console.error('Usage: verify-color-and-typography.mjs --design <node.json> --html <index.html> --cdp <endpoint> [--color-tolerance 3] [--size-tolerance 1]');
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

function solidColorOf(fills) {
  const visible = (fills || []).filter((fill) => fill && fill.visible !== false);
  const solid = visible.filter((fill) => fill.type === 'SOLID').pop();
  if (!solid || !solid.color) return null;
  const { r, g, b } = solid.color;
  const alpha = solid.color.a === undefined ? 1 : solid.color.a;
  const opacity = solid.opacity === undefined ? 1 : solid.opacity;
  return {
    r: Math.round(r * 255),
    g: Math.round(g * 255),
    b: Math.round(b * 255),
    a: Math.round(alpha * opacity * 1000) / 1000
  };
}

function effectiveAlpha(fillAlpha, nodeOpacity) {
  const nodeAlpha = nodeOpacity === undefined || nodeOpacity === null ? 1 : nodeOpacity;
  return Math.round(fillAlpha * nodeAlpha * 1000) / 1000;
}

function collectDesignFacts(entries) {
  const colorFacts = [];
  const textFacts = [];

  for (const entry of entries) {
    const node = entry.node;
    if (node.visible === false || hasHiddenAncestor(entry.ancestors)) continue;
    if (node.isMask === true) continue;
    const insideBooleanOperation = entry.ancestors.some((ancestor) => ancestor && ancestor.type === 'BOOLEAN_OPERATION');
    if (insideBooleanOperation) continue;
    const box = node.absoluteBoundingBox || {};
    if ((box.width || 0) < 3 || (box.height || 0) < 3) continue;

    const hasChildren = Array.isArray(node.children) && node.children.length > 0;

    if (node.type === 'TEXT') {
      const textColor = solidColorOf(node.fills);
      const style = node.style || {};
      textFacts.push({
        id: node.id,
        color: textColor,
        nodeOpacity: node.opacity,
        fontSize: style.fontSize,
        fontWeight: style.fontWeight,
        lineHeight: style.lineHeightPx,
        letterSpacing: style.letterSpacing,
        textAlign: style.textAlignHorizontal,
        characters: (node.characters || '').slice(0, 20)
      });
      continue;
    }

    if (hasChildren) continue;

    const hasImageFill = (node.fills || []).some((fill) => fill && fill.type === 'IMAGE' && fill.visible !== false);
    if (hasImageFill) continue;

    const hasGradient = (node.fills || []).some((fill) => fill && fill.type && String(fill.type).indexOf('GRADIENT') === 0 && fill.visible !== false);
    if (hasGradient) continue;

    const vectorTypes = ['VECTOR', 'BOOLEAN_OPERATION', 'ELLIPSE', 'LINE', 'STAR', 'REGULAR_POLYGON', 'POLYGON'];
    if (vectorTypes.indexOf(node.type) >= 0) continue;

    const color = solidColorOf(node.fills);
    if (color) {
      colorFacts.push({ id: node.id, color, nodeOpacity: node.opacity, nodeType: node.type });
    }
  }

  return { colorFacts, textFacts };
}

const { colorFacts, textFacts } = collectDesignFacts(collectEntries(design));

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

const colorIds = JSON.stringify(colorFacts.map((fact) => fact.id));
const textIds = JSON.stringify(textFacts.map((fact) => fact.id));

const measureExpression = `(() => {
  const colorIds = ${colorIds};
  const textIds = ${textIds};

  function parseColor(text) {
    if (!text) return null;
    const match = text.match(/rgba?\\(([^)]+)\\)/);
    if (!match) return null;
    const parts = match[1].split(',').map((value) => parseFloat(value.trim()));
    if (parts.length < 3) return null;
    return {
      r: Math.round(parts[0]),
      g: Math.round(parts[1]),
      b: Math.round(parts[2]),
      a: parts.length > 3 ? Math.round(parts[3] * 1000) / 1000 : 1
    };
  }

  const colorResults = [];
  for (const id of colorIds) {
    const element = document.querySelector('[data-id="' + id + '"]');
    if (!element) { colorResults.push({ id, missing: true }); continue; }
    const style = window.getComputedStyle(element);
    const backgroundColor = parseColor(style.backgroundColor);
    const backgroundImage = style.backgroundImage || 'none';
    colorResults.push({
      id,
      backgroundColor,
      hasBackgroundImage: backgroundImage !== 'none',
      opacity: parseFloat(style.opacity)
    });
  }

  const textResults = [];
  for (const id of textIds) {
    const element = document.querySelector('[data-id="' + id + '"]');
    if (!element) { textResults.push({ id, missing: true }); continue; }
    const style = window.getComputedStyle(element);
    textResults.push({
      id,
      color: parseColor(style.color),
      fontSize: parseFloat(style.fontSize),
      fontWeight: style.fontWeight,
      lineHeight: style.lineHeight === 'normal' ? null : parseFloat(style.lineHeight),
      letterSpacing: style.letterSpacing === 'normal' ? 0 : parseFloat(style.letterSpacing),
      textAlign: style.textAlign,
      fontFamily: style.fontFamily,
      opacity: parseFloat(style.opacity)
    });
  }

  const canvas = document.createElement('canvas');
  const measureContext = canvas.getContext('2d');
  const probeText = 'ABCDEFGH0123';

  measureContext.font = '16px monospace';
  const monospaceWidth = measureContext.measureText(probeText).width;

  const fontAvailability = {};
  const declaredFamilies = new Set();
  for (const result of textResults) {
    if (!result.fontFamily) continue;
    const parts = result.fontFamily.split(',');
    if (parts.length === 0) continue;
    const primary = parts[0].trim().replace(/^["']|["']$/g, '');
    if (!primary) continue;
    if (/^(sans-serif|serif|monospace|cursive|fantasy|system-ui|-apple-system|inherit)$/i.test(primary)) continue;
    declaredFamilies.add(primary);
  }

  for (const family of declaredFamilies) {
    measureContext.font = '16px "' + family + '", monospace';
    const width = measureContext.measureText(probeText).width;
    fontAvailability[family] = Math.abs(width - monospaceWidth) > 0.5;
  }

  return { colorResults, textResults, fontAvailability, monospaceWidth };
})()`;

function colorDistance(a, b) {
  const dr = a.r - b.r;
  const dg = a.g - b.g;
  const db = a.b - b.b;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

async function main() {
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
    for (let attempt = 0; attempt < 40; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      try {
        const probe = await session.send('Runtime.evaluate', {
          expression: `(document.readyState === 'complete' && document.querySelector('[data-id]')) ? 'ready' : 'waiting'`,
          returnByValue: true
        });
        const state = probe && probe.result ? probe.result.value : undefined;
        if (state !== 'ready') continue;

        const evaluation = await session.send('Runtime.evaluate', { expression: measureExpression, returnByValue: true });
        const candidate = evaluation && evaluation.result ? evaluation.result.value : undefined;
        if (candidate && candidate.colorResults) {
          payload = candidate;
          break;
        }
        lastError = '结果为空';
      } catch (error) {
        lastError = error.message;
      }
    }

    if (!payload) throw new Error('测量失败' + (lastError ? ': ' + lastError : '（超时）'));

    const findings = [];

    const colorResultById = new Map(payload.colorResults.map((item) => [item.id, item]));
    const verificationRecords = [];
    let colorChecked = 0;
    for (const fact of colorFacts) {
      const actual = colorResultById.get(fact.id);
      if (!actual || actual.missing) {
        findings.push({ kind: 'color-node-missing', id: fact.id, detail: '产物里找不到该节点' });
        continue;
      }
      if (actual.hasBackgroundImage) continue;
      if (!actual.backgroundColor) {
        findings.push({ kind: 'color-not-applied', id: fact.id, detail: '设计稿有纯色填充，产物无背景色' });
        continue;
      }
      colorChecked += 1;
      const distance = colorDistance(fact.color, actual.backgroundColor);
      const expectedAlpha = effectiveAlpha(fact.color.a, fact.nodeOpacity);
      const actualAlpha = Math.round(fact.color.a * actual.opacity * 1000) / 1000;
      const alphaDelta = Math.abs(expectedAlpha - actualAlpha);
      verificationRecords.push({
        target: fact.id + ' 背景色',
        designValue: 'rgba(' + fact.color.r + ',' + fact.color.g + ',' + fact.color.b + ',' + expectedAlpha + ')',
        actualValue: 'rgba(' + actual.backgroundColor.r + ',' + actual.backgroundColor.g + ',' + actual.backgroundColor.b + ',' + actualAlpha + ')',
        delta: Math.round(distance),
        tolerance: colorTolerance
      });
      if (distance > colorTolerance || alphaDelta > 0.02) {
        findings.push({
          kind: 'color-mismatch',
          id: fact.id,
          detail:
            '设计 rgba(' + fact.color.r + ',' + fact.color.g + ',' + fact.color.b + ',' + expectedAlpha + ') ' +
            '实际 rgba(' + actual.backgroundColor.r + ',' + actual.backgroundColor.g + ',' + actual.backgroundColor.b + ',' + actualAlpha + ') ' +
            '距离=' + Math.round(distance) + ' 容差=' + colorTolerance
        });
      }
    }

    const textResultById = new Map(payload.textResults.map((item) => [item.id, item]));
    let textChecked = 0;
    for (const fact of textFacts) {
      const actual = textResultById.get(fact.id);
      if (!actual || actual.missing) {
        findings.push({ kind: 'text-node-missing', id: fact.id, detail: '产物里找不到该文字节点' });
        continue;
      }

      if (fact.color && actual.color) {
        textChecked += 1;
        const distance = colorDistance(fact.color, actual.color);
        const expectedAlpha = effectiveAlpha(fact.color.a, fact.nodeOpacity);
        const actualAlpha = Math.round(fact.color.a * (Number.isFinite(actual.opacity) ? actual.opacity : 1) * 1000) / 1000;
        const alphaDelta = Math.abs(expectedAlpha - actualAlpha);
        verificationRecords.push({
          target: fact.id + ' 文字色',
          designValue: 'rgba(' + fact.color.r + ',' + fact.color.g + ',' + fact.color.b + ',' + expectedAlpha + ')',
          actualValue: 'rgba(' + actual.color.r + ',' + actual.color.g + ',' + actual.color.b + ',' + actualAlpha + ')',
          delta: Math.round(distance),
          tolerance: colorTolerance
        });
        if (distance > colorTolerance || alphaDelta > 0.02) {
          findings.push({
            kind: 'text-color-mismatch',
            id: fact.id,
            detail:
              '文字 ' + JSON.stringify(fact.characters) +
              ' 设计 rgba(' + fact.color.r + ',' + fact.color.g + ',' + fact.color.b + ',' + expectedAlpha + ') ' +
              '实际 rgba(' + actual.color.r + ',' + actual.color.g + ',' + actual.color.b + ',' + actualAlpha + ') 距离=' + Math.round(distance)
          });
        }
      }

      if (fact.fontSize && Math.abs(fact.fontSize - actual.fontSize) > sizeTolerance) {
        findings.push({
          kind: 'font-size-mismatch',
          id: fact.id,
          detail: '设计 fontSize=' + fact.fontSize + '，实际 ' + actual.fontSize
        });
      }
      if (fact.fontSize) {
        verificationRecords.push({
          target: fact.id + ' 字号',
          designValue: fact.fontSize + 'px',
          actualValue: actual.fontSize + 'px',
          delta: Math.round((actual.fontSize - fact.fontSize) * 100) / 100,
          tolerance: sizeTolerance
        });
      }

      if (fact.fontWeight !== undefined && fact.fontWeight !== null) {
        const actualWeight = String(actual.fontWeight);
        if (String(fact.fontWeight) !== actualWeight) {
          findings.push({
            kind: 'font-weight-mismatch',
            id: fact.id,
            detail: '设计 fontWeight=' + fact.fontWeight + '，实际 ' + actualWeight
          });
        }
      }

      if (fact.lineHeight && actual.lineHeight && Math.abs(fact.lineHeight - actual.lineHeight) > sizeTolerance) {
        findings.push({
          kind: 'line-height-mismatch',
          id: fact.id,
          detail: '设计 lineHeight=' + Math.round(fact.lineHeight * 100) / 100 + '，实际 ' + actual.lineHeight
        });
      }
    }

    const fontAvailability = payload.fontAvailability || {};
    const missingFonts = Object.keys(fontAvailability).filter((family) => fontAvailability[family] === false);
    const genericFamilies = ['sans-serif', 'serif', 'monospace', 'cursive', 'fantasy', 'system-ui'];
    for (const family of missingFonts) {
      const affectedResults = payload.textResults
        .filter((item) => item.fontFamily && item.fontFamily.indexOf(family) >= 0);
      const affectedTextIds = affectedResults.map((item) => item.id);

      const hasGenericFallback = affectedResults.some((item) => {
        const parts = item.fontFamily.split(',').map((part) => part.trim().replace(/^["']|["']$/g, '').toLowerCase());
        return parts.some((part) => genericFamilies.indexOf(part) >= 0);
      });

      findings.push({
        kind: hasGenericFallback ? 'font-family-missing-with-fallback' : 'font-family-unavailable',
        id: affectedTextIds.slice(0, 5).join(', ') + (affectedTextIds.length > 5 ? ' 等' + affectedTextIds.length + '个' : ''),
        detail:
          '字体族 "' + family + '" 在本机不存在，影响 ' + affectedTextIds.length + ' 个文字节点。' +
          (hasGenericFallback
            ? '已降级到通用字体族，但设计稿原字体仍需提供 web font 才能完全还原'
            : '缺少通用字体族兜底，必须补 sans-serif / serif / monospace 之一')
      });
    }

    const grouped = {};
    for (const finding of findings) {
      grouped[finding.kind] = (grouped[finding.kind] || 0) + 1;
    }

    console.log('=== 颜色与字体门禁（R-8.16）===');
    console.log('设计稿纯色节点: ' + colorFacts.length + '（实际比对 ' + colorChecked + '）');
    console.log('设计稿文字节点: ' + textFacts.length + '（实际比对 ' + textChecked + '）');
    console.log('颜色容差: ' + colorTolerance + '  尺寸容差: ' + sizeTolerance);
    console.log('');

    const checkedTotal = colorFacts.length + textFacts.length;

    if (checkedTotal === 0) {
      console.log('=== 空转检测（R-8.17）===');
      console.log('该设计稿没有可检查的纯色节点与文字节点。');
      console.log('门禁未执行任何比对，不许报 PASS。');
      console.log('');
      console.log('SKIP 0 / 0');
      process.exit(2);
    }

    const blockingFindings = findings.filter((finding) => finding.kind !== 'font-family-missing-with-fallback');
    const environmentalFindings = findings.filter((finding) => finding.kind === 'font-family-missing-with-fallback');

    if (process.argv.includes('--json')) {
      const jsonOutputPath = argOf('--json-output', null);
      const payloadJson = JSON.stringify(
        {
          checkedTotal,
          blockingCount: blockingFindings.length,
          environmentalCount: environmentalFindings.length,
          records: verificationRecords
        },
        null,
        1
      );
      if (jsonOutputPath) {
        fs.writeFileSync(jsonOutputPath, payloadJson, 'utf8');
      } else {
        console.log(payloadJson);
      }
      process.exit(blockingFindings.length > 0 ? 1 : 0);
    }

    if (blockingFindings.length === 0 && environmentalFindings.length === 0) {
      console.log('PASS 0 / ' + checkedTotal);
      process.exit(0);
    }

    if (environmentalFindings.length > 0) {
      console.log('=== 环境限制（不计入 FAIL，见 R-8.16.6）===');
      for (const finding of environmentalFindings) {
        console.log('  [font-family-missing-with-fallback] ' + finding.id);
        console.log('      ' + finding.detail);
      }
      console.log('');
    }

    if (blockingFindings.length === 0) {
      console.log('PASS 0 / ' + checkedTotal + '（' + environmentalFindings.length + ' 项环境限制，已单列）');
      process.exit(0);
    }

    console.log('=== 问题分类 ===');
    for (const kind of Object.keys(grouped).sort()) {
      console.log('  ' + kind + ': ' + grouped[kind]);
    }
    console.log('');

    console.log('=== 明细（前 30）===');
    for (const finding of blockingFindings.slice(0, 30)) {
      console.log('[' + finding.kind + '] ' + finding.id);
      console.log('    ' + finding.detail);
    }
    if (blockingFindings.length > 30) {
      console.log('  ... 还有 ' + (blockingFindings.length - 30) + ' 条');
    }

    console.log('');
    console.log('FAIL ' + blockingFindings.length + ' / ' + (colorFacts.length + textFacts.length));
    process.exit(1);
  } finally {
    session.close();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
