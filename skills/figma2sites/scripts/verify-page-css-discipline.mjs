import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);

function argOf(name, fallback) {
  const index = args.indexOf(name);
  if (index === -1) return fallback;
  return args[index + 1];
}

const sourceDirectory = argOf('--src', null);

if (!sourceDirectory || !fs.existsSync(sourceDirectory)) {
  console.error('Usage: verify-page-css-discipline.mjs --src <页面源码目录>');
  process.exit(1);
}

function collectFiles(rootDirectory) {
  const results = [];
  (function walk(currentPath) {
    for (const entry of fs.readdirSync(currentPath, { withFileTypes: true })) {
      const fullPath = path.join(currentPath, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === 'unpackage' || entry.name.startsWith('.')) continue;
        walk(fullPath);
        continue;
      }
      if (!entry.name.endsWith('.vue') && !entry.name.endsWith('.scss') && !entry.name.endsWith('.css')) continue;
      results.push(fullPath);
    }
  })(sourceDirectory);
  return results;
}

function extractStyleBlocks(source) {
  const blocks = [];
  const pattern = /<style([^>]*)>([\s\S]*?)<\/style>/g;
  let match;
  while ((match = pattern.exec(source)) !== null) {
    blocks.push({ attributes: match[1], content: match[2], index: match.index });
  }
  return blocks;
}

function stripComments(cssText) {
  return cssText.replace(/\/\*[\s\S]*?\*\//g, '');
}

function normalizeSelector(selectorText) {
  return selectorText.replace(/\s+/g, ' ').trim();
}

function findRuleBodies(cssText) {
  const results = [];
  const pattern = /([^{}]+)\{([^{}]*)\}/g;
  let match;
  while ((match = pattern.exec(cssText)) !== null) {
    const selector = normalizeSelector(match[1]);
    if (!selector) continue;
    results.push({ selector, body: match[2] });
  }
  return results;
}

function selectorTargetsPageEdge(selectorText) {
  const normalized = normalizeSelector(selectorText);
  const parts = normalized.split(',').map((part) => part.trim()).filter(Boolean);
  for (const part of parts) {
    if (/^(page|body|html|uni-app|#app)$/.test(part)) return true;
    if (/^\.(app-page|page|app-bg-page|mall-page|shop-home-page|shop-page|home-content-bg)([\s.:>]|$)/.test(part)) return true;
    if (/^(\.app-page|\.page)([\s.:>]|$)/.test(part)) return true;
  }
  return false;
}

function ruleLooksLikePageEdge(selectorText) {
  const normalized = normalizeSelector(selectorText);
  const parts = normalized.split(',').map((part) => part.trim()).filter(Boolean);
  for (const part of parts) {
    if (/^(page|body|html|uni-app|#app)$/.test(part)) return true;
    if (part.indexOf('.app-page') === 0) return true;
    if (part.indexOf('.page') === 0 && part.length <= 8) return true;
  }
  return false;
}

const findings = [];
const files = collectFiles(sourceDirectory);

console.log('=== 页面 CSS 纪律门禁（R-14.4 / R-14.5）===');
console.log('扫描目录: ' + sourceDirectory);
console.log('扫描文件: ' + files.length);
console.log('');

let pageLevelRadiusCount = 0;
let globalBusinessStyleCount = 0;
let globalImportantCount = 0;
let rulesScanned = 0;

const radiusPattern = /border-radius\s*:\s*([^;]+)/;
const fullWidthPattern = /width\s*:\s*(100%|750rpx|100vw)/;

for (const filePath of files) {
  const relativePath = path.relative(sourceDirectory, filePath);
  const source = fs.readFileSync(filePath, 'utf8');

  const styleSources = [];

  if (filePath.endsWith('.vue')) {
    for (const block of extractStyleBlocks(source)) {
      styleSources.push({ content: block.content, scoped: block.attributes.indexOf('scoped') >= 0 });
    }
  } else {
    styleSources.push({ content: source, scoped: false });
  }

  for (const styleSource of styleSources) {
    const cleanedCss = stripComments(styleSource.content);
    const rules = findRuleBodies(cleanedCss);
    rulesScanned += rules.length;

    for (const rule of rules) {
      const radiusMatch = rule.body.match(radiusPattern);
      if (radiusMatch && ruleLooksLikePageEdge(rule.selector)) {
        pageLevelRadiusCount += 1;
        findings.push({
          file: relativePath,
          kind: 'page-edge-radius',
          detail: '页面级选择器带圆角：' + rule.selector + ' { border-radius: ' + radiusMatch[1].trim() + ' }'
        });
      }

      if (radiusMatch && fullWidthPattern.test(rule.body) && !styleSource.scoped) {
        findings.push({
          file: relativePath,
          kind: 'review-fullwidth-radius',
          detail: '全宽块带圆角，需人工确认是否页面边缘：' + rule.selector + ' { border-radius: ' + radiusMatch[1].trim() + ' }'
        });
      }

      if (!styleSource.scoped && /^(page|body|html|uni-app|#app)$/.test(rule.selector) && /background/.test(rule.body)) {
        globalBusinessStyleCount += 1;
        findings.push({
          file: relativePath,
          kind: 'global-page-background',
          detail: '非 scoped 的 <style> 给根选择器写背景：' + rule.selector + ' { ' + rule.body.trim().replace(/\s+/g, ' ').slice(0, 80) + ' }'
        });
      }

      if (rule.body.indexOf('!important') >= 0 && /background|color/.test(rule.body) && !styleSource.scoped) {
        globalImportantCount += 1;
        findings.push({
          file: relativePath,
          kind: 'global-important-visual',
          detail: '非 scoped 样式用 !important 强制视觉属性：' + rule.selector + ' { ' + rule.body.trim().replace(/\s+/g, ' ').slice(0, 80) + ' }'
        });
      }
    }
  }
}

console.log('=== 统计 ===');
console.log('页面级圆角: ' + pageLevelRadiusCount);
console.log('全局根选择器背景: ' + globalBusinessStyleCount);
console.log('全局 !important 视觉属性: ' + globalImportantCount);
console.log('');

if (findings.length === 0) {
  console.log('PASS 0 / ' + files.length);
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

console.log('=== 明细（前 40）===');
for (const finding of findings.slice(0, 40)) {
  console.log('[' + finding.kind + '] ' + finding.file);
  console.log('    ' + finding.detail);
}
if (findings.length > 40) {
  console.log('  ... 还有 ' + (findings.length - 40) + ' 条');
}

console.log('');
console.log('FAIL ' + findings.length + ' / ' + files.length);
process.exit(1);
