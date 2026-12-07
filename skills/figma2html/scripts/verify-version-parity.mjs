import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const args = process.argv.slice(2);

function argOf(name, fallback) {
  const index = args.indexOf(name);
  if (index === -1) return fallback;
  return args[index + 1];
}

const fullSkill = argOf('--full', null);
const frameSkill = argOf('--frame', null);

if (!fullSkill || !frameSkill) {
  console.error('Usage: verify-version-parity.mjs --full <figma2html 目录> --frame <figma2frame 目录>');
  process.exit(1);
}

const findings = [];
let checkedRules = 0;

function readText(filePath) {
  return fs.readFileSync(filePath, 'utf8');
}

function sha256Of(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function collectRuleIds(skillMarkdown) {
  const matches = skillMarkdown.match(/\*\*(R-\d+\.\d+(?:\.\d+)?)\*\*/g) || [];
  return new Set(matches.map((match) => match.replace(/\*\*/g, '')));
}

const fullSkillPath = path.join(fullSkill, 'SKILL.md');
const frameSkillPath = path.join(frameSkill, 'SKILL.md');

if (!fs.existsSync(fullSkillPath) || !fs.existsSync(frameSkillPath)) {
  console.error('找不到 SKILL.md');
  process.exit(1);
}

const fullText = readText(fullSkillPath);
const frameText = readText(frameSkillPath);
const fullRules = collectRuleIds(fullText);
const frameRules = collectRuleIds(frameText);

const FRAMEWORK_RULE_PATTERN = /^R-(7\.(7|8|9|10|11|12|13|14|15|16|17|18|19|20)|13\.)/;

const onlyInFull = [...fullRules].filter((rule) => !frameRules.has(rule));
const onlyInFrame = [...frameRules].filter((rule) => !fullRules.has(rule));

checkedRules += 1;
const unexpectedInFull = onlyInFull.filter((rule) => !FRAMEWORK_RULE_PATTERN.test(rule));
if (unexpectedInFull.length > 0) {
  findings.push({
    kind: 'fidelity-rule-missing-in-frame',
    detail: '单页版缺少还原层条款: ' + unexpectedInFull.join(', ')
  });
}

checkedRules += 1;
if (onlyInFrame.length > 0) {
  findings.push({
    kind: 'frame-has-extra-rule',
    detail: '单页版多出条款（完整版没有）: ' + onlyInFrame.join(', ')
  });
}

checkedRules += 1;
const expectedFrameworkCount = onlyInFull.filter((rule) => FRAMEWORK_RULE_PATTERN.test(rule)).length;
if (expectedFrameworkCount === 0) {
  findings.push({
    kind: 'framework-rule-set-empty',
    detail: '完整版没有任何框架层条款，拆分可能失效'
  });
}

const fullScripts = path.join(fullSkill, 'scripts');
const frameScripts = path.join(frameSkill, 'scripts');

checkedRules += 1;
if (!fs.existsSync(fullScripts) || !fs.existsSync(frameScripts)) {
  findings.push({ kind: 'scripts-directory-missing', detail: '两版都必须有 scripts 目录' });
} else {
  const fullScriptNames = fs.readdirSync(fullScripts).filter((name) => name.endsWith('.mjs'));
  const frameScriptNames = fs.readdirSync(frameScripts).filter((name) => name.endsWith('.mjs'));
  const sharedScripts = fullScriptNames.filter((name) => frameScriptNames.indexOf(name) >= 0);

  const sharedDifferences = [];
  for (const name of sharedScripts) {
    const fullHash = sha256Of(path.join(fullScripts, name));
    const frameHash = sha256Of(path.join(frameScripts, name));
    if (fullHash !== frameHash) sharedDifferences.push(name);
  }

  checkedRules += 1;
  const allowedDivergence = new Set(['generate-verify-md.mjs']);
  const unexpectedDivergence = sharedDifferences.filter((name) => !allowedDivergence.has(name));
  if (unexpectedDivergence.length > 0) {
    findings.push({
      kind: 'shared-script-diverged',
      detail: '共享脚本内容不一致: ' + unexpectedDivergence.join(', ') +
        '（只有 generate-verify-md.mjs 允许因门禁数量不同而不同）'
    });
  }

  checkedRules += 1;
  const fullOnly = fullScriptNames.filter((name) => frameScriptNames.indexOf(name) < 0);
  const allowedFullOnly = new Set([
    'verify-framework-layers.mjs',
    'verify-data-and-resources.mjs',
    'generate-dependency-graph.mjs',
    'verify-frozen-snapshot.mjs',
    'verify-version-parity.mjs'
  ]);
  const unexpectedFullOnly = fullOnly.filter((name) => !allowedFullOnly.has(name));
  if (unexpectedFullOnly.length > 0) {
    findings.push({
      kind: 'unexpected-full-only-script',
      detail: '完整版多出非框架层脚本: ' + unexpectedFullOnly.join(', ')
    });
  }

  checkedRules += 1;
  const frameworkOnlyScripts = new Set([
    'verify-framework-layers.mjs',
    'verify-data-and-resources.mjs',
    'generate-dependency-graph.mjs',
    'verify-frozen-snapshot.mjs',
    'verify-version-parity.mjs'
  ]);
  const leakedFrameworkScripts = frameScriptNames.filter((name) => frameworkOnlyScripts.has(name));
  if (leakedFrameworkScripts.length > 0) {
    findings.push({
      kind: 'frame-has-framework-script',
      detail: '单页版不应包含框架层脚本: ' + leakedFrameworkScripts.join(', ')
    });
  }

  console.log('=== 跨版本一致性门禁 ===');
  console.log('完整版: ' + fullSkill);
  console.log('单页版: ' + frameSkill);
  console.log('');
  console.log('=== 条款 ===');
  console.log('  完整版: ' + fullRules.size + ' 条');
  console.log('  单页版: ' + frameRules.size + ' 条');
  console.log('  完整版独有: ' + onlyInFull.length + ' 条（应全部为框架层）');
  console.log('  单页版独有: ' + onlyInFrame.length + ' 条（应为 0）');
  console.log('');
  console.log('=== 脚本 ===');
  console.log('  完整版: ' + fullScriptNames.length + ' 个');
  console.log('  单页版: ' + frameScriptNames.length + ' 个');
  console.log('  共享: ' + sharedScripts.length + ' 个');
  console.log('  共享但内容不同: ' + sharedDifferences.length + ' 个' + (sharedDifferences.length > 0 ? '（' + sharedDifferences.join(', ') + '）' : ''));
  console.log('  完整版独有: ' + fullOnly.length + ' 个');
  console.log('');
}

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
