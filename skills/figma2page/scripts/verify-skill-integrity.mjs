import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);

function argOf(name, fallback) {
  const index = args.indexOf(name);
  if (index === -1) return fallback;
  return args[index + 1];
}

const skillPath = argOf('--skill', null);

if (!skillPath || !fs.existsSync(skillPath)) {
  console.error('Usage: verify-skill-integrity.mjs --skill <SKILL.md>');
  process.exit(1);
}

const text = fs.readFileSync(skillPath, 'utf8');
const findings = [];

const definedIds = new Set();
for (const match of text.matchAll(/\*\*(R-\d+(?:\.\d+)*)\*\*/g)) {
  definedIds.add(match[1]);
}

const referencedIds = new Set();
for (const match of text.matchAll(/(?<!\*\*)R-(\d+(?:\.\d+)*)/g)) {
  const id = 'R-' + match[1];
  referencedIds.add(id);
}

const dangling = [];
for (const id of referencedIds) {
  if (definedIds.has(id)) continue;
  if (/^R-\d+$/.test(id)) continue;
  if (id === 'R-4' || id === 'R-5' || id === 'R-8') continue;
  dangling.push(id);
}
for (const id of dangling.sort()) {
  findings.push({ kind: 'dangling-reference', detail: '引用了不存在的条款 ' + id });
}

const duplicates = [];
const seen = new Set();
for (const match of text.matchAll(/\*\*(R-\d+(?:\.\d+)*)\*\*/g)) {
  if (seen.has(match[1])) duplicates.push(match[1]);
  seen.add(match[1]);
}
for (const id of [...new Set(duplicates)]) {
  findings.push({ kind: 'duplicate-id', detail: '条款编号重复 ' + id });
}

const hardcodePatterns = [
  { pattern: /\b\d{2,4}:\d{2,5}\b/g, label: '节点 id' },
  { pattern: /\b\d{4,}x\d{3,}\b/g, label: '固定画布尺寸' },
  { pattern: /375x812|1920x/g, label: '固定画板尺寸' }
];

const ruleSectionEnd = text.indexOf('## 11. 红线');
const rulesPart = ruleSectionEnd > 0 ? text.slice(0, ruleSectionEnd) : text;

const withoutExamples = rulesPart.replace(/^> .*$/gm, '');

for (const { pattern, label } of hardcodePatterns) {
  const matches = [...withoutExamples.matchAll(pattern)].map((match) => match[0]);
  const unique = [...new Set(matches)];
  if (unique.length > 0) {
    findings.push({
      kind: 'hardcode-in-rules',
      detail: '规则正文出现' + label + '（应只在反例引用中出现）: ' + unique.slice(0, 8).join(', ') + (unique.length > 8 ? ' 等' + unique.length + '处' : '')
    });
  }
}

const scriptDirectory = path.join(path.dirname(skillPath), 'scripts');
const referencedScripts = [...text.matchAll(/`([a-z-]+\.mjs)`/g)].map((match) => match[1]);
const uniqueScripts = [...new Set(referencedScripts)];

const portabilityTerms = [
  { pattern: /serenecare/gi, label: '项目名 serenecare' },
  { pattern: /云沐源|云牧原|云栖|新乡族谱/gi, label: '业务文案' },
  { pattern: /ymy-[a-z]/gi, label: '仓库/端名 ymy-*' },
  { pattern: /develop_ymy|wt-develop|wt-testing/gi, label: '分支/库名' },
  { pattern: /cemeterymall|shop-home|shop-tabbar|wanlshop/gi, label: '组件/模块名' },
  { pattern: /fa_[a-z_]+/gi, label: '表名前缀 fa_*' },
  { pattern: /subpkg\/[a-z]/gi, label: '页面路径 subpkg/*' },
  { pattern: /HBuilderX/gi, label: '项目专有工具 HBuilderX' },
  { pattern: /127\.0\.0\.1:\d{4,5}/g, label: '固定端口' }
];

const rulesBodyStart = text.indexOf('## 1. 总纲');
const rulesBodyEnd = text.indexOf('## 14. 历史事故教训');
const portabilityScope =
  rulesBodyStart >= 0 && rulesBodyEnd > rulesBodyStart
    ? text.slice(rulesBodyStart, rulesBodyEnd)
    : text;

const withoutBlockquotes = portabilityScope.replace(/^> .*$/gm, '');

for (const { pattern, label } of portabilityTerms) {
  const matches = [...withoutBlockquotes.matchAll(pattern)].map((match) => match[0]);
  const unique = [...new Set(matches)];
  if (unique.length > 0) {
    findings.push({
      kind: 'project-specific-in-rules',
      detail: '规则正文出现' + label + '：' + unique.slice(0, 5).join(', ') + (unique.length > 5 ? ' 等' + unique.length + '处' : '')
    });
  }
}

const referenceDirectory = path.join(path.dirname(scriptDirectory), 'reference');

for (const scriptName of uniqueScripts) {
  const fullPath = path.join(scriptDirectory, scriptName);
  if (fs.existsSync(fullPath)) continue;
  const referencePath = path.join(referenceDirectory, scriptName);
  if (fs.existsSync(referencePath)) continue;
  findings.push({ kind: 'missing-script', detail: '文档引用的脚本不存在: scripts/' + scriptName + ' 或 reference/' + scriptName });
}

if (fs.existsSync(scriptDirectory)) {
  for (const fileName of fs.readdirSync(scriptDirectory)) {
    if (!fileName.endsWith('.mjs')) continue;
    if (!uniqueScripts.includes(fileName)) {
      findings.push({ kind: 'unreferenced-script', detail: '脚本存在但文档未引用: scripts/' + fileName });
    }
    const scriptText = fs.readFileSync(path.join(scriptDirectory, fileName), 'utf8');
    const scriptNodeIds = [...scriptText.matchAll(/\b\d+:\d+\b/g)].map((match) => match[0]);
    if (scriptNodeIds.length > 0) {
      findings.push({
        kind: 'hardcode-in-script',
        detail: fileName + ' 含硬编码节点 id: ' + [...new Set(scriptNodeIds)].join(', ')
      });
    }
  }
}

console.log('=== Skill 自检（R-9.8.3 / R-12.7）===');
console.log('文件: ' + skillPath);
console.log('字节: ' + text.length);
console.log('定义条款: ' + definedIds.size);
console.log('被引用条款: ' + referencedIds.size);
console.log('引用脚本: ' + uniqueScripts.length);
console.log('');

if (findings.length === 0) {
  console.log('PASS 0 / ' + (definedIds.size + uniqueScripts.length));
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
for (const finding of findings) {
  console.log('  [' + finding.kind + '] ' + finding.detail);
}

console.log('');
console.log('FAIL ' + findings.length + ' / ' + (definedIds.size + uniqueScripts.length));
process.exit(1);
