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
  console.error('Usage: verify-code-structure.mjs --output-dir <产出目录> [--verbose]');
  process.exit(1);
}

const verbose = args.includes('--verbose');
const root = path.resolve(outputDirectory);

if (!fs.existsSync(root)) {
  console.error('产出目录不存在: ' + root);
  process.exit(1);
}

function collectFiles(extensions) {
  const collected = [];
  const stack = [root];
  while (stack.length > 0) {
    const current = stack.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const absolute = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
        stack.push(absolute);
        continue;
      }
      if (extensions.some((extension) => entry.name.endsWith(extension))) collected.push(absolute);
    }
  }
  return collected;
}

const cssFiles = collectFiles(['.css']);
const htmlFiles = collectFiles(['.html']);

if (cssFiles.length === 0 && htmlFiles.length === 0) {
  console.log('=== 代码结构门禁（R-7.21）===');
  console.log('未找到 CSS 或 HTML 文件。');
  console.log('');
  console.log('SKIP 0 / 0');
  process.exit(2);
}

const findings = [];
let checkedRules = 0;

const rules = [];
for (const file of cssFiles) {
  const content = fs.readFileSync(file, 'utf8');
  const relativeName = path.relative(root, file).split(path.sep).join('/');
  const withoutImports = content.replace(/@import\s+(?:url\()?["'][^"']+["']\)?[^;]*;/g, '');
  const rulePattern = /([^{}]+)\{([^{}]*)\}/g;
  let match;
  while ((match = rulePattern.exec(withoutImports)) !== null) {
    const selector = match[1].replace(/\/\*[\s\S]*?\*\//g, '').trim();
    const body = match[2].replace(/\s+/g, ' ').trim();
    if (!selector || selector.startsWith('@') || body.length === 0) continue;
    rules.push({ file: relativeName, selector, body });
  }
}

checkedRules += 1;
const blockGroups = new Map();
for (const rule of rules) {
  if (!blockGroups.has(rule.body)) blockGroups.set(rule.body, []);
  blockGroups.get(rule.body).push(rule);
}
const duplicatedBlocks = [...blockGroups.entries()].filter(([, items]) => items.length > 1);
if (duplicatedBlocks.length > 0) {
  findings.push({
    kind: 'duplicated-declaration-block',
    detail: duplicatedBlocks
      .map(([body, items]) => items.length + ' 处相同声明: ' + items.map((i) => i.file + ' ' + i.selector).join(' | ') + '  →  ' + body.slice(0, 70))
      .join('\n    ')
  });
}

checkedRules += 1;
const selectorFiles = new Map();
for (const rule of rules) {
  for (const single of rule.selector.split(',')) {
    const trimmed = single.trim();
    if (!trimmed) continue;
    if (!selectorFiles.has(trimmed)) selectorFiles.set(trimmed, new Set());
    selectorFiles.get(trimmed).add(rule.file);
  }
}
const crossFileSelectors = [...selectorFiles.entries()].filter(([, files]) => files.size > 1);
if (crossFileSelectors.length > 0) {
  findings.push({
    kind: 'selector-redefined-across-files',
    detail: crossFileSelectors.map(([selector, files]) => selector + '  ← ' + [...files].join(', ')).join('\n    ')
  });
}

checkedRules += 1;
const layerNames = new Set();
for (const file of cssFiles) {
  const baseName = path.basename(file, '.css');
  layerNames.add(baseName);
}
const expectedLayers = ['tokens', 'base', 'components', 'pages'];
const hasLayeredLayout = expectedLayers.every((layer) => layerNames.has(layer));
if (cssFiles.length > 1 && !hasLayeredLayout) {
  findings.push({
    kind: 'missing-layer-split',
    detail: 'CSS 文件为 [' + [...layerNames].join(', ') + ']，缺少四层中的: ' + expectedLayers.filter((l) => !layerNames.has(l)).join(', ')
  });
}

checkedRules += 1;
const htmlClasses = new Set();
for (const file of htmlFiles) {
  const content = fs.readFileSync(file, 'utf8');
  const classPattern = /class="([^"]*)"/g;
  let match;
  while ((match = classPattern.exec(content)) !== null) {
    for (const name of match[1].split(/\s+/)) if (name) htmlClasses.add(name);
  }
}

const definedClasses = new Set();
for (const selector of selectorFiles.keys()) {
  const classPattern = /\.(-?[_a-zA-Z][_a-zA-Z0-9-]*)/g;
  let match;
  while ((match = classPattern.exec(selector)) !== null) definedClasses.add(match[1]);
}

const deadClasses = [...definedClasses].filter((name) => !htmlClasses.has(name));
if (deadClasses.length > 0) {
  findings.push({
    kind: 'dead-class',
    detail: 'CSS 定义但 HTML 未使用: ' + deadClasses.map((n) => '.' + n).join(', ')
  });
}

checkedRules += 1;
const undefinedClasses = [...htmlClasses].filter((name) => !definedClasses.has(name));
if (undefinedClasses.length > 0) {
  findings.push({
    kind: 'undefined-class',
    detail: 'HTML 使用但 CSS 未定义: ' + undefinedClasses.map((n) => '.' + n).join(', ')
  });
}

