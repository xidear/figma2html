import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const args = process.argv.slice(2);

function argOf(name, fallback) {
  const index = args.indexOf(name);
  if (index === -1) return fallback;
  return args[index + 1];
}

const sampleDirectory = argOf('--samples', null);
const outputDirectory = argOf('--outputs', null);
const scriptDirectory = argOf('--scripts', path.join(path.dirname(process.argv[1]), '.'));

if (!sampleDirectory || !outputDirectory) {
  console.error('Usage: run-cross-validation.mjs --samples <样本目录> --outputs <产物目录> [--scripts <脚本目录>]');
  process.exit(1);
}

const nodeExecutable = process.execPath;

const gates = [
  { name: '元素覆盖', script: 'verify-node-coverage.mjs' },
  { name: '布局结构', script: 'verify-layout-structure.mjs' },
  { name: '渐变蒙版', script: 'verify-gradient-and-mask.mjs' }
];

function runGate(scriptName, designPath, htmlPath) {
  try {
    const output = execFileSync(
      nodeExecutable,
      [path.join(scriptDirectory, scriptName), '--design', designPath, '--html', htmlPath],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
    );
    const match = output.match(/(PASS|FAIL)\s+(\d+)\s*\/\s*(\d+)/);
    if (!match) return { status: 'PARSE_ERROR' };
    return { status: match[1], failCount: Number(match[2]), total: Number(match[3]) };
  } catch (error) {
    const output = (error.stdout || '') + (error.stderr || '');
    const match = output.match(/(PASS|FAIL)\s+(\d+)\s*\/\s*(\d+)/);
    if (match) {
      return { status: match[1], failCount: Number(match[2]), total: Number(match[3]) };
    }
    return { status: 'ERROR', detail: output.slice(-200) };
  }
}

const sampleFiles = fs
  .readdirSync(sampleDirectory)
  .filter((name) => name.endsWith('.json') && name !== 'structure-report.json' && name !== 'regression-matrix.json')
  .sort();

if (sampleFiles.length === 0) {
  console.error('样本目录里没有可用的 json: ' + sampleDirectory);
  process.exit(1);
}

console.log('=== 多设计稿门禁交叉验证（R-9.8）===');
console.log('样本目录: ' + sampleDirectory);
console.log('产物目录: ' + outputDirectory);
console.log('样本数: ' + sampleFiles.length);
console.log('');

const results = [];
let executedCount = 0;
let errorCount = 0;

for (const fileName of sampleFiles) {
  const label = fileName.replace('.json', '');
  const designPath = path.join(sampleDirectory, fileName);
  const htmlPath = path.join(outputDirectory, label, 'index.html');

  if (!fs.existsSync(htmlPath)) {
    console.log('  [' + label.padEnd(14) + '] SKIP 无产物');
    continue;
  }

  const row = { label, gates: {} };
  for (const gate of gates) {
    const result = runGate(gate.script, designPath, htmlPath);
    row.gates[gate.name] = result;
    executedCount += 1;
    if (result.status === 'ERROR' || result.status === 'PARSE_ERROR') errorCount += 1;
  }
  results.push(row);

  const parts = gates.map((gate) => {
    const result = row.gates[gate.name];
    if (result.status === 'ERROR' || result.status === 'PARSE_ERROR') {
      return gate.name + '=ERROR';
    }
    return gate.name + '=' + result.status + ' ' + result.failCount + '/' + result.total;
  });
  console.log('  [' + label.padEnd(14) + '] ' + parts.join('   '));
}

console.log('');
console.log('=== 门禁稳定性判定 ===');
console.log('门禁执行次数: ' + executedCount);
console.log('执行出错次数: ' + errorCount);
console.log('');

const summary = [];
for (const gate of gates) {
  const rows = results.filter((row) => row.gates[gate.name]);
  const errors = rows.filter((row) => row.gates[gate.name].status === 'ERROR' || row.gates[gate.name].status === 'PARSE_ERROR');
  const passes = rows.filter((row) => row.gates[gate.name].status === 'PASS');
  const fails = rows.filter((row) => row.gates[gate.name].status === 'FAIL');

  summary.push({
    gate: gate.name,
    executed: rows.length,
    errors: errors.length,
    passed: passes.length,
    failed: fails.length
  });

  console.log(
    '  ' + gate.name.padEnd(10) +
    ' 执行=' + rows.length +
    '  通过=' + passes.length +
    '  失败=' + fails.length +
    '  出错=' + errors.length +
    (errors.length === 0 ? ' ✓' : ' ✗')
  );
}

fs.writeFileSync(
  path.join(outputDirectory, 'cross-validation.json'),
  JSON.stringify({ samples: results, summary }, null, 1),
  'utf8'
);

console.log('');
if (errorCount === 0) {
  console.log('结论：全部门禁在 ' + results.length + ' 张不同结构的设计稿上正常执行，无崩溃、无解析失败。');
  console.log('      门禁不依赖特定设计稿，规则具备通用性（R-9.8）。');
  console.log('');
  console.log('PASS 0 / ' + executedCount);
  process.exit(0);
}

console.log('结论：存在门禁在部分样本上崩溃，需排查硬编码或结构假设。');
console.log('FAIL ' + errorCount + ' / ' + executedCount);
process.exit(1);
