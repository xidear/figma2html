import fs from 'node:fs';

const args = process.argv.slice(2);

function argOf(name, fallback) {
  const index = args.indexOf(name);
  if (index === -1) return fallback;
  return args[index + 1];
}

const designPath = argOf('--design', null);
const htmlPath = argOf('--html', null);
const absoluteRatioLimit = Number(argOf('--absolute-ratio', '0.75'));

if (!designPath || !htmlPath) {
  console.error('Usage: verify-layout-structure.mjs --design <node.json> --html <index.html> [--absolute-ratio 0.75]');
  process.exit(1);
}

const design = JSON.parse(fs.readFileSync(designPath, 'utf8'));
const html = fs.readFileSync(htmlPath, 'utf8');

function parseStyles(source) {
  const result = {};
  const pattern = /data-id="([^"]+)"[^>]*style="([^"]*)"/g;
  let match;
  while ((match = pattern.exec(source)) !== null) {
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

function resolvePadding(style, side) {
  const shorthand = style.padding;
  const resolved = { top: 0, right: 0, bottom: 0, left: 0 };

  if (shorthand) {
    const parts = String(shorthand).trim().split(/\s+/).map((part) => parseFloat(part) || 0);
    if (parts.length === 1) {
      resolved.top = resolved.right = resolved.bottom = resolved.left = parts[0];
    } else if (parts.length === 2) {
      resolved.top = resolved.bottom = parts[0];
      resolved.right = resolved.left = parts[1];
    } else if (parts.length === 3) {
      resolved.top = parts[0];
      resolved.right = resolved.left = parts[1];
      resolved.bottom = parts[2];
    } else if (parts.length >= 4) {
      resolved.top = parts[0];
      resolved.right = parts[1];
      resolved.bottom = parts[2];
      resolved.left = parts[3];
    }
  }

  const individual = style['padding-' + side];
  if (individual !== undefined && individual !== null && String(individual).trim() !== '') {
    const parsed = parseFloat(individual);
    if (Number.isFinite(parsed)) {
      resolved[side] = parsed;
    }
  }

  return resolved[side];
}

const styles = parseStyles(html);
const entries = collectEntries(design);
const findings = [];

const positioned = [];
let absoluteCount = 0;
let flexContainerCount = 0;

for (const entry of entries) {
  const node = entry.node;
  if (node.visible === false || hasHiddenAncestor(entry.ancestors)) continue;

  const style = styles[node.id];
  if (!style) continue;
  if (style.display === 'none') continue;

  positioned.push({ node, style });
  if (style.position === 'absolute') absoluteCount += 1;
  if (style.display === 'flex') flexContainerCount += 1;
}

const absoluteRatio = positioned.length > 0 ? absoluteCount / positioned.length : 0;

const framesWithChildren = entries.filter(
  (entry) =>
    entry.node.type === 'FRAME' &&
    Array.isArray(entry.node.children) &&
    entry.node.children.length > 0 &&
    entry.node.visible !== false &&
    !hasHiddenAncestor(entry.ancestors)
);

const autoLayoutFrames = framesWithChildren.filter(
  (entry) => entry.node.layoutMode && entry.node.layoutMode !== 'NONE'
);

const autoLayoutCoverage = framesWithChildren.length > 0
  ? autoLayoutFrames.length / framesWithChildren.length
  : 0;

let flexChildrenPositionedAbsolute = 0;

let autoLayoutWithFlex = 0;
let autoLayoutWithoutFlex = 0;

for (const entry of autoLayoutFrames) {
  const node = entry.node;
  const style = styles[node.id];

  if (!style) {
    findings.push({
      id: node.id,
      name: node.name,
      kind: 'autolayout-missing',
      detail: '设计稿是 ' + node.layoutMode + ' 自动布局容器，但产物里没有该节点'
    });
    continue;
  }

  if (style.display === 'none') {
    continue;
  }

  const isFlex = style.display === 'flex';
  if (!isFlex) {
    autoLayoutWithoutFlex += 1;
    findings.push({
      id: node.id,
      name: node.name,
      kind: 'autolayout-not-flex',
      detail: '设计稿 ' + node.layoutMode + ' gap=' + node.itemSpacing + '，产物用的是 ' + (style.display || 'block') + '；自动布局必须用 flex 实现'
    });
    continue;
  }

  autoLayoutWithFlex += 1;

  const expectedDirection = node.layoutMode === 'HORIZONTAL' ? 'row' : 'column';
  const actualDirection = style['flex-direction'] || 'row';
  if (actualDirection !== expectedDirection) {
    findings.push({
      id: node.id,
      name: node.name,
      kind: 'autolayout-direction',
      detail: '设计稿 ' + node.layoutMode + ' 应为 ' + expectedDirection + '，产物是 ' + actualDirection
    });
  }

  const justifyMap = {
    MIN: 'flex-start',
    CENTER: 'center',
    MAX: 'flex-end',
    SPACE_BETWEEN: 'space-between'
  };
  const alignMap = {
    MIN: 'flex-start',
    CENTER: 'center',
    MAX: 'flex-end',
    BASELINE: 'baseline'
  };

  const expectedJustify = justifyMap[node.primaryAxisAlignItems];
  const actualJustify = style['justify-content'];
  if (expectedJustify && actualJustify && actualJustify !== expectedJustify) {
    findings.push({
      id: node.id,
      name: node.name,
      kind: 'autolayout-justify',
      detail: '设计稿 primaryAxisAlignItems=' + node.primaryAxisAlignItems + ' 应为 ' + expectedJustify + '，产物是 ' + actualJustify
    });
  }

  const expectedAlign = alignMap[node.counterAxisAlignItems];
  const actualAlign = style['align-items'];
  if (expectedAlign && actualAlign && actualAlign !== expectedAlign) {
    findings.push({
      id: node.id,
      name: node.name,
      kind: 'autolayout-align',
      detail: '设计稿 counterAxisAlignItems=' + node.counterAxisAlignItems + ' 应为 ' + expectedAlign + '，产物是 ' + actualAlign
    });
  }

  const expectedGap = node.itemSpacing;
  const actualGap = style.gap ? parseFloat(style.gap) : 0;
  const gapMatters = actualJustify !== 'space-between' && actualJustify !== 'space-around';

  if (expectedGap !== undefined && expectedGap !== null && expectedGap > 0 && gapMatters) {
    if (Math.abs(actualGap - expectedGap) > 1) {
      findings.push({
        id: node.id,
        name: node.name,
        kind: 'autolayout-gap',
        detail: '设计稿 itemSpacing=' + expectedGap + '，产物 gap=' + actualGap + '（两端对齐模式下 gap 不生效，此处已排除）'
      });
    }
  }

  const paddingChecks = [
    { field: 'paddingTop', side: 'top', design: node.paddingTop },
    { field: 'paddingRight', side: 'right', design: node.paddingRight },
    { field: 'paddingBottom', side: 'bottom', design: node.paddingBottom },
    { field: 'paddingLeft', side: 'left', design: node.paddingLeft }
  ];

  for (const check of paddingChecks) {
    if (!check.design || check.design === 0) continue;
    const actual = resolvePadding(style, check.side);
    if (Math.abs(actual - check.design) > 1) {
      findings.push({
        id: node.id,
        name: node.name,
        kind: 'autolayout-padding',
        detail: '设计稿 ' + check.field + '=' + check.design + '，产物 padding-' + check.side + '=' + actual
      });
    }
  }
}

for (const entry of autoLayoutFrames) {
  const node = entry.node;
  const childIds = (node.children || []).map((child) => child.id);

  for (const childId of childIds) {
    const childStyle = styles[childId];
    if (!childStyle) continue;
    if (childStyle.display === 'none') continue;
    if (childStyle.position !== 'absolute') continue;

    const childNode = (node.children || []).find((child) => child.id === childId);
    const constraints = (childNode && childNode.constraints) || {};
    const isIntentionalAbsolute =
      constraints.horizontal === 'MAX' ||
      (childNode && childNode.layoutPositioning === 'ABSOLUTE');

    if (isIntentionalAbsolute) continue;

    flexChildrenPositionedAbsolute += 1;
    findings.push({
      id: childId,
      name: childNode ? childNode.name : childId,
      kind: 'flex-child-absolute',
      detail:
        '父容器 [' + node.id + '] 是 ' + node.layoutMode + ' 自动布局，该子节点在产物里用了 position:absolute。' +
        '违反 R-5.4：auto-layout 的子节点应参与 flex 流，不许照抄绝对坐标'
    });
  }
}

console.log('=== 布局结构门禁（R-5.1 / R-5.3 / R-5.4 / R-5.8）===');
console.log('设计稿可见节点: ' + entries.filter((entry) => entry.node.visible !== false && !hasHiddenAncestor(entry.ancestors)).length);
console.log('产物可见节点: ' + positioned.length);
console.log('绝对定位: ' + absoluteCount + '（' + (absoluteRatio * 100).toFixed(1) + '%）参考值，非判据');
console.log('设计稿 auto-layout 覆盖率: ' + autoLayoutFrames.length + ' / ' + framesWithChildren.length + ' 个有子节点的 FRAME = ' + (autoLayoutCoverage * 100).toFixed(1) + '%');
console.log('flex 容器: ' + flexContainerCount);
console.log('');
console.log('=== 自动布局容器 ===');
console.log('设计稿 auto-layout: ' + autoLayoutFrames.length);
console.log('产物用 flex 实现: ' + autoLayoutWithFlex);
console.log('产物未用 flex: ' + autoLayoutWithoutFlex);
console.log('flex 子节点被绝对定位: ' + flexChildrenPositionedAbsolute);
console.log('');

if (positioned.length === 0) {
  console.log('=== 空转检测（R-8.17）===');
  console.log('产物里没有可见节点，门禁未执行任何比对，不许报 PASS。');
  console.log('');
  console.log('SKIP 0 / 0');
  process.exit(2);
}

if (findings.length === 0) {
  const denominator = autoLayoutFrames.length + 1;
  console.log('PASS 0 / ' + denominator);
  process.exit(0);
}

const grouped = {};
for (const finding of findings) {
  grouped[finding.kind] = (grouped[finding.kind] || 0) + 1;
}

console.log('=== 问题分类 ===');
for (const kind of Object.keys(grouped).sort()) {
  console.log('  ' + kind + ': ' + grouped[kind]);
}
console.log('');

console.log('=== 明细 ===');
for (const finding of findings.slice(0, 40)) {
  console.log('[' + finding.id + '] ' + JSON.stringify(finding.name).slice(0, 28) + '  ' + finding.kind);
  console.log('    ' + finding.detail);
}
if (findings.length > 40) {
  console.log('  ... 还有 ' + (findings.length - 40) + ' 条');
}

console.log('');
console.log('FAIL ' + findings.length + ' / ' + (autoLayoutFrames.length + 1));
process.exit(1);
