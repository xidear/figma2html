import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const frozenDirectory = process.argv[2] || 'D:/works/ymy/.cursor/skills/figma-serenecare-v1-fidelity';
const manifestPath = path.join(frozenDirectory, 'FROZEN-MANIFEST.txt');

if (!fs.existsSync(manifestPath)) {
  console.error('找不到冻结清单: ' + manifestPath);
  process.exit(1);
}

const manifestLines = fs.readFileSync(manifestPath, 'utf8').split(/\r?\n/);
const expected = new Map();
let inTable = false;

for (const line of manifestLines) {
  if (line.startsWith('SHA256')) {
    inTable = true;
    continue;
  }
  if (!inTable) continue;
  if (line.startsWith('------')) continue;
  if (!line.trim()) continue;
  const match = line.match(/^([0-9A-F]{64})\s+(\d+)\s+(.+)$/);
  if (!match) continue;
  expected.set(match[3].trim(), { hash: match[1], size: Number(match[2]) });
}

const problems = [];
const actual = new Map();

for (const entry of fs.readdirSync(frozenDirectory, { withFileTypes: true })) {
  if (entry.name === 'FROZEN-MANIFEST.txt') continue;
  if (entry.isFile()) {
    actual.set(entry.name, path.join(frozenDirectory, entry.name));
  } else if (entry.isDirectory()) {
    const stack = [entry.name];
    while (stack.length > 0) {
      const relative = stack.pop();
      const absolute = path.join(frozenDirectory, relative);
      for (const child of fs.readdirSync(absolute, { withFileTypes: true })) {
        const childRelative = path.join(relative, child.name);
        if (child.isDirectory()) {
          stack.push(childRelative);
        } else {
          actual.set(childRelative, path.join(frozenDirectory, childRelative));
        }
      }
    }
  }
}

for (const [relative, info] of expected) {
  const absolute = actual.get(relative);
  if (!absolute) {
    problems.push('缺失文件: ' + relative);
    continue;
  }
  const content = fs.readFileSync(absolute);
  const hash = crypto.createHash('sha256').update(content).digest('hex').toUpperCase();
  if (hash !== info.hash) {
    problems.push('内容已变: ' + relative + '（期望 ' + info.hash.slice(0, 12) + '，实际 ' + hash.slice(0, 12) + '）');
  }
  if (content.length !== info.size) {
    problems.push('大小已变: ' + relative + '（期望 ' + info.size + '，实际 ' + content.length + '）');
  }
}

for (const relative of actual.keys()) {
  if (!expected.has(relative)) {
    problems.push('多出文件: ' + relative);
  }
}

console.log('=== 冻结副本完整性检查 ===');
console.log('目录: ' + frozenDirectory);
console.log('清单条目: ' + expected.size);
console.log('实际文件: ' + actual.size);
console.log('');

if (problems.length === 0) {
  console.log('PASS 冻结副本未被改动');
  process.exit(0);
}

console.log('FAIL 发现 ' + problems.length + ' 处差异:');
for (const problem of problems) console.log('  ' + problem);
process.exit(1);
