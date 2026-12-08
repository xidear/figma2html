import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);

function argOf(name, fallback) {
  const index = args.indexOf(name);
  if (index === -1) return fallback;
  return args[index + 1];
}

const outputDirectory = argOf('--output-dir', null);

if (!outputDirectory) {
  console.error('Usage: verify-framework-layers.mjs --output-dir <产出目录> [--verbose]');
  process.exit(1);
}

const verbose = args.includes('--verbose');
const findings = [];
let checkedFiles = 0;
let checkedRules = 0;

function relativeOf(absolutePath) {
  return path.relative(outputDirectory, absolutePath).split(path.sep).join('/');
}

function readText(filePath) {
  return fs.readFileSync(filePath, 'utf8');
}

function collectFiles(rootDirectory, extensions) {
  const collected = [];
  const stack = [rootDirectory];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch (error) {
      continue;
    }
    for (const entry of entries) {
      const absolute = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'assets' || entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
        stack.push(absolute);
        continue;
      }
      if (!extensions.some((extension) => entry.name.endsWith(extension))) continue;
      collected.push(absolute);
    }
  }
  return collected;
}

const htmlFiles = collectFiles(outputDirectory, ['.html']);
const cssFiles = collectFiles(outputDirectory, ['.css']);
const jsFiles = collectFiles(outputDirectory, ['.js']);

if (htmlFiles.length === 0) {
  console.log('=== 框架分层门禁（R-7.7 ~ R-7.18）===');
  console.log('产出目录: ' + outputDirectory);
  console.log('');
  console.log('未找到任何 HTML 文件。');
  console.log('');
  console.log('SKIP 0 / 0');
  process.exit(2);
}

const htmlContents = new Map();
for (const filePath of htmlFiles) {
  htmlContents.set(relativeOf(filePath), readText(filePath));
}

const cssContents = new Map();
for (const filePath of cssFiles) {
  cssContents.set(relativeOf(filePath), readText(filePath));
}

const allStyleText = [...cssContents.entries()].map(([name, content]) => ({ name, content }));

checkedFiles = htmlFiles.length + cssFiles.length;

function layerOfStyleFileName(fileName) {
  const base = path.basename(fileName).toLowerCase();
  if (base.indexOf('token') >= 0) return 'tokens';
  if (base.indexOf('base') >= 0 || base.indexOf('reset') >= 0) return 'base';
  if (base.indexOf('component') >= 0) return 'components';
  if (base.indexOf('page') >= 0) return 'pages';
  return null;
}

const singlePageMode = htmlFiles.length === 1;

if (singlePageMode) {
  const singleHtml = [...htmlContents.values()][0];
  const inlineStyleBytes = (singleHtml.match(/<style[^>]*>([\s\S]*?)<\/style>/g) || []).join('').length;
  console.log('=== 框架分层门禁（R-7.7 ~ R-7.18）===');
  console.log('产出目录: ' + outputDirectory);
  console.log('页面数: 1（单页模式）');
  console.log('CSS 文件: ' + cssFiles.length);
  console.log('内联样式字节: ' + inlineStyleBytes);
  console.log('');
  console.log('单页产出不要求四层分层（R-7.7 判据为「多页面产出时强制」）。');
  console.log('按 R-8.17，未执行分层比对，不许报 PASS。');
  console.log('');
  console.log('SKIP 0 / 0');
  process.exit(2);
}

const dependencyViolations = [];
const layerFileMap = new Map([
  ['tokens', []],
  ['base', []],
  ['components', []],
  ['pages', []]
]);
const unclassifiedStyleFiles = [];

for (const entry of allStyleText) {
  const layer = layerOfStyleFileName(entry.name);
  if (!layer) {
    unclassifiedStyleFiles.push(entry.name);
    continue;
  }
  layerFileMap.get(layer).push(entry);
}

const layerOrder = { tokens: 0, base: 1, components: 2, pages: 3 };
const importPattern = /@import\s+(?:url\()?['"]([^'"]+)['"]/g;

for (const [layer, entries] of layerFileMap) {
  for (const entry of entries) {
    importPattern.lastIndex = 0;
    let match;
    while ((match = importPattern.exec(entry.content)) !== null) {
      const importedName = match[1];
      const importedLayer = layerOfStyleFileName(importedName);
      if (!importedLayer) continue;
      if (layerOrder[importedLayer] > layerOrder[layer]) {
        dependencyViolations.push({
          from: entry.name,
          fromLayer: layer,
          to: importedName,
          toLayer: importedLayer
        });
      }
    }
  }
}

checkedRules += 1;
if (dependencyViolations.length > 0) {
  findings.push({
    rule: 'R-7.7',
    kind: 'layer-dependency-reversed',
    detail: dependencyViolations
      .map((item) => item.from + '（' + item.fromLayer + '）反向引用 ' + item.to + '（' + item.toLayer + '）')
      .join('；')
  });
}

checkedRules += 1;
const bareClassPattern = /\.(box|title|wrap|container|item|content|header|footer|list|row|cell|text|icon|image|btn|button|card|panel|mask|modal)(?![\w-])/g;
const bareClassHits = [];
const classAttributePattern = /class="([^"]+)"/g;

