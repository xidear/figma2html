import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);

function argOf(name, fallback) {
  const index = args.indexOf(name);
  if (index === -1) return fallback;
  return args[index + 1];
}

const outputDirectory = argOf('--output-dir', null);
const htmlPath = argOf('--html', null);

if (!outputDirectory && !htmlPath) {
  console.error('Usage: verify-mask-source.mjs --output-dir <产出目录> | --html <index.html> [--verbose]');
  process.exit(1);
}

const verbose = args.includes('--verbose');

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

const targets = htmlPath
  ? [path.resolve(htmlPath)]
  : collectFiles(outputDirectory, ['.html', '.css']);

if (targets.length === 0) {
  console.log('=== 遮罩源门禁（R-4.11.5.1）===');
  console.log('未找到 HTML 或 CSS 文件。');
  console.log('');
  console.log('SKIP 0 / 0');
  process.exit(2);
}

const maskPropertyPattern = /(?:-webkit-)?mask-image\s*:\s*([^;}]+)/gi;
const externalSvgPattern = /url\(\s*['"]?([^'")]+\.svg)['"]?\s*\)/i;
const dataUriPattern = /^url\(\s*['"]?data:image\/svg\+xml/i;
const gradientPattern = /^(?:repeating-)?(?:linear|radial|conic)-gradient\s*\(/i;

let checkedDeclarations = 0;
const findings = [];
const allowedSummary = { gradient: 0, dataUri: 0, none: 0, urlOther: 0 };

for (const filePath of targets) {
  const content = fs.readFileSync(filePath, 'utf8');
  const relativeName = outputDirectory
    ? path.relative(outputDirectory, filePath).split(path.sep).join('/')
    : path.basename(filePath);

  maskPropertyPattern.lastIndex = 0;
  let match;
  while ((match = maskPropertyPattern.exec(content)) !== null) {
    const value = match[1].trim();
    checkedDeclarations += 1;

    if (value === 'none') { allowedSummary.none += 1; continue; }
    if (dataUriPattern.test(value)) { allowedSummary.dataUri += 1; continue; }
    if (gradientPattern.test(value)) { allowedSummary.gradient += 1; continue; }

    const svgMatch = value.match(externalSvgPattern);
    if (svgMatch) {
      findings.push({
        file: relativeName,
        kind: 'mask-source-external-svg',
        detail: 'mask-image 引用外部 SVG 文件 "' + svgMatch[1] + '"，该写法实测遮罩结果为全透明'
      });
      continue;
    }

    allowedSummary.urlOther += 1;
  }
}

console.log('=== 遮罩源门禁（R-4.11.5.1）===');
console.log('扫描文件: ' + targets.length);
console.log('mask-image 声明: ' + checkedDeclarations);
console.log('');
console.log('=== 写法分类 ===');
console.log('  CSS 渐变:   ' + allowedSummary.gradient);
console.log('  内联 data URI: ' + allowedSummary.dataUri);
console.log('  none:       ' + allowedSummary.none);
console.log('  其他 url:   ' + allowedSummary.urlOther);
console.log('  外部 SVG:   ' + findings.length + '  ← 违规');
console.log('');

if (checkedDeclarations === 0) {
  console.log('未发现任何 mask-image 声明，门禁未执行比对。');
  console.log('');
  console.log('SKIP 0 / 0');
  process.exit(2);
}

if (findings.length === 0) {
  console.log('结论：全部遮罩源都是 CSS 渐变、内联 data URI 或 none。');
  console.log('');
  console.log('PASS 0 / ' + checkedDeclarations);
  process.exit(0);
}

console.log('=== 违规明细 ===');
for (const finding of findings) {
  console.log('[' + finding.kind + '] ' + finding.file);
  console.log('    ' + finding.detail);
  console.log('    改法：mask-image: linear-gradient(<angle>deg, rgba(255,255,255,1) 0%, rgba(255,255,255,0) 100%)');
}
if (verbose) {
  console.log('');
  console.log('依据：外部 SVG 作 CSS 遮罩时，Chrome 实测整块遮罩为全透明，元素消失。');
}
console.log('');
console.log('FAIL ' + findings.length + ' / ' + checkedDeclarations);
process.exit(1);
