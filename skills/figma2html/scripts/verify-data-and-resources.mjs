import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);

function argOf(name, fallback) {
  const index = args.indexOf(name);
  if (index === -1) return fallback;
  return args[index + 1];
}

const outputDirectory = argOf('--output-dir', null);
const deliveryPath = argOf('--delivery', null);

if (!outputDirectory) {
  console.error('Usage: verify-data-and-resources.mjs --output-dir <产出目录> [--delivery <交付说明.md>] [--verbose]');
  process.exit(1);
}

const verbose = args.includes('--verbose');
const findings = [];
let checkedRules = 0;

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
        if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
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
const jsFiles = collectFiles(outputDirectory, ['.js', '.mjs']);

if (htmlFiles.length === 0) {
  console.log('=== 数据与资源门禁（R-7.13 ~ R-7.16）===');
  console.log('产出目录: ' + outputDirectory);
  console.log('');
  console.log('未找到任何 HTML 文件。');
  console.log('');
  console.log('SKIP 0 / 0');
  process.exit(2);
}

const htmlContents = new Map();
for (const filePath of htmlFiles) {
  htmlContents.set(path.relative(outputDirectory, filePath).split(path.sep).join('/'), readText(filePath));
}

const jsContents = new Map();
for (const filePath of jsFiles) {
  jsContents.set(path.relative(outputDirectory, filePath).split(path.sep).join('/'), readText(filePath));
}

const allHtml = [...htmlContents.values()].join('\n');
const allJs = [...jsContents.values()].join('\n');
const allText = allHtml + '\n' + allJs;