checkedRules += 1;
const badNames = [];
const namePattern = /^\.(-?[_a-zA-Z][_a-zA-Z0-9-]*)$/;
const bannedPatterns = [
  /^\.(div|span|box|wrap|container|item|el|node|block)\d+$/i,
  /^\.(a|b|c|x|y|tmp|temp|test|foo|bar)\d*$/i,
  /^\.(style|css|rule)\d+$/i
];
for (const selector of selectorFiles.keys()) {
  const match = selector.match(namePattern);
  if (!match) continue;
  if (bannedPatterns.some((pattern) => pattern.test(selector))) badNames.push(selector);
}
if (badNames.length > 0) {
  findings.push({
    kind: 'meaningless-class-name',
    detail: '类名无信息量: ' + badNames.join(', ')
  });
}

checkedRules += 1;
const layerOrder = ['tokens', 'base', 'components', 'pages'];
const linkOrder = [];
for (const file of htmlFiles) {
  const content = fs.readFileSync(file, 'utf8');
  const linkPattern = /<link[^>]+href="([^"]+\.css)"/g;
  let match;
  while ((match = linkPattern.exec(content)) !== null) {
    const href = match[1];
    for (const layer of layerOrder) {
      if (href.includes(layer)) { linkOrder.push({ layer, href }); break; }
    }
  }
}
if (linkOrder.length > 1) {
  const indexes = linkOrder.map((item) => layerOrder.indexOf(item.layer));
  const isAscending = indexes.every((value, index) => index === 0 || value >= indexes[index - 1]);
  if (!isAscending) {
    findings.push({
      kind: 'layer-import-order',
      detail: 'CSS 引入顺序违反 tokens → base → components → pages: ' + linkOrder.map((i) => i.href).join(' → ')
    });
  }
}

checkedRules += 1;
const importViolations = [];
for (const file of cssFiles) {
  const content = fs.readFileSync(file, 'utf8');
  const relativeName = path.relative(root, file).split(path.sep).join('/');
  const currentLayer = layerOrder.find((layer) => relativeName.includes(layer));
  if (!currentLayer) continue;
  const currentIndex = layerOrder.indexOf(currentLayer);
  const importPattern = /@import\s+(?:url\()?["']([^"']+)["']/g;
  let match;
  while ((match = importPattern.exec(content)) !== null) {
    const importedLayer = layerOrder.find((layer) => match[1].includes(layer));
    if (!importedLayer) continue;
    const importedIndex = layerOrder.indexOf(importedLayer);
    if (importedIndex > currentIndex) {
      importViolations.push(relativeName + ' (' + currentLayer + ') 引入 ' + match[1] + ' (' + importedLayer + ')');
    }
  }
}
if (importViolations.length > 0) {
  findings.push({
    kind: 'layer-dependency-violation',
    detail: '低层引入高层: ' + importViolations.join('; ')
  });
}

checkedRules += 1;
const nestingFindings = [];
for (const file of htmlFiles) {
  const content = fs.readFileSync(file, 'utf8');
  const relativeName = path.relative(root, file).split(path.sep).join('/');
  const absoluteCount = (content.match(/position:\s*absolute/g) || []).length;
  const relativeCount = (content.match(/position:\s*relative/g) || []).length;
  const totalElements = (content.match(/<div|<section|<header|<footer|<main|<nav|<ul|<li/g) || []).length;
  if (totalElements > 10 && relativeCount === 0 && absoluteCount > 5) {
    nestingFindings.push(relativeName + ': ' + absoluteCount + ' 个绝对定位，0 个相对定位，' + totalElements + ' 个容器元素');
  }
}
if (nestingFindings.length > 0) {
  findings.push({
    kind: 'flat-absolute-structure',
    detail: '全部用绝对定位拍平，未体现父子包含: ' + nestingFindings.join('; ')
  });
}

console.log('=== 代码结构门禁（R-7.21）===');
console.log('产出目录: ' + root);
console.log('CSS 文件: ' + cssFiles.length);
console.log('HTML 文件: ' + htmlFiles.length);
console.log('CSS 规则: ' + rules.length);
console.log('唯一声明块: ' + blockGroups.size);
console.log('唯一选择器: ' + selectorFiles.size);
console.log('HTML 类名: ' + htmlClasses.size);
console.log('');

console.log('=== 七条判据 ===');
const criteria = [
  '共享抽取（无重复声明块）',
  '选择器不跨文件重复定义',
  '四层文件分层（tokens/base/components/pages）',
  '无死类（CSS 定义都被使用）',
  '无未定义类（HTML 类名都有样式）',
  '命名有信息量',
  '依赖单向（tokens → base → components → pages）',
  '父子包含（非全绝对定位拍平）'
];
const kindsInOrder = [
  'duplicated-declaration-block',
  'selector-redefined-across-files',
  'missing-layer-split',
  'dead-class',
  'undefined-class',
  'meaningless-class-name',
  'layer-dependency-violation',
  'flat-absolute-structure'
];
for (let index = 0; index < criteria.length; index += 1) {
  const hit = findings.find((f) => f.kind === kindsInOrder[index]);
  console.log('  ' + (index + 1) + '. ' + criteria[index].padEnd(38) + (hit ? 'FAIL' : 'PASS'));
}
console.log('');

if (findings.length === 0) {
  console.log('结论：八条结构判据全部通过。');
  console.log('');
  console.log('PASS 0 / ' + (checkedRules + 1));
  process.exit(0);
}

console.log('=== 问题明细 ===');
for (const finding of findings) {
  console.log('[' + finding.kind + ']');
  console.log('    ' + finding.detail);
}
console.log('');
console.log('FAIL ' + findings.length + ' / ' + (checkedRules + 1));
process.exit(1);
