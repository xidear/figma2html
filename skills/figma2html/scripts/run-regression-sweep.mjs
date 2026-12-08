import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);

function argOf(name, fallback) {
  const index = args.indexOf(name);
  if (index === -1) return fallback;
  return args[index + 1];
}

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const skillDirectory = path.resolve(scriptDirectory, '..');

const sampleDirectory = argOf('--samples', null);
const outputDirectory = argOf('--outputs', null);
const cdpEndpoint = argOf('--cdp', null);
const reportPath = argOf('--report', null);
const limit = Number(argOf('--limit', '0'));

if (!sampleDirectory || !outputDirectory) {
  console.error('Usage: run-regression-sweep.mjs --samples <样本目录> --outputs <产物目录> [--cdp <端点>] [--report <报告路径>] [--limit <数量>]');
  process.exit(1);
}

if (!fs.existsSync(sampleDirectory) || !fs.existsSync(outputDirectory)) {
  console.error('样本目录或产物目录不存在');
  process.exit(1);
}

const GATES = [
  { name: '元素覆盖', script: 'verify-node-coverage.mjs', kind: 'design-html' },
  { name: '布局结构', script: 'verify-layout-structure.mjs', kind: 'design-html' },
  { name: '渐变蒙版', script: 'verify-gradient-and-mask.mjs', kind: 'design-html' },
  { name: '视觉渲染', script: 'verify-visual-render.mjs', kind: 'design-html', needsCdp: true },
  { name: '颜色字体', script: 'verify-color-and-typography.mjs', kind: 'design-html', needsCdp: true },
  { name: '动效声明', script: 'verify-motion.mjs', kind: 'html-decisions' },
  { name: '渐变像素', script: 'verify-gradient-pixels.mjs', kind: 'design-html', needsCdp: true },
  { name: '动效播放', script: 'verify-motion-playback.mjs', kind: 'design-html', needsCdp: true },
  { name: '素材引用', script: 'verify-asset-references.mjs', kind: 'output-dir' }
];

const FRAMEWORK_GATES = [
  { name: '框架分层', script: 'verify-framework-layers.mjs', kind: 'output-dir' },
  { name: '数据资源', script: 'verify-data-and-resources.mjs', kind: 'output-dir' }
];