for (const [fileName, content] of htmlContents) {
  classAttributePattern.lastIndex = 0;
  const matches = new Set();
  let match;
  while ((match = classAttributePattern.exec(content)) !== null) {
    for (const className of match[1].split(/\s+/)) {
      bareClassPattern.lastIndex = 0;
      const bare = bareClassPattern.exec('.' + className);
      if (bare && bare[0] === '.' + className) matches.add('.' + className);
    }
  }
  if (matches.size > 0) {
    bareClassHits.push({ file: fileName, classes: [...matches] });
  }
}

for (const entry of allStyleText) {
  bareClassPattern.lastIndex = 0;
  const matches = new Set();
  let match;
  while ((match = bareClassPattern.exec(entry.content)) !== null) {
    matches.add(match[0]);
  }
  if (matches.size > 0) {
    const existing = bareClassHits.find((item) => item.file === entry.name);
    if (existing) {
      for (const className of matches) {
        if (existing.classes.indexOf(className) === -1) existing.classes.push(className);
      }
    } else {
      bareClassHits.push({ file: entry.name, classes: [...matches] });
    }
  }
}

if (bareClassHits.length > 0) {
  findings.push({
    rule: 'R-7.11',
    kind: 'bare-class-name',
    detail: bareClassHits
      .map((item) => item.file + ' 出现无前缀类名: ' + item.classes.join(', '))
      .join('；')
  });
}

checkedRules += 1;
const pageNamedComponentPattern = /\.(home|index|detail|list|mine|user|shop|order|cart|login|register|profile|search|category|message|setting)-([\w-]+)/g;
const pageNamedHits = [];
for (const entry of allStyleText) {
  if (layerOfStyleFileName(entry.name) !== 'components') continue;
  pageNamedComponentPattern.lastIndex = 0;
  const matches = new Set();
  let match;
  while ((match = pageNamedComponentPattern.exec(entry.content)) !== null) {
    matches.add(match[0]);
  }
  if (matches.size > 0) {
    pageNamedHits.push({ file: entry.name, classes: [...matches] });
  }
}

if (pageNamedHits.length > 0) {
  findings.push({
    rule: 'R-7.11',
    kind: 'component-named-by-page',
    detail: pageNamedHits
      .map((item) => item.file + ' 用页面名给组件类命名: ' + item.classes.join(', '))
      .join('；')
  });
}

checkedRules += 1;
const componentLayerFiles = layerFileMap.get('components');
if (componentLayerFiles.length === 0) {
  const sharedStructures = ['header', 'tabbar', 'tab-bar', 'list-item', 'carousel', 'swiper', 'grid-nav', 'modal', 'dialog', 'empty'];
  const sharedHits = [];
  for (const [fileName, content] of htmlContents) {
    for (const structure of sharedStructures) {
      const pattern = new RegExp('class="[^"]*\\b' + structure.replace(/-/g, '[-_]') + '\\b', 'i');
      if (pattern.test(content)) sharedHits.push({ file: fileName, structure });
    }
  }
  const structureCounts = new Map();
  for (const hit of sharedHits) {
    structureCounts.set(hit.structure, (structureCounts.get(hit.structure) || 0) + 1);
  }
  const repeatedStructures = [...structureCounts.entries()].filter(([, count]) => count >= 2);
  if (repeatedStructures.length > 0) {
    findings.push({
      rule: 'R-7.9',
      kind: 'repeated-structure-not-extracted',
      detail: repeatedStructures
        .map(([structure, count]) => structure + ' 在 ' + count + ' 个页面出现但无 components 层文件')
        .join('；')
    });
  }
}

checkedRules += 1;
const declarationBlocksBySignature = new Map();

function normalizeDeclarationBlock(body) {
  return body
    .split(';')
    .map((declaration) => declaration.trim().replace(/\s+/g, ' '))
    .filter(Boolean)
    .sort()
    .join(';');
}

for (const entry of allStyleText) {
  const layer = layerOfStyleFileName(entry.name);
  if (layer !== 'pages') continue;
  const rulePattern = /\.([\w-]+)\s*\{([^}]*)\}/g;
  let match;
  while ((match = rulePattern.exec(entry.content)) !== null) {
    const selectorName = match[1];
    const signature = normalizeDeclarationBlock(match[2]);
    if (signature.length < 12) continue;
    const declarationCount = signature.split(';').filter(Boolean).length;
    if (declarationCount < 2) continue;
    if (!declarationBlocksBySignature.has(signature)) {
      declarationBlocksBySignature.set(signature, []);
    }
    declarationBlocksBySignature.get(signature).push({ file: entry.name, selector: selectorName, declarationCount });
  }
}

