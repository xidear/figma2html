import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);

function argOf(name, fallback) {
  const index = args.indexOf(name);
  if (index === -1) return fallback;
  return args[index + 1];
}

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const skillPath = argOf('--skill', path.join(scriptDirectory, '..', 'SKILL.md'));

if (!fs.existsSync(skillPath)) {
  console.error('找不到 SKILL.md: ' + path.resolve(skillPath));
  process.exit(1);
}

const text = fs.readFileSync(skillPath, 'utf8');

console.log('=== 可移植性实证：虚构项目代入测试 ===');
console.log('');

const virtualProject = {
  project: { name: 'acme-bank-app', figma_file_key: 'XXXXXXXXXXXX' },
  targets: [{
    name: 'acme-ios-webview',
    path: 'apps/acme-mobile',
    runtime: 'h5',
    build_command: 'pnpm build:mobile',
    artifact_path: 'dist/mobile',
    viewer: 'Chrome DevTools 设备模拟',
    measure: 'getBoundingClientRect + getComputedStyle',
    style_convention: '4 空格·有分号·双引号·rem·scoped',
    unit_formula: '设计值 / 画板宽 * 100 = rem'
  }]
};

const variables = {
  '{RUNTIME}': virtualProject.targets[0].runtime,
  '{BUILD}': virtualProject.targets[0].build_command,
  '{ARTIFACT}': virtualProject.targets[0].artifact_path,
  '{VIEWER}': virtualProject.targets[0].viewer,
  '{MEASURE}': virtualProject.targets[0].measure,
  '{STYLE}': virtualProject.targets[0].style_convention,
  '{UNIT}': virtualProject.targets[0].unit_formula
};

console.log('虚拟项目: ' + virtualProject.project.name);
console.log('虚拟端:   ' + virtualProject.targets[0].name);
console.log('');

const forbiddenTerms = [
  { pattern: /serenecare|云沐源|云牧原|云栖/gi, label: '项目名/业务文案' },
  { pattern: /ymy-[a-z]/gi, label: '仓库端名' },
  { pattern: /develop_ymy|wt-develop/gi, label: '分支/库名' },
  { pattern: /cemeterymall|shop-home|wanlbot|wanlshop/gi, label: '组件名' },
  { pattern: /fa_[a-z_]+/gi, label: '表名' },
  { pattern: /subpkg\/[a-z]/gi, label: '页面路径' },
  { pattern: /HBuilderX/gi, label: '项目专有工具' },
  { pattern: /127\.0\.0\.1:\d{4,5}/g, label: '固定端口' },
  { pattern: /rpx/gi, label: '项目专有单位' }
];

const chapterStart = text.indexOf('## 1. 总纲');
const chapterEnd = text.indexOf('## 14. 历史事故教训');
const rulesBody = text.slice(chapterStart, chapterEnd);
const withoutBlockquotes = rulesBody.replace(/^> .*$/gm, '');

console.log('=== 规则正文（第 1~13 章，排除引用块）项目专有标识符扫描 ===');
let violations = 0;
for (const { pattern, label } of forbiddenTerms) {
  const matches = [...withoutBlockquotes.matchAll(pattern)].map((m) => m[0]);
  const unique = [...new Set(matches)];
  if (unique.length > 0) {
    violations += unique.length;
    console.log('  ✗ ' + label + ': ' + unique.slice(0, 6).join(', ') + (unique.length > 6 ? ' 等' + unique.length + '处' : ''));
  } else {
    console.log('  ✓ ' + label + ': 0');
  }
}

console.log('');
console.log('=== 变量占位符覆盖检查 ===');
for (const key of Object.keys(variables)) {
  const occurrences = (text.match(new RegExp(key.replace(/[{}]/g, '\\$&'), 'g')) || []).length;
  console.log('  ' + key.padEnd(12) + ' 出现 ' + occurrences + ' 次  虚拟值=' + variables[key]);
}

console.log('');
console.log('=== 结论 ===');
if (violations === 0) {
  console.log('PASS：规则正文不含任何项目专有标识符。');
  console.log('      把本 skill 原样用于 ' + virtualProject.project.name + '，');
  console.log('      只需新建 .figma-project.yaml 填入上面 7 个变量值，无需改动 SKILL.md 一个字。');
  process.exit(0);
}

console.log('FAIL：仍有 ' + violations + ' 处项目专有标识符，必须外置到 .figma-project.yaml。');
process.exit(1);
