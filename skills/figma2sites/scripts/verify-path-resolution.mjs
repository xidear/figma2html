import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const args = process.argv.slice(2);

function argOf(name, fallback) {
  const index = args.indexOf(name);
  if (index === -1) return fallback;
  return args[index + 1];
}

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const skillDirectory = argOf('--skill-dir', path.join(scriptDirectory, '..'));

const findings = [];
let checkedRules = 0;

function collectScripts(rootDirectory) {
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
      if (!entry.name.endsWith('.mjs')) continue;
      collected.push(absolute);
    }
  }
  return collected;
}

const scripts = collectScripts(skillDirectory);
const selfName = path.basename(fileURLToPath(import.meta.url));

function isSelf(scriptPath) {
  return path.basename(scriptPath) === selfName;
}

checkedRules += 1;
const manualFileUrl = [];
for (const scriptPath of scripts) {
  if (isSelf(scriptPath)) continue;
  const content = fs.readFileSync(scriptPath, 'utf8');
  const lines = content.split('\n');
  const relativeName = path.relative(skillDirectory, scriptPath).split(path.sep).join('/');
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!/file:\/\//.test(line)) continue;
    if (/pathToFileURL/.test(line)) continue;
    if (/^\s*\/\//.test(line)) continue;
    manualFileUrl.push({ file: relativeName, line: index + 1, text: line.trim() });
  }
}

if (manualFileUrl.length > 0) {
  findings.push({
    kind: 'manual-file-url',
    detail: manualFileUrl
      .map((item) => item.file + ':' + item.line + '  ' + item.text)
      .join('\n    ')
  });
}

checkedRules += 1;
const navigatesWithoutAbsolute = [];
for (const scriptPath of scripts) {
  if (isSelf(scriptPath)) continue;
  const content = fs.readFileSync(scriptPath, 'utf8');
  if (!/Page\.navigate/.test(content)) continue;
  const relativeName = path.relative(skillDirectory, scriptPath).split(path.sep).join('/');
  const usesPathToFileUrl = /pathToFileURL\s*\(\s*path\.resolve\s*\(/.test(content);
  const importsPathToFileUrl = /import\s*\{\s*pathToFileURL\s*\}/.test(content);
  if (!usesPathToFileUrl || !importsPathToFileUrl) {
    navigatesWithoutAbsolute.push(relativeName);
  }
}

if (navigatesWithoutAbsolute.length > 0) {
  findings.push({
    kind: 'navigate-without-absolute-url',
    detail: '调 Page.navigate 但未用 pathToFileURL(path.resolve(...)): ' + navigatesWithoutAbsolute.join(', ')
  });
}

checkedRules += 1;
const resolveChecks = [];
const relativeTestPath = path.join('fixtures', 'sample.html');
const builtUrl = pathToFileURL(path.resolve(relativeTestPath)).href;
if (!builtUrl.startsWith('file:///')) {
  resolveChecks.push('pathToFileURL 生成结果不以 file:/// 开头: ' + builtUrl);
}
if (builtUrl.indexOf('fixtures/sample.html') < 0) {
  resolveChecks.push('pathToFileURL 结果丢失相对路径: ' + builtUrl);
}

if (resolveChecks.length > 0) {
  findings.push({ kind: 'file-url-construction-broken', detail: resolveChecks.join('; ') });
}

console.log('=== 路径解析门禁（R-8.20）===');
console.log('扫描目录: ' + skillDirectory);
console.log('脚本数: ' + scripts.length);
console.log('');
console.log('=== 检查项 ===');
console.log('  手写 file:// 前缀:      ' + manualFileUrl.length + ' 处');
console.log('  Page.navigate 无绝对 URL: ' + navigatesWithoutAbsolute.length + ' 处');
console.log('  相对路径构造实测:       ' + (resolveChecks.length === 0 ? '通过' : '失败'));
console.log('  实测结果:               ' + builtUrl);
console.log('');

if (findings.length === 0) {
  console.log('PASS 0 / ' + checkedRules);
  process.exit(0);
}

console.log('=== 问题明细 ===');
for (const finding of findings) {
  console.log('[' + finding.kind + ']');
  console.log('    ' + finding.detail);
}
console.log('');
console.log('FAIL ' + findings.length + ' / ' + checkedRules);
process.exit(1);
