#!/usr/bin/env node

import fs from 'node:fs';

const args = process.argv.slice(2);

function argOf(name, fallback) {
  const index = args.indexOf(name);
  if (index === -1) return fallback;
  return args[index + 1];
}

const designPath = argOf('--design', null);
const htmlPath = argOf('--html', null);
const verbose = args.includes('--verbose');

if (!designPath || !htmlPath) {
  console.error('Usage: verify-node-coverage.mjs --design <node.json> --html <index.html> [--verbose]');
  process.exit(1);
}

const design = JSON.parse(fs.readFileSync(designPath, 'utf8'));
const html = fs.readFileSync(htmlPath, 'utf8');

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

const renderedIds = new Set();
const displayNoneIds = new Set();

for (const match of html.matchAll(/data-id="([^"]+)"([^>]*)/g)) {
  renderedIds.add(match[1]);
  const attributes = match[2];
  if (attributes.indexOf('display: none') >= 0 || attributes.indexOf('display:none') >= 0) {
    displayNoneIds.add(match[1]);
  }
}

function parseInlineStyles(source) {
  const styles = {};
  const pattern = /data-id="([^"]+)"[^>]*style="([^"]*)"/g;
  let match;
  while ((match = pattern.exec(source)) !== null) {
    const declarations = {};
    for (const part of match[2].split(';')) {
      const separator = part.indexOf(':');
      if (separator < 0) continue;
      declarations[part.slice(0, separator).trim()] = part.slice(separator + 1).trim();
    }
    styles[match[1]] = declarations;
  }
  return styles;
}

const inlineStyles = parseInlineStyles(html);

function isVisiblyRendered(node, ancestors) {
  const chain = ancestors.concat([node]);
  for (const element of chain) {
    if (displayNoneIds.has(element.id)) {
      return false;
    }
    const style = inlineStyles[element.id];
    if (style && style.display === 'none') {
      return false;
    }
  }
  return true;
}

const entries = collectEntries(design);
const rootId = design.id;

const shouldRender = [];
const missing = [];
const extraRendered = [];
const skippedHidden = [];
const booleanOperandIds = [];
let hiddenButEmittedOnly = 0;

for (const entry of entries) {
  const node = entry.node;
  if (node.id === rootId) continue;

  const isHidden = node.visible === false || hasHiddenAncestor(entry.ancestors);
  const visiblyRendered = renderedIds.has(node.id) && isVisiblyRendered(node, entry.ancestors);

  const insideBooleanOperation = entry.ancestors.some((ancestor) => ancestor && ancestor.type === 'BOOLEAN_OPERATION');
  if (insideBooleanOperation) {
    booleanOperandIds.push(node.id);
    continue;
  }

  if (isHidden) {
    skippedHidden.push(node.id);
    if (visiblyRendered) {
      extraRendered.push({ id: node.id, name: node.name, type: node.type, reason: '设计稿隐藏但产物实际可见' });
    } else if (renderedIds.has(node.id)) {
      hiddenButEmittedOnly += 1;
    }
    continue;
  }

  shouldRender.push(node);

  if (!visiblyRendered) {
    const box = node.absoluteBoundingBox || {};
    const emittedButHidden = renderedIds.has(node.id);
    missing.push({
      id: node.id,
      name: node.name,
      type: node.type,
      w: Math.round(box.width || 0),
      h: Math.round(box.height || 0),
      hasChildren: Array.isArray(node.children) && node.children.length > 0,
      isMask: node.isMask === true,
      isText: node.type === 'TEXT',
      emittedButHidden
    });
  }
}

const designIds = new Set(entries.map((entry) => entry.node.id));
for (const id of renderedIds) {
  if (!designIds.has(id)) {
    extraRendered.push({ id, name: '(设计稿中不存在)', type: '?', reason: '产物有但设计稿没有' });
  }
}

const missingTexts = missing.filter((item) => item.isText);
const missingMasks = missing.filter((item) => item.isMask);
const missingContainers = missing.filter((item) => item.hasChildren);
const missingLeafVisuals = missing.filter((item) => !item.hasChildren && !item.isText && !item.isMask);

console.log('=== 元素覆盖门禁（R-11.5 / R-4.7）===');
console.log('设计稿总节点: ' + entries.length + '（含根）');
console.log('应渲染节点: ' + shouldRender.length);
console.log('产物输出标签: ' + renderedIds.size);
console.log('设计稿隐藏节点: ' + skippedHidden.length + '（按 R-4.3 不应可见）');
console.log('布尔运算操作数: ' + booleanOperandIds.length + '（按 R-4.11.6 由父节点整体导出）');
console.log('隐藏节点输出但不可见: ' + hiddenButEmittedOnly + '（合规：标签在但 display:none）');
console.log('');

console.log('=== 分类统计 ===');
console.log('  缺失-文字节点:   ' + missingTexts.length);
console.log('  缺失-蒙版节点:   ' + missingMasks.length);
console.log('  缺失-容器节点:   ' + missingContainers.length);
console.log('  缺失-叶子图形:   ' + missingLeafVisuals.length);
console.log('  多余-产物有设计稿无: ' + extraRendered.length);
console.log('');

if (missingTexts.length > 0) {
  console.log('=== 缺失文字节点（最严重：设计稿的文案必须出现）===');
  for (const item of missingTexts) {
    console.log('  [' + item.id + '] ' + JSON.stringify(item.name).slice(0, 30) + '  ' + item.w + 'x' + item.h);
  }
  console.log('');
}

if (missingContainers.length > 0) {
  console.log('=== 缺失容器节点（前 20）===');
  for (const item of missingContainers.slice(0, 20)) {
    const hint = item.emittedButHidden ? '  [标签已输出但被 display:none 吞掉]' : '';
    console.log('  [' + item.id + '] ' + item.type + ' ' + JSON.stringify(item.name).slice(0, 30) + '  ' + item.w + 'x' + item.h + hint);
  }
  if (missingContainers.length > 20) {
    console.log('  ... 还有 ' + (missingContainers.length - 20) + ' 个');
  }
  console.log('');
}

if (missingLeafVisuals.length > 0 && verbose) {
  console.log('=== 缺失叶子图形节点（前 30）===');
  for (const item of missingLeafVisuals.slice(0, 30)) {
    console.log('  [' + item.id + '] ' + item.type + ' ' + JSON.stringify(item.name).slice(0, 30) + '  ' + item.w + 'x' + item.h);
  }
  if (missingLeafVisuals.length > 30) {
    console.log('  ... 还有 ' + (missingLeafVisuals.length - 30) + ' 个');
  }
  console.log('');
}

if (extraRendered.length > 0) {
  console.log('=== 多余节点（违反 R-4.7 禁脑补）===');
  for (const item of extraRendered.slice(0, 20)) {
    console.log('  [' + item.id + '] ' + item.type + ' ' + JSON.stringify(item.name).slice(0, 30) + '  ' + item.reason);
  }
  console.log('');
}

const totalProblems = missing.length + extraRendered.length;
const totalChecked = shouldRender.length + extraRendered.length;

if (totalChecked === 0) {
  console.log('=== 空转检测（R-8.17）===');
  console.log('设计稿没有应渲染节点，产物也没有多余节点，门禁未执行任何比对，不许报 PASS。');
  console.log('');
  console.log('SKIP 0 / 0');
  process.exit(2);
}

if (totalProblems === 0) {
  console.log('PASS 0 / ' + totalChecked);
  process.exit(0);
}

console.log('FAIL ' + totalProblems + ' / ' + totalChecked);
process.exit(1);
