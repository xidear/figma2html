#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);

function argOf(name, fallback) {
  const index = args.indexOf(name);
  if (index === -1) return fallback;
  return args[index + 1];
}

const designPath = argOf('--design', null);
const htmlPath = argOf('--html', null);

if (!designPath || !htmlPath) {
  console.error('Usage: verify-gradient-and-mask.mjs --design <node.json> --html <index.html>');
  process.exit(1);
}

function collectNodes(root) {
  const list = [];
  (function walk(node, ancestors) {
    if (!node) return;
    list.push({ node, ancestors });
    if (Array.isArray(node.children)) {
      node.children.forEach((child) => walk(child, ancestors.concat([node])));
    }
  })(root, []);
  return list;
}

function findById(nodes, targetId) {
  return nodes.find((node) => node.id === targetId) || null;
}

function extractInlineStyles(html) {
  const result = {};
  const pattern = /data-id="([^"]+)"[^>]*style="([^"]*)"/g;
  let match;
  while ((match = pattern.exec(html)) !== null) {
    const declarations = {};
    for (const part of match[2].split(';')) {
      const separator = part.indexOf(':');
      if (separator < 0) continue;
      declarations[part.slice(0, separator).trim()] = part.slice(separator + 1).trim();
    }
    result[match[1]] = declarations;
  }
  return result;
}

function parseCssGradientStops(cssValue) {
  const innerMatch = cssValue.match(/(?:linear-gradient|radial-gradient|conic-gradient)\(([\s\S]*)\)/);
  if (!innerMatch) return null;
  const body = innerMatch[1];
  const stopPattern = /(rgba?\([^)]*\)|#[0-9a-fA-F]{3,8})\s+([\d.]+)%/g;
  const stops = [];
  let stopMatch;
  while ((stopMatch = stopPattern.exec(body)) !== null) {
    stops.push({ color: stopMatch[1].replace(/\s+/g, ''), position: Number(stopMatch[2]) });
  }
  return stops;
}

const design = JSON.parse(fs.readFileSync(designPath, 'utf8'));
const html = fs.readFileSync(htmlPath, 'utf8');
const entries = collectNodes(design);
const inlineStyles = extractInlineStyles(html);

const findings = [];
let checkedGradients = 0;
let checkedMasks = 0;
let skippedHiddenAncestor = 0;
let skippedRenderedAsImage = 0;
let skippedMaskGradient = 0;
let skippedBooleanOperand = 0;

const imageNodeIds = new Set(
  [...html.matchAll(/<img[^>]*data-id="([^"]+)"/g)].map((match) => match[1])
);

function hasHiddenAncestor(ancestors) {
  return ancestors.some((ancestor) => ancestor.visible === false);
}

for (const entry of entries) {
  const node = entry.node;
  const fills = node.fills || [];
  const gradientFill = fills.find((fill) => fill && fill.type && fill.type.indexOf('GRADIENT') === 0);
  if (!gradientFill) continue;

  if (node.isMask === true) {
    skippedMaskGradient += 1;
    continue;
  }

  if (imageNodeIds.has(node.id)) {
    skippedRenderedAsImage += 1;
    continue;
  }

  const insideBooleanOperation = entry.ancestors.some((ancestor) => ancestor && ancestor.type === 'BOOLEAN_OPERATION');
  if (insideBooleanOperation) {
    skippedBooleanOperand += 1;
    continue;
  }

  if (hasHiddenAncestor(entry.ancestors)) {
    skippedHiddenAncestor += 1;
    continue;
  }

  if (node.visible === false) {
    skippedHiddenAncestor += 1;
    continue;
  }

  checkedGradients += 1;

  const handles = gradientFill.gradientHandlePositions || [];
  if (handles.length < 2) {
    findings.push({ id: node.id, name: node.name, kind: 'gradient-no-handles', detail: 'gradientHandlePositions 少于 2 点' });
    continue;
  }

  const rawStart = handles[0];
  const rawEnd = handles[1];
  const isVertical = Math.abs(rawStart.x - rawEnd.x) < 0.001;

  const isReversed = isVertical && rawStart.y > rawEnd.y;
  const handleStart = isReversed ? rawEnd : rawStart;
  const handleEnd = isReversed ? rawStart : rawEnd;

  const style = inlineStyles[node.id];
  const styleValue = style ? style.background || style.backgroundImage || '' : '';
  const cssStops = styleValue ? parseCssGradientStops(styleValue) : null;

  if (!cssStops || cssStops.length === 0) {
    findings.push({
      id: node.id,
      name: node.name,
      kind: 'gradient-not-rendered',
      detail: isVertical
        ? 'handle 起止 y=' + handleStart.y.toFixed(4) + ' / ' + handleEnd.y.toFixed(4) + '，产物无可解析渐变'
        : '非垂直渐变，需人工核角度'
    });
    continue;
  }

  const gradientKind = gradientFill.type || 'GRADIENT_LINEAR';

  if (gradientKind !== 'GRADIENT_LINEAR') {
    const expectedStops = (gradientFill.gradientStops || []).length;
    const actualStops = cssStops.length;
    if (expectedStops !== actualStops) {
      findings.push({
        id: node.id,
        name: node.name,
        kind: 'gradient-stop-count-mismatch',
        detail: gradientKind + ' 设计色标 ' + expectedStops + ' 个，产物 ' + actualStops + ' 个'
      });
    }
    continue;
  }

  if (!isVertical) {
    continue;
  }

  const needsClampStart = handleStart.y > 0.001;
  const needsClampEnd = handleEnd.y < 0.999;

  if ((needsClampStart || needsClampEnd) && cssStops.length < 3) {
    const segments = [];
    if (needsClampStart) {
      const startPercent = Math.round(handleStart.y * 10000) / 100;
      segments.push(
        '起点钳制 0%~' + startPercent + '% 应为 ' + cssStops[0].color + ' 纯色（handle0.y=' + handleStart.y.toFixed(4) + '）'
      );
    }
    if (needsClampEnd) {
      const endPercent = Math.round(handleEnd.y * 10000) / 100;
      segments.push(
        '终点钳制 ' + endPercent + '%~100% 应为 ' + cssStops[cssStops.length - 1].color + ' 纯色（handle1.y=' + handleEnd.y.toFixed(4) + '）'
      );
    }
    findings.push({
      id: node.id,
      name: node.name,
      kind: 'gradient-missing-clamp',
      detail:
        '产物只有 ' + cssStops.length + ' 个色标，但设计稿需要钳制段。' +
        segments.join('；') +
        '。钳制区被错误地参与渐变，导致该区域整体偏淡'
    });
  }

  if (needsClampStart && cssStops.length >= 3) {
    const thirdStopPosition = cssStops[1].position;
    const expectedPosition = Math.round(handleStart.y * 10000) / 100;
    if (Math.abs(thirdStopPosition - expectedPosition) > 1) {
      findings.push({
        id: node.id,
        name: node.name,
        kind: 'gradient-clamp-position-off',
        detail: '钳制段终点应为 ' + expectedPosition + '%，产物写的是 ' + thirdStopPosition + '%'
      });
    }
  }
}

for (const entry of entries) {
  const node = entry.node;
  if (node.isMask !== true) continue;
  checkedMasks += 1;

  if (hasHiddenAncestor(entry.ancestors)) {
    continue;
  }

  const style = inlineStyles[node.id];
  if (!style) {
    continue;
  }

  if (style.display === 'none') {
    findings.push({
      id: node.id,
      name: node.name,
      kind: 'mask-hidden',
      detail: 'isMask 节点被 display:none；蒙版必须作为父级裁剪实现，不能简单隐藏'
    });
    continue;
  }

  const hasBackground = Boolean(style.background || style.backgroundImage || style.backgroundColor);
  if (hasBackground) {
    findings.push({
      id: node.id,
      name: node.name,
      kind: 'mask-rendered-as-block',
      detail:
        'isMask 节点被当成可见色块渲染（' + (style.background || style.backgroundColor) + '）；' +
        '蒙版自身不应有可见背景，应按 maskType=' + (node.maskType || '?') + ' 裁剪兄弟节点'
    });
  }
}

console.log('=== 渐变 / 蒙版门禁（R-4.8 / R-4.9.1 / R-4.11.2）===');
console.log('检查渐变节点: ' + checkedGradients);
console.log('检查蒙版节点: ' + checkedMasks);
console.log('跳过（已转图片，渐变由图片承载）: ' + skippedRenderedAsImage);
console.log('跳过（isMask 节点，蒙版不渲染自身外观）: ' + skippedMaskGradient);
console.log('跳过（布尔运算操作数，由父节点整体导出）: ' + skippedBooleanOperand);
console.log('跳过（祖先 visible=false，设计稿本就不显示）: ' + skippedHiddenAncestor);
console.log('');

const checkedTotal = checkedGradients + checkedMasks;

if (checkedTotal === 0) {
  console.log('=== 空转检测（R-8.17）===');
  console.log('该设计稿没有渐变节点与蒙版节点，门禁未执行任何比对，不许报 PASS。');
  console.log('');
  console.log('SKIP 0 / 0');
  process.exit(2);
}

if (findings.length === 0) {
  console.log('PASS 0 / ' + checkedTotal);
  process.exit(0);
}

const grouped = {};
for (const finding of findings) {
  grouped[finding.kind] = (grouped[finding.kind] || 0) + 1;
}

console.log('=== 问题分类统计 ===');
for (const kind of Object.keys(grouped).sort()) {
  console.log('  ' + kind + ': ' + grouped[kind]);
}
console.log('');

console.log('=== 明细 ===');
for (const finding of findings) {
  console.log('[' + finding.id + '] ' + JSON.stringify(finding.name).slice(0, 28) + '  ' + finding.kind);
  console.log('    ' + finding.detail);
}

console.log('');
console.log('FAIL ' + findings.length + ' / ' + (checkedGradients + checkedMasks));
process.exit(1);
