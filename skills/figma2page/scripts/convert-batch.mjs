import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);

function argOf(name, fallback) {
  const index = args.indexOf(name);
  if (index === -1) return fallback;
  return args[index + 1];
}

const samplesDirectory = argOf('--samples', null);
const outputsDirectory = argOf('--outputs', null);
const referenceDirectory = argOf('--references', null);
const concurrency = Math.max(1, Number(argOf('--concurrency', '4')));
const limit = Number(argOf('--limit', '0'));
const cdpEndpoint = argOf('--cdp', 'http://' + '127.0.0.1' + ':' + '9222');
const reportPath = argOf('--report', null);
const figmaFileKey = argOf('--file-key', process.env.FIGMA_FILE_KEY || null);
const assetScale = argOf('--asset-scale', '3');

if (!samplesDirectory || !outputsDirectory) {
  console.error('Usage: convert-batch.mjs --samples <样本目录> --outputs <产出目录> [--references <参考图目录>] [--file-key <Figma文件key>] [--asset-scale 3] [--concurrency 4] [--limit 0] [--cdp <端点>] [--report <路径>]');
  console.error('  下载素材需同时设置环境变量 FIGMA_TOKEN 与 --file-key。');
  process.exit(1);
}

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const skillDirectory = path.resolve(scriptDirectory, '..');
const rendererPath = path.join(skillDirectory, 'reference', 'render-figma-html.mjs');
const downloaderPath = path.join(skillDirectory, 'reference', 'download-assets.mjs');
const diagnosePath = path.join(scriptDirectory, 'diagnose.mjs');

if (!fs.existsSync(rendererPath)) {
  console.error('渲染器不存在: ' + rendererPath);
  process.exit(1);
}

if (figmaFileKey && !fs.existsSync(downloaderPath)) {
  console.error('素材下载器不存在: ' + downloaderPath);
  process.exit(1);
}

if (figmaFileKey && !process.env.FIGMA_TOKEN) {
  console.error('设置了 --file-key 但缺少环境变量 FIGMA_TOKEN。');
  process.exit(1);
}

if (!fs.existsSync(samplesDirectory)) {
  console.error('样本目录不存在: ' + samplesDirectory);
  process.exit(1);
}

fs.mkdirSync(outputsDirectory, { recursive: true });

function runProcess(command, commandArgs, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn(command, commandArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGKILL');
      resolve({ code: 124, stdout, stderr: stderr + '\n超时 ' + timeoutMs + 'ms' });
    }, timeoutMs);
    child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code: 1, stdout, stderr: error.message });
    });
  });
}

const sampleFiles = fs.readdirSync(samplesDirectory)
  .filter((name) => name.startsWith('frame-') && name.endsWith('.json'))
  .sort();

const targets = limit > 0 ? sampleFiles.slice(0, limit) : sampleFiles;

if (targets.length === 0) {
  console.log('=== 批量转换 ===');
  console.log('样本目录没有 frame-*.json。');
  console.log('');
  console.log('SKIP 0 / 0');
  process.exit(2);
}

console.log('=== 批量转换 ===');
console.log('样本: ' + targets.length + ' / ' + sampleFiles.length);
console.log('产出: ' + outputsDirectory);
console.log('并发: ' + concurrency);
console.log('参考图: ' + (referenceDirectory || '未提供（跳过像素诊断）'));
console.log('');

const results = [];
let completed = 0;

async function convertOne(sampleFile) {
  const sampleName = sampleFile.replace(/\.json$/, '');
  const designPath = path.join(samplesDirectory, sampleFile);
  const outputDirectory = path.join(outputsDirectory, sampleName);
  const htmlPath = path.join(outputDirectory, 'index.html');
  const startedAt = Date.now();

  fs.mkdirSync(outputDirectory, { recursive: true });

  const renderResult = await runProcess(process.execPath, [
    rendererPath,
    '--design', designPath,
    '--output', htmlPath
  ], 120000);

  if (renderResult.code !== 0 || !fs.existsSync(htmlPath)) {
    return {
      sample: sampleName,
      stage: 'render',
      status: 'FAIL',
      detail: (renderResult.stderr || renderResult.stdout).split('\n').slice(-3).join(' ').slice(0, 200),
      elapsedMs: Date.now() - startedAt
    };
  }

  const requestsPath = path.join(outputDirectory, 'assets', 'asset-requests.json');
  if (figmaFileKey && fs.existsSync(requestsPath)) {
    const downloadResult = await runProcess(process.execPath, [
      downloaderPath,
      '--requests', requestsPath,
      '--output', path.join(outputDirectory, 'assets'),
      '--file-key', figmaFileKey,
      '--scale', assetScale
    ], 180000);
    if (downloadResult.code !== 0) {
      return {
        sample: sampleName,
        stage: 'download',
        status: 'FAIL',
        detail: (downloadResult.stderr || downloadResult.stdout).split('\n').slice(-3).join(' ').slice(0, 200),
        elapsedMs: Date.now() - startedAt
      };
    }
  }

  const referencePath = referenceDirectory ? path.join(referenceDirectory, sampleName + '.png') : null;

  return {
    sample: sampleName,
    stage: 'render',
    status: 'RENDERED',
    outputDirectory,
    referencePath: referencePath && fs.existsSync(referencePath) ? referencePath : null,
    startedAt
  };
}