const unverifiedHits = [];
const dataIntegrationDeclared = /data-(?:field|placeholder|api|source)=/.test(allText)
  || /fetch\(|axios\.|request\(|\$api\./i.test(allJs);

checkedRules += 1;
const dataFieldCount = (allHtml.match(/data-field="[^"]+"/g) || []).length;
const dataPlaceholderCount = (allHtml.match(/data-placeholder="[^"]+"/g) || []).length;
const dataAnnotationTotal = dataFieldCount + dataPlaceholderCount;

const hardcodedDataPatterns = [
  { pattern: /(?:省|市|区|县)[：:]\s*[\u4e00-\u9fa5]{2,10}(?![^<]*<\/)/g, label: '硬编码行政区划' },
  { pattern: /\d+(?:\.\d+)?\s*km(?![^<]*\{\{)/gi, label: '硬编码距离值' },
  { pattern: /第\s*\d+\s*页\s*\/\s*共\s*\d+\s*页/g, label: '硬编码分页信息' }
];

const hardcodedHits = [];
for (const { pattern, label } of hardcodedDataPatterns) {
  pattern.lastIndex = 0;
  const matches = allHtml.match(pattern) || [];
  for (const match of new Set(matches)) {
    hardcodedHits.push({ label, value: match.trim() });
  }
}

if (hardcodedHits.length > 0 && dataAnnotationTotal === 0) {
  if (dataIntegrationDeclared) {
    findings.push({
      rule: 'R-7.13',
      kind: 'no-data-annotation',
      detail: '已声明接入数据，但页面出现疑似后端数据（' + hardcodedHits.map((item) => item.label + ': "' + item.value + '"').join('；') +
        '）且全文无 data-field / data-placeholder 标注'
    });
  } else {
    unverifiedHits.push({
      kind: 'data-not-integrated',
      detail: '页面出现疑似后端数据（' + hardcodedHits.map((item) => item.label + ': "' + item.value + '"').join('；') +
        '）但未声明接入数据，按 R-7.13 视为设计稿示例值，本次未验证'
    });
  }
} else if (hardcodedHits.length > 0 && dataAnnotationTotal > 0) {
  findings.push({
    rule: 'R-7.14',
    kind: 'hardcoded-backend-data',
    detail: '已做数据标注（' + dataAnnotationTotal + ' 处），但仍有硬编码: ' +
      hardcodedHits.map((item) => item.label + ': "' + item.value + '"').join('；')
  });
}

checkedRules += 1;
const provinceDataPatterns = [
  /(?:const|let|var)\s+\w*(?:province|city|district|region|area)\w*\s*=\s*\[/i,
  /(?:省|市|区|县)(?:列表|数据|数组)\s*=\s*\[/,
  /(?:const|let|var)\s+\w*(?:province|city|district)\w*\s*=\s*\{/i
];

const frontendRegionData = [];
for (const [name, content] of [...jsContents.entries(), ...htmlContents.entries()]) {
  for (const pattern of provinceDataPatterns) {
    if (pattern.test(content)) {
      frontendRegionData.push(name);
      break;
    }
  }
}

if (frontendRegionData.length > 0) {
  findings.push({
    rule: 'R-7.14',
    kind: 'frontend-region-data',
    detail: '前端内置行政区划数据: ' + frontendRegionData.join(', ') + '（应由后端下发）'
  });
}

checkedRules += 1;
const enumLiteralPattern = /([\w.]+(?:status|state|type|kind|level|category)[\w.]*)\s*===?\s*['"]([\w-]{2,30})['"]/gi;
const enumLiterals = new Map();
for (const [, content] of [...jsContents.entries(), ...htmlContents.entries()]) {
  enumLiteralPattern.lastIndex = 0;
  let match;
  while ((match = enumLiteralPattern.exec(content)) !== null) {
    const fieldName = match[1];
    const value = match[2];
    if (!enumLiterals.has(fieldName)) enumLiterals.set(fieldName, new Set());
    enumLiterals.get(fieldName).add(value);
  }
}

const suspiciousEnums = [...enumLiterals.entries()].filter(([, values]) => values.size >= 3);
if (suspiciousEnums.length > 0) {
  findings.push({
    rule: 'R-7.14',
    kind: 'enum-values-in-frontend',
    detail: suspiciousEnums
      .map(([field, values]) => field + ' 在前端比较了 ' + values.size + ' 个字面量: ' + [...values].join(', '))
      .join('；')
  });
}

checkedRules += 1;
const inputTags = allHtml.match(/<(?:input|textarea|select)\b[^>]*>/gi) || [];
const requiredMarkers = allHtml.match(/required|必填|\*/g) || [];
const formCount = (allHtml.match(/<form\b/gi) || []).length;
const submitButtons = (allHtml.match(/type="submit"/gi) || []).length;

const formRisk = [];
if (inputTags.length >= 3 && requiredMarkers.length === 0) {
  formRisk.push('页面有 ' + inputTags.length + ' 个输入控件但无任何必填标记');
}
if (inputTags.length >= 3 && formCount === 0) {
  formRisk.push('页面有 ' + inputTags.length + ' 个输入控件但无 <form> 容器');
}

if (formRisk.length > 0) {
  findings.push({
    rule: 'R-7.15',
    kind: 'missing-required-hint',
    detail: formRisk.join('；')
  });
}

checkedRules += 1;
const errorStatePatterns = [/\.(?:is-)?error\b/, /\.invalid\b/, /aria-invalid/, /\.has-error\b/];
const hasErrorState = errorStatePatterns.some((pattern) => pattern.test(allText));
const loadingPatterns = [/\.(?:is-)?loading\b/, /skeleton|骨架/i, /\.spinner\b/];
const hasLoadingState = loadingPatterns.some((pattern) => pattern.test(allText));
const emptyPatterns = [/\.(?:is-)?empty\b/, /empty-state|空状态|暂无数据/];
const hasEmptyState = emptyPatterns.some((pattern) => pattern.test(allText));

const missingStates = [];
const hasInteractiveElements = inputTags.length >= 3 || (allHtml.match(/<button\b/gi) || []).length >= 3;
const hasListContainer = /class="[^"]*(?:list|feed|scroll)/i.test(allHtml);

if (inputTags.length >= 3 && !hasErrorState) missingStates.push('有输入控件但无错误态样式');
if (hasInteractiveElements && !hasLoadingState) missingStates.push('有交互元素但无加载态（骨架屏 / spinner）');
if (hasListContainer && !hasEmptyState) missingStates.push('有列表容器但无空态样式');

checkedRules += 1;
const imageTags = allHtml.match(/<img\b[^>]*>/gi) || [];
const resourceIssues = [];

for (const imageTag of imageTags) {
  const srcMatch = imageTag.match(/src="([^"]+)"/);
  if (!srcMatch) continue;
  const source = srcMatch[1];
  const isRemote = /^https?:\/\//i.test(source);
  const isVector = /\.svg(?:\?|$)/i.test(source);
  const isDataUri = /^data:/i.test(source);
  if (isDataUri) continue;

  const styleMatch = imageTag.match(/style="([^"]*)"/);
  const styleText = styleMatch ? styleMatch[1] : '';
  const widthMatch = styleText.match(/width:\s*([\d.]+)px/);
  const heightMatch = styleText.match(/height:\s*([\d.]+)px/);
  const renderedWidth = widthMatch ? Number(widthMatch[1]) : 0;
  const renderedHeight = heightMatch ? Number(heightMatch[1]) : 0;
  const renderedArea = renderedWidth * renderedHeight;

  if (isRemote && !/loading="lazy"/i.test(imageTag)) {
    resourceIssues.push({ kind: 'remote-without-lazy', source });
  }

  if (!isRemote && !isVector && /\.(png|jpg|jpeg)$/i.test(source) && renderedArea >= 10000) {
    const absolute = path.join(outputDirectory, source.split('?')[0]);
    if (fs.existsSync(absolute)) {
      const size = fs.statSync(absolute).size;
      const bytesPerPixel = size / renderedArea;
      if (bytesPerPixel < 0.02) {
        resourceIssues.push({
          kind: 'low-resolution-raster',
          source,
          bytes: size,
          renderedArea: Math.round(renderedArea)
        });
      }
    }
  }
}

const groupedResourceIssues = new Map();
for (const issue of resourceIssues) {
  if (!groupedResourceIssues.has(issue.kind)) groupedResourceIssues.set(issue.kind, []);
  groupedResourceIssues.get(issue.kind).push(issue);
}

if (groupedResourceIssues.has('remote-without-lazy')) {
  findings.push({
    rule: 'R-7.16',
    kind: 'remote-image-without-lazy',
    detail: groupedResourceIssues.get('remote-without-lazy')
      .slice(0, 8)
      .map((item) => item.source)
      .join(', ') + (groupedResourceIssues.get('remote-without-lazy').length > 8 ? ' 等 ' + groupedResourceIssues.get('remote-without-lazy').length + ' 个' : '')
  });
}

if (groupedResourceIssues.has('low-resolution-raster')) {
  findings.push({
    rule: 'R-7.16',
    kind: 'low-resolution-raster',
    detail: groupedResourceIssues.get('low-resolution-raster')
      .slice(0, 8)
      .map((item) => item.source + '（' + item.bytes + ' 字节 / ' + item.renderedArea + ' 平方像素）')
      .join(', ')
  });
}

const vectorCount = imageTags.filter((tag) => /\.svg(?:\?|"|')/i.test(tag)).length;
const rasterCount = imageTags.filter((tag) => /\.(png|jpg|jpeg)(?:\?|"|')/i.test(tag)).length;

console.log('=== 数据与资源门禁（R-7.13 ~ R-7.16）===');
console.log('产出目录: ' + outputDirectory);
console.log('页面数: ' + htmlFiles.length);
console.log('JS 文件: ' + jsFiles.length);
console.log('');
console.log('=== 数据标注统计 ===');
console.log('  data-field:        ' + dataFieldCount);
console.log('  data-placeholder:  ' + dataPlaceholderCount);
console.log('');
console.log('=== 状态覆盖 ===');
console.log('  错误态样式: ' + (hasErrorState ? '有' : '无'));
console.log('  加载态样式: ' + (hasLoadingState ? '有' : '无'));
console.log('  空态样式:   ' + (hasEmptyState ? '有' : '无'));
console.log('');
console.log('=== 资源统计 ===');
console.log('  img 总数:  ' + imageTags.length);
console.log('  SVG:       ' + vectorCount);
console.log('  位图:      ' + rasterCount);
console.log('');

if (deliveryPath && fs.existsSync(deliveryPath)) {
  const delivery = readText(deliveryPath);
  checkedRules += 1;
  if (!/设计疏漏/.test(delivery)) {
    findings.push({
      rule: 'R-7.15',
      kind: 'missing-design-gap-section',
      detail: '交付说明缺少「设计疏漏清单」一节'
    });
  }
}

if (missingStates.length > 0) {
  findings.push({
    rule: 'R-7.15',
    kind: 'missing-state-registration',
    detail: missingStates.join('；')
  });
}

if (unverifiedHits.length > 0) {
  console.log('=== 未验证项（不计入 FAIL，见 R-8.17）===');
  for (const item of unverifiedHits) {
    console.log('  [' + item.kind + ']');
    console.log('      ' + item.detail);
  }
  console.log('');
}

if (findings.length === 0) {
  if (unverifiedHits.length > 0) {
    console.log('页面未声明接入数据，数据接入类判据（R-7.13 / R-7.14）未执行。');
    console.log('按 R-8.17，未执行比对的部分不许报 PASS。');
    console.log('');
    console.log('SKIP 0 / 0');
    process.exit(2);
  }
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
  console.log('=== 全部 img 标签 ===');
  for (const tag of imageTags.slice(0, 40)) console.log('  ' + tag.slice(0, 160));
}
console.log('');
const failedRuleCount = new Set(findings.map((finding) => finding.rule + '/' + finding.kind)).size;
console.log('检查项: ' + checkedRules + ' 项，命中问题: ' + failedRuleCount + ' 类');
console.log('FAIL ' + findings.length + ' / ' + checkedRules);
process.exit(1);