const duplicatedBlocks = [...declarationBlocksBySignature.entries()]
  .filter(([, occurrences]) => {
    if (occurrences.length < 2) return false;
    const distinctFiles = new Set(occurrences.map((item) => item.file));
    const distinctSelectors = new Set(occurrences.map((item) => item.selector));
    return distinctFiles.size >= 2 || distinctSelectors.size >= 2;
  });

if (duplicatedBlocks.length > 0) {
  findings.push({
    rule: 'R-7.8',
    kind: 'duplicated-style-block',
    detail: duplicatedBlocks
      .slice(0, 6)
      .map(([, occurrences]) => {
        const distinctFiles = new Set(occurrences.map((item) => item.file)).size;
        const selectors = occurrences.map((item) => item.file + ' .' + item.selector).join(', ');
        return '相同声明块出现 ' + occurrences.length + ' 次，跨 ' + distinctFiles + ' 个文件（' + selectors + '），应上提到 components 或 tokens 层';
      })
      .join('；')
  });
}

checkedRules += 1;
const inlineStyleBlocks = [];
for (const [fileName, content] of htmlContents) {
  const blocks = content.match(/<style[^>]*>([\s\S]*?)<\/style>/g) || [];
  let totalBytes = 0;
  for (const block of blocks) totalBytes += block.length;
  const ratio = content.length > 0 ? totalBytes / content.length : 0;
  if (totalBytes > 512 && ratio > 0.2) {
    inlineStyleBlocks.push({ file: fileName, bytes: totalBytes, ratio: Math.round(ratio * 1000) / 10 });
  }
}

if (inlineStyleBlocks.length > 0) {
  findings.push({
    rule: 'R-7.11',
    kind: 'large-inline-style',
    detail: inlineStyleBlocks
      .map((item) => item.file + ' 内联样式 ' + item.bytes + ' 字节，占页面 ' + item.ratio + '%，应外置到分层 CSS')
      .join('；')
  });
}

checkedRules += 1;
const fixedListHeightHits = [];
const variableContainerPattern = /\.([\w-]*(?:list|feed|scroll|content)[\w-]*)\s*\{([^}]*)\}/g;
const fixedHeightPattern = /(?:^|;)\s*height:\s*(\d+)px/;

for (const entry of allStyleText) {
  variableContainerPattern.lastIndex = 0;
  let match;
  while ((match = variableContainerPattern.exec(entry.content)) !== null) {
    const selectorName = match[1];
    const body = match[2];
    const heightMatch = fixedHeightPattern.exec(body);
    if (!heightMatch) continue;
    fixedListHeightHits.push({ file: entry.name, selector: selectorName, height: Number(heightMatch[1]) });
  }
}

if (fixedListHeightHits.length > 0) {
  findings.push({
    rule: 'R-7.17',
    kind: 'fixed-height-on-variable-container',
    detail: fixedListHeightHits
      .map((item) => item.file + ' 的 .' + item.selector + ' 写死 height:' + item.height + 'px')
      .join('；')
  });
}

checkedRules += 1;
const dataPlaceholderCount = [...htmlContents.values()]
  .reduce((sum, content) => sum + (content.match(/data-(field|placeholder)=/g) || []).length, 0);

console.log('=== 框架分层门禁（R-7.7 ~ R-7.18）===');
console.log('产出目录: ' + outputDirectory);
console.log('页面数: ' + htmlFiles.length);
console.log('CSS 文件: ' + cssFiles.length);
console.log('JS 文件: ' + jsFiles.length);
console.log('');
console.log('=== 分层统计 ===');
for (const [layer, entries] of layerFileMap) {
  console.log('  ' + layer.padEnd(12) + entries.length + ' 个文件');
}
if (unclassifiedStyleFiles.length > 0) {
  console.log('  未归类      ' + unclassifiedStyleFiles.length + ' 个文件: ' + unclassifiedStyleFiles.slice(0, 5).join(', '));
}
console.log('');
console.log('=== 数据标注 ===');
console.log('  data-field / data-placeholder 总数: ' + dataPlaceholderCount);
console.log('');

if (findings.length === 0) {
  console.log('PASS 0 / ' + checkedRules);
  process.exit(0);
}

console.log('=== 问题明细 ===');
for (const finding of findings) {
  console.log('[' + finding.rule + '] ' + finding.kind);
  console.log('    ' + finding.detail);
}
if (verbose) {
  console.log('');
  console.log('=== 全部 CSS 文件 ===');
  for (const entry of allStyleText) {
    console.log('  ' + entry.name + '  ' + entry.content.length + ' 字节');
  }
}
console.log('');
console.log('FAIL ' + findings.length + ' / ' + checkedRules);
process.exit(1);