async function diagnoseOne(item) {
  const diagnoseArgs = [diagnosePath, '--output-dir', item.outputDirectory, '--cdp', cdpEndpoint];
  if (item.referencePath) {
    diagnoseArgs.push('--reference', item.referencePath);
  }

  const diagnoseResult = await runProcess(process.execPath, diagnoseArgs, 180000);
  const blockingMatch = diagnoseResult.stdout.match(/必修:\s*(\d+)/);
  const blockingCount = blockingMatch ? Number(blockingMatch[1]) : -1;

  return {
    sample: item.sample,
    stage: 'diagnose',
    status: diagnoseResult.code === 0 ? 'PASS' : (diagnoseResult.code === 2 ? 'SKIP' : 'FAIL'),
    blocking: blockingCount,
    detail: blockingCount > 0 ? blockingCount + ' 项必修' : '无必修项',
    elapsedMs: Date.now() - item.startedAt
  };
}

const totalStartedAt = Date.now();

const rendered = [];
{
  let cursor = 0;
  const workers = [];
  for (let index = 0; index < concurrency; index += 1) {
    workers.push((async () => {
      while (true) {
        const current = cursor;
        cursor += 1;
        if (current >= targets.length) return;
        const result = await convertOne(targets[current]);
        rendered.push(result);
        if (result.status !== 'RENDERED') {
          results.push(result);
          completed += 1;
          console.log('  [' + completed + '/' + targets.length + '] ' + result.sample + '  渲染失败  ' + result.detail);
        }
      }
    })());
  }
  await Promise.all(workers);
}

rendered.sort((a, b) => a.sample.localeCompare(b.sample));

for (const item of rendered) {
  const result = await diagnoseOne(item);
  results.push(result);
  completed += 1;
  const label = result.status === 'PASS' ? '通过' : (result.status === 'SKIP' ? '跳过' : '失败');
  console.log('  [' + completed + '/' + targets.length + '] ' + result.sample + '  ' + label + '  ' + result.detail + '  ' + (result.elapsedMs / 1000).toFixed(1) + 's');
}

const totalElapsed = Date.now() - totalStartedAt;

results.sort((a, b) => a.sample.localeCompare(b.sample));

const passed = results.filter((item) => item.status === 'PASS');
const failed = results.filter((item) => item.status === 'FAIL');
const skipped = results.filter((item) => item.status === 'SKIP');

console.log('');
console.log('=== 汇总 ===');
console.log('  总数: ' + results.length);
console.log('  通过: ' + passed.length + '  失败: ' + failed.length + '  跳过: ' + skipped.length);
console.log('  总耗时: ' + (totalElapsed / 1000).toFixed(1) + ' 秒');
if (results.length > 0) {
  console.log('  平均每稿: ' + (totalElapsed / 1000 / results.length).toFixed(1) + ' 秒');
}

if (failed.length > 0) {
  console.log('');
  console.log('=== 失败明细 ===');
  for (const item of failed) {
    console.log('  ' + item.sample + '  [' + item.stage + ']  ' + item.detail);
  }
}

if (reportPath) {
  fs.writeFileSync(reportPath, JSON.stringify({
    generatedAt: new Date().toISOString(),
    concurrency,
    totalElapsedMs: totalElapsed,
    summary: { total: results.length, pass: passed.length, fail: failed.length, skip: skipped.length },
    results
  }, null, 1) + '\n', 'utf8');
  console.log('');
  console.log('报告已写入: ' + reportPath);
}

process.exit(failed.length > 0 ? 1 : 0);