function runGate(gate, designPath, htmlPath, outputPath) {
  const gatePath = path.join(skillDirectory, 'scripts', gate.script);
  if (!fs.existsSync(gatePath)) {
    return { status: 'MISSING', detail: '脚本不存在: ' + gate.script };
  }

  const gateArgs = [gatePath];
  if (gate.kind === 'design-html') {
    gateArgs.push('--design', designPath, '--html', htmlPath);
    if (gate.needsCdp) {
      if (!cdpEndpoint) return { status: 'SKIPPED', detail: '未提供 CDP 端点' };
      gateArgs.push('--cdp', cdpEndpoint);
    }
  } else if (gate.kind === 'html-decisions') {
    gateArgs.push('--html', htmlPath);
    const decisionsPath = path.join(outputPath, 'decisions.md');
    if (fs.existsSync(decisionsPath)) gateArgs.push('--decisions', decisionsPath);
  } else {
    gateArgs.push('--output-dir', outputPath);
  }

  let output = '';
  try {
    output = execFileSync(process.execPath, gateArgs, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    output = (error.stdout || '') + (error.stderr || '');
  }

  const match = output.match(/(PASS|FAIL|SKIP)\s+(\d+)\s*\/\s*(\d+)/);
  if (!match) {
    return { status: 'ERROR', detail: '无法解析输出' };
  }
  return {
    status: match[1],
    failCount: Number(match[2]),
    total: Number(match[3])
  };
}

const sampleFiles = fs.readdirSync(sampleDirectory)
  .filter((name) => name.startsWith('frame-') && name.endsWith('.json'))
  .sort();

const limitedSamples = limit > 0 ? sampleFiles.slice(0, limit) : sampleFiles;

console.log('=== 回归扫描 ===');
console.log('样本目录: ' + sampleDirectory);
console.log('产物目录: ' + outputDirectory);
console.log('样本数: ' + limitedSamples.length + ' / ' + sampleFiles.length);
console.log('CDP: ' + (cdpEndpoint || '未提供（浏览器门禁将 SKIP）'));
console.log('');

const gateStats = new Map();
for (const gate of [...GATES, ...FRAMEWORK_GATES]) {
  gateStats.set(gate.name, { PASS: 0, FAIL: 0, SKIP: 0, ERROR: 0, MISSING: 0, total: 0 });
}

const failures = [];
let processed = 0;

for (const sampleFile of limitedSamples) {
  const sampleName = sampleFile.replace(/\.json$/, '');
  const designPath = path.join(sampleDirectory, sampleFile);
  const outputPath = path.join(outputDirectory, sampleName);
  const htmlPath = path.join(outputPath, 'index.html');

  if (!fs.existsSync(htmlPath)) {
    console.log('  跳过（无产物）: ' + sampleName);
    continue;
  }

  processed += 1;
  for (const gate of GATES) {
    const result = runGate(gate, designPath, htmlPath, outputPath);
    const stat = gateStats.get(gate.name);
    stat[result.status] += 1;
    stat.total += result.total;
    if (result.status === 'FAIL' || result.status === 'ERROR') {
      failures.push({ sample: sampleName, gate: gate.name, status: result.status, failCount: result.failCount });
    }
  }

  const frameworkResult = runGate(FRAMEWORK_GATES[0], designPath, htmlPath, outputPath);
  const frameworkStat = gateStats.get(FRAMEWORK_GATES[0].name);
  frameworkStat[frameworkResult.status] += 1;
  frameworkStat.total += frameworkResult.total;
  if (frameworkResult.status === 'FAIL' || frameworkResult.status === 'ERROR') {
    failures.push({ sample: sampleName, gate: FRAMEWORK_GATES[0].name, status: frameworkResult.status, failCount: frameworkResult.failCount });
  }

  const dataResult = runGate(FRAMEWORK_GATES[1], designPath, htmlPath, outputPath);
  const dataStat = gateStats.get(FRAMEWORK_GATES[1].name);
  dataStat[dataResult.status] += 1;
  dataStat.total += dataResult.total;
  if (dataResult.status === 'FAIL' || dataResult.status === 'ERROR') {
    failures.push({ sample: sampleName, gate: FRAMEWORK_GATES[1].name, status: dataResult.status, failCount: dataResult.failCount });
  }

  if (processed % 25 === 0) {
    console.log('  已处理 ' + processed + ' / ' + limitedSamples.length);
  }
}

console.log('');
console.log('=== 门禁分布 ===');
console.log('门禁          PASS  FAIL  SKIP  ERR  检查项');
for (const gate of [...GATES, ...FRAMEWORK_GATES]) {
  const stat = gateStats.get(gate.name);
  console.log('  ' + gate.name.padEnd(12)
    + String(stat.PASS).padStart(5)
    + String(stat.FAIL).padStart(6)
    + String(stat.SKIP).padStart(6)
    + String(stat.ERROR).padStart(5)
    + String(stat.total).padStart(8));
}

let totalPass = 0;
let totalFail = 0;
let totalSkip = 0;
let totalError = 0;
let totalChecks = 0;
for (const gate of [...GATES, ...FRAMEWORK_GATES]) {
  const stat = gateStats.get(gate.name);
  totalPass += stat.PASS;
  totalFail += stat.FAIL;
  totalSkip += stat.SKIP;
  totalError += stat.ERROR;
  totalChecks += stat.total;
}

console.log('');
console.log('=== 汇总 ===');
console.log('  样本: ' + processed);
console.log('  门禁次数: ' + (processed * (GATES.length + FRAMEWORK_GATES.length)));
console.log('  PASS: ' + totalPass + '  FAIL: ' + totalFail + '  SKIP: ' + totalSkip + '  ERR: ' + totalError);
console.log('  检查项总数: ' + totalChecks);

if (failures.length > 0) {
  console.log('');
  console.log('=== 失败明细 ===');
  for (const failure of failures.slice(0, 40)) {
    console.log('  ' + failure.sample + ' / ' + failure.gate + '  ' + failure.status + ' ' + (failure.failCount || ''));
  }
  if (failures.length > 40) {
    console.log('  （另有 ' + (failures.length - 40) + ' 项）');
  }
}

if (reportPath) {
  const report = {
    generatedAt: new Date().toISOString(),
    samples: processed,
    gateCount: GATES.length + FRAMEWORK_GATES.length,
    summary: { PASS: totalPass, FAIL: totalFail, SKIP: totalSkip, ERROR: totalError, checks: totalChecks },
    gates: [...GATES, ...FRAMEWORK_GATES].map((gate) => ({
      name: gate.name,
      script: gate.script,
      ...gateStats.get(gate.name)
    })),
    failures
  };
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 1) + '\n', 'utf8');
  console.log('');
  console.log('报告已写入: ' + reportPath);
}

process.exit(totalFail + totalError > 0 ? 1 : 0);
