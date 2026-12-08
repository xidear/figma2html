import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const args = process.argv.slice(2);

function argOf(name, fallback) {
  const index = args.indexOf(name);
  if (index === -1) return fallback;
  return args[index + 1];
}

const designPath = argOf('--design', null);
const htmlPath = argOf('--html', null);
const outputPath = argOf('--output', 'verify.md');
const explicitProjectConfigPath = argOf('--project-config', null);
const projectConfigPath = explicitProjectConfigPath || (function findProjectConfig() {
  let currentDirectory = htmlPath ? path.dirname(path.resolve(htmlPath)) : process.cwd();
  for (let depth = 0; depth < 8; depth += 1) {
    const candidate = path.join(currentDirectory, '.figma-project.yaml');
    if (fs.existsSync(candidate)) return candidate;
    const parentDirectory = path.dirname(currentDirectory);
    if (parentDirectory === currentDirectory) break;
    currentDirectory = parentDirectory;
  }
  return null;
})();
const scriptDirectory = argOf('--scripts', path.join(path.dirname(process.argv[1]), '.'));
const cdpEndpoint = argOf('--cdp', process.env.FIGMA_CDP_ENDPOINT || null);
const taskName = argOf('--task', '');

if (!designPath || !htmlPath) {
  console.error('Usage: generate-verify-md.mjs --design <node.json> --html <index.html> [--output verify.md] [--project-config .figma-project.yaml] [--profiles <画像目录>] [--cdp <endpoint>] [--task <名称>]');
  process.exit(1);
}

if (!fs.existsSync(designPath)) {
  console.error('设计稿不存在: ' + designPath);
  process.exit(1);
}

const design = JSON.parse(fs.readFileSync(designPath, 'utf8'));
const rootBox = design.absoluteBoundingBox || {};

function parseProjectConfig(configPath) {
  if (!configPath || !fs.existsSync(configPath)) return null;
  const lines = fs.readFileSync(configPath, 'utf8').split('\n');
  const result = [];
  let currentSection = '';
  let currentTarget = null;

  for (const rawLine of lines) {
    const line = rawLine.replace(/\r$/, '');
    if (/^\s*#/.test(line) || line.trim() === '') continue;

    const sectionMatch = line.match(/^([a-zA-Z_]+):\s*$/);
    if (sectionMatch) {
      currentSection = sectionMatch[1];
      continue;
    }

    const targetMatch = line.match(/^\s{2}-\s+name:\s*(.+)$/);
    if (targetMatch) {
      currentTarget = { name: targetMatch[1].trim(), fields: {} };
      result.push(currentTarget);
      continue;
    }

    const fieldMatch = line.match(/^\s{4}([a-zA-Z_]+):\s*(.+)$/);
    if (fieldMatch && currentTarget) {
      currentTarget.fields[fieldMatch[1]] = fieldMatch[2].trim();
      continue;
    }

    const topMatch = line.match(/^\s{2}([a-zA-Z_]+):\s*(.+)$/);
    if (topMatch) {
      result.push({ name: topMatch[1], value: topMatch[2].trim() });
    }
  }

  return result;
}

const gates = [
  { name: '元素覆盖', script: 'verify-node-coverage.mjs', clause: 'R-8.12' },
  { name: '布局结构', script: 'verify-layout-structure.mjs', clause: 'R-8.13' },
  { name: '渐变蒙版', script: 'verify-gradient-and-mask.mjs', clause: 'R-8.11' },
  { name: '视觉渲染', script: 'verify-visual-render.mjs', clause: 'R-8.14', needsCdp: true },
  { name: '颜色字体', script: 'verify-color-and-typography.mjs', clause: 'R-8.16', needsCdp: true },
  { name: '动效声明', script: 'verify-motion.mjs', clause: 'R-6.9', needsDecisions: true },
  { name: '渐变像素', script: 'verify-gradient-pixels.mjs', clause: 'R-8.18', needsCdp: true },
  { name: '动效播放', script: 'verify-motion-playback.mjs', clause: 'R-8.19', needsCdp: true },
  { name: '框架分层', script: 'verify-framework-layers.mjs', clause: 'R-7.19', needsOutputDir: true },
  { name: '数据资源', script: 'verify-data-and-resources.mjs', clause: 'R-7.20', needsOutputDir: true },
  { name: '素材引用', script: 'verify-asset-references.mjs', clause: 'R-8.14.7', needsOutputDir: true }
];

function runGate(gate) {
  const gatePath = path.join(scriptDirectory, gate.script);
  if (!fs.existsSync(gatePath)) {
    return { status: 'MISSING', line: '脚本不存在: ' + gate.script, raw: '' };
  }

  const gateArgs = gate.needsOutputDir
    ? [gatePath, '--output-dir', path.dirname(path.resolve(htmlPath))]
    : [gatePath, '--design', designPath, '--html', htmlPath];
  if (gate.needsCdp) {
    if (!cdpEndpoint) {
      return { status: 'SKIPPED', line: '未提供 CDP 端点，跳过', raw: '' };
    }
    gateArgs.push('--cdp', cdpEndpoint);
  }
  if (gate.needsDecisions) {
    const explicitDecisionsPath = argOf('--decisions', null);
    const siblingDecisionsPath = path.join(path.dirname(path.resolve(htmlPath)), 'decisions.md');
    const decisionsPath = explicitDecisionsPath || (fs.existsSync(siblingDecisionsPath) ? siblingDecisionsPath : null);
    if (decisionsPath) gateArgs.push('--decisions', decisionsPath);
  }

  let output = '';
  try {
    output = execFileSync(process.execPath, gateArgs, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    output = (error.stdout || '') + (error.stderr || '');
  }

  const match = output.match(/(PASS|FAIL|SKIP)\s+(\d+)\s*\/\s*(\d+)/);
  if (!match) {
    return { status: 'ERROR', line: '无法解析输出', raw: output };
  }
  return { status: match[1], failCount: Number(match[2]), total: Number(match[3]), line: match[0], raw: output };
}

const gateResults = gates.map((gate) => ({ gate, result: runGate(gate) }));

function collectVerificationRecords() {
  const colorGate = gates.find((gate) => gate.script === 'verify-color-and-typography.mjs');
  if (!colorGate) return [];
  const recordsPath = path.join(path.dirname(path.resolve(outputPath)), '__color-records.json');
  const recordArgs = [path.join(scriptDirectory, colorGate.script), '--design', path.resolve(designPath), '--html', path.resolve(htmlPath), '--json', '--json-output', recordsPath];
  if (cdpEndpoint) recordArgs.push('--cdp', cdpEndpoint);
  try {
    execFileSync(process.execPath, recordArgs, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    if (!fs.existsSync(recordsPath)) return [];
  }
  if (!fs.existsSync(recordsPath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(recordsPath, 'utf8'));
    fs.unlinkSync(recordsPath);
    return Array.isArray(parsed.records) ? parsed.records : [];
  } catch (error) {
    return [];
  }
}

const verificationRecords = collectVerificationRecords();

const projectConfig = parseProjectConfig(projectConfigPath);

const lines = [];

lines.push('# verify.md' + (taskName ? ' · ' + taskName : ''));
lines.push('');
lines.push('> 本文件由 `generate-verify-md.mjs` 生成骨架。第 1～6 节由脚本写入，不许人工修改。');
lines.push('> 第 7 节交付清单需要人工填写。缺任一节即任务未完成（R-12.8）。');
lines.push('');

lines.push('## 1. 项目配置');
lines.push('');
if (projectConfig && projectConfig.length > 0) {
  lines.push('| 配置项 | 值 |');
  lines.push('|---|---|');
  for (const entry of projectConfig) {
    if (entry.fields) {
      for (const [key, value] of Object.entries(entry.fields)) {
        lines.push('| ' + entry.name + '.' + key + ' | `' + value + '` |');
      }
    } else {
      lines.push('| ' + entry.name + ' | `' + entry.value + '` |');
    }
  }
} else {
  lines.push('未提供 `.figma-project.yaml`（R-2.4 要求必须提供）。');
}
lines.push('');

lines.push('## 2. 画板判定');
lines.push('');
lines.push('| 项 | 值 |');
lines.push('|---|---|');
lines.push('| 画板 node id | `' + design.id + '` |');
lines.push('| 画板名 | ' + JSON.stringify(design.name || '') + ' |');
lines.push('| 画板尺寸 | ' + Math.round(rootBox.width || 0) + ' x ' + Math.round(rootBox.height || 0) + ' |');

const profileDirectory = argOf('--profiles', null);
const designName = String(design.name || '');
const designWidth = Math.round(rootBox.width || 0);
const designHeight = Math.round(rootBox.height || 0);

if (profileDirectory && fs.existsSync(profileDirectory)) {
  const siblingCandidates = [];
  for (const profileFile of fs.readdirSync(profileDirectory).filter((name) => name.endsWith('.json'))) {
    let profileEntry = null;
    try {
      profileEntry = JSON.parse(fs.readFileSync(path.join(profileDirectory, profileFile), 'utf8'));
    } catch (error) {
      continue;
    }
    if (!profileEntry || profileEntry.id === design.id) continue;
    if (String(profileEntry.name || '') !== designName) continue;
    siblingCandidates.push(profileEntry);
  }

  siblingCandidates.sort((left, right) => {
    const leftExact = left.width === designWidth && left.height === designHeight ? 0 : 1;
    const rightExact = right.width === designWidth && right.height === designHeight ? 0 : 1;
    if (leftExact !== rightExact) return leftExact - rightExact;
    return (right.profile?.total || 0) - (left.profile?.total || 0);
  });

  const exactSized = siblingCandidates.filter((entry) => entry.width === designWidth && entry.height === designHeight);
  let selfNodeCount = 0;
  (function countNodes(node) {
    if (!node) return;
    selfNodeCount += 1;
    if (Array.isArray(node.children)) node.children.forEach(countNodes);
  })(design);
  const reasoningParts = [];
  reasoningParts.push('画板名「' + designName + '」与 ' + (siblingCandidates.length + 1) + ' 个同名画板同组');
  reasoningParts.push('尺寸 ' + designWidth + 'x' + designHeight + ' 与 ' + exactSized.length + ' 个同名画板一致');
  reasoningParts.push('节点数 ' + selfNodeCount + ' 在本组内排第 ' + (siblingCandidates.filter((entry) => (entry.profile?.total || 0) > selfNodeCount).length + 1));

  lines.push('| 选用依据（R-3.3 反查） | ' + reasoningParts.join('；') + ' |');
  if (siblingCandidates.length === 0) {
    lines.push('| 同版候选画板 | 无同名候选 |');
  } else {
    const shown = siblingCandidates.slice(0, 10);
    const candidateText = shown
      .map((entry) => '`' + entry.id + '` ' + entry.width + 'x' + entry.height + ' 节点=' + (entry.profile?.total || 0))
      .join('；');
    const suffix = siblingCandidates.length > shown.length ? '（另有 ' + (siblingCandidates.length - shown.length) + ' 个未列出）' : '';
    lines.push('| 同版候选画板 | ' + candidateText + suffix + ' |');
  }
} else {
  lines.push('| 选用依据（R-3.3 反查） | 待填（未提供 `--profiles` 画像目录） |');
  lines.push('| 同版候选画板 | 待填（未提供 `--profiles` 画像目录） |');
}
lines.push('');

lines.push('## 3. 门禁结果');
lines.push('');
lines.push('| 门禁 | 条款 | 结果 | 失败数 | 检查数 |');
lines.push('|---|---|---|---|---|');
for (const item of gateResults) {
  const result = item.result;
  const failCount = result.failCount === undefined ? '-' : String(result.failCount);
  const total = result.total === undefined ? '-' : String(result.total);
  lines.push('| ' + item.gate.name + ' | ' + item.gate.clause + ' | ' + result.status + ' | ' + failCount + ' | ' + total + ' |');
}
lines.push('');

const failedGates = gateResults.filter((item) => item.result.status === 'FAIL');
if (failedGates.length > 0) {
  lines.push('### 3.1 失败明细');
  lines.push('');
  for (const item of failedGates) {
    lines.push('**' + item.gate.name + '**（' + item.result.line + '）');
    lines.push('');
    lines.push('```text');
    lines.push(item.result.raw.trim());
    lines.push('```');
    lines.push('');
  }
}

lines.push('## 4. 断言覆盖度');
lines.push('');
lines.push('| 条款编号 | 断言状态 | 检查数 | 说明 |');
lines.push('|---|---|---|---|');
for (const item of gateResults) {
  const status = item.result.status;
  const assertStatus =
    status === 'PASS' || status === 'FAIL' ? '有断言' :
    status === 'SKIP' ? '未触发（R-8.17）' :
    status === 'SKIPPED' ? '未执行（缺环境）' : '异常';
  const checkedCount = item.result.total === undefined ? '-' : String(item.result.total);
  lines.push('| ' + item.gate.clause + ' | ' + assertStatus + ' | ' + checkedCount + ' | ' + item.gate.name + ' 门禁 |');
}
lines.push('');
const passCount = gateResults.filter((item) => item.result.status === 'PASS').length;
const failCount = gateResults.filter((item) => item.result.status === 'FAIL').length;
const skipCount = gateResults.filter((item) => item.result.status === 'SKIP' || item.result.status === 'SKIPPED').length;
const errorCount = gateResults.filter((item) => item.result.status === 'ERROR' || item.result.status === 'MISSING').length;
const clauseList = gates.map((gate) => gate.clause).join('、');
lines.push('分母定义：本次涉及 ' + gates.length + ' 个门禁条款（' + clauseList + '）。');
lines.push('');
lines.push('汇总：通过 ' + passCount + ' / 失败 ' + failCount + ' / 跳过 ' + skipCount + ' / 异常 ' + errorCount + '。');
lines.push('**跳过不计入通过率**（R-8.17.2）。');
lines.push('');

lines.push('## 5. 已验证清单');
lines.push('');
lines.push('| 验证对象 | 设计值 | 实现值 | 差值 | 容差 | 结论 |');
lines.push('|---|---|---|---|---|---|');
if (verificationRecords.length === 0) {
  lines.push('| 待填（颜色字体门禁未产出四元组，见第 6 节） | 待填 | 待填 | 待填 | 待填 | 待填 |');
} else {
  const shownRecords = verificationRecords.slice(0, 60);
  for (const record of shownRecords) {
    const verdict = record.delta <= record.tolerance ? '通过' : '超差';
    lines.push(
      '| `' + record.target + '` | ' + record.designValue + ' | ' + record.actualValue + ' | ' + record.delta + ' | ' + record.tolerance + ' | ' + verdict + ' |'
    );
  }
  if (verificationRecords.length > shownRecords.length) {
    lines.push('| 另有 ' + (verificationRecords.length - shownRecords.length) + ' 项 | 见门禁输出 | 见门禁输出 | 见门禁输出 | 见门禁输出 | 见门禁输出 |');
  }
}
lines.push('');
lines.push('> 没有四元组（设计值/实现值/差值/容差）的项不许进本节，只能进第 6 节（R-12.8.5）。');
lines.push('');

lines.push('## 6. 未验证清单');
lines.push('');
lines.push('| 验证对象 | 缺什么条件 | 补齐方式 |');
lines.push('|---|---|---|');

const remediationByScript = {
  'verify-node-coverage.mjs': '补齐设计稿里缺失的节点，重跑元素覆盖门禁',
  'verify-layout-structure.mjs': '修正 flex 容器与内边距，重跑布局结构门禁',
  'verify-gradient-and-mask.mjs': '补设计稿的渐变节点或蒙版节点，重跑渐变蒙版门禁',
  'verify-visual-render.mjs': '确认素材下载完整、根节点尺寸与设计一致，重跑视觉渲染门禁',
  'verify-color-and-typography.mjs': '补设计稿的纯色节点或文字节点，重跑颜色字体门禁',
  'verify-motion.mjs': '补 decisions.md 动效两栏表，重跑动效声明门禁',
  'verify-gradient-pixels.mjs': '补一个背景非图片的渐变容器，或用合成测试稿，重跑渐变像素门禁',
  'verify-motion-playback.mjs': '产物里加入至少一个动画，重跑动效播放门禁'
};

function extractSkipReason(rawOutput) {
  if (!rawOutput) return '';
  const reasonLines = [];
  let capturing = false;
  for (const rawLine of rawOutput.split(/\r?\n/)) {
    const trimmedLine = rawLine.trim();
    if (trimmedLine.startsWith('=== 空转检测')) {
      capturing = true;
      continue;
    }
    if (capturing) {
      if (trimmedLine.startsWith('===') || /^SKIP\s/.test(trimmedLine)) break;
      if (trimmedLine.length > 0) reasonLines.push(trimmedLine);
    }
  }
  if (reasonLines.length === 0) {
    const notApplicable = rawOutput.split(/\r?\n/).find((rawLine) => rawLine.includes('没有需要') || rawLine.includes('没有任何'));
    if (notApplicable) return notApplicable.trim();
  }
  return reasonLines.join(' ');
}

const unverifiedEntries = gateResults
  .filter((item) => item.result.status === 'SKIP' || item.result.status === 'SKIPPED')
  .map((item) => ({
    gate: item.gate,
    reason: extractSkipReason(item.result.raw) || item.result.line || '门禁未执行任何比对',
    remedy: remediationByScript[item.gate.script] || '补齐前置条件后重跑该门禁'
  }));

if (unverifiedEntries.length === 0) {
  lines.push('| 无 | 全部门禁均已执行比对 | —— |');
} else {
  for (const entry of unverifiedEntries) {
    lines.push('| ' + entry.gate.name + '（' + entry.gate.clause + '） | ' + entry.reason + ' | ' + entry.remedy + ' |');
  }
}
lines.push('');
lines.push('> 禁止只写「未验证」三个字（R-12.8.6）。');
lines.push('');

lines.push('## 7. 交付清单');
lines.push('');
lines.push('| 项 | 实际值 |');
lines.push('|---|---|');
lines.push('| 页面地址 | 待填（协议 + 主机 + 端口 + 路径 + 参数） |');
lines.push('| 实测截图与量法 | 待填 |');
lines.push('| 设计稿画板截图与 node id | `' + design.id + '` |');
lines.push('| 后端改动清单 | 待填 |');
lines.push('| DDL 脚本路径 | 待填 |');
lines.push('| 管理端改动清单 | 待填 |');
lines.push('| 待上传图片清单 | 待填 |');
lines.push('');

fs.mkdirSync(path.dirname(path.resolve(outputPath)), { recursive: true });
fs.writeFileSync(outputPath, lines.join('\n'), 'utf8');

const totalGates = gateResults.length;
const passedGates = gateResults.filter((item) => item.result.status === 'PASS').length;
const skippedGates = gateResults.filter((item) => item.result.status === 'SKIP').length;
const countedGates = totalGates - skippedGates;

console.log('=== verify.md 生成（R-12.8）===');
console.log('输出: ' + path.resolve(outputPath));
console.log('画板: ' + design.id + ' ' + Math.round(rootBox.width || 0) + 'x' + Math.round(rootBox.height || 0));
console.log('');
for (const item of gateResults) {
  console.log('  ' + item.gate.name.padEnd(10) + ' ' + item.result.status + (item.result.line ? '  ' + item.result.line : ''));
}
console.log('');
console.log('门禁通过: ' + passedGates + ' / ' + countedGates + (skippedGates > 0 ? '（另有 ' + skippedGates + ' 个跳过，不计入分母，见 R-8.17.2）' : ''));

const failed = gateResults.filter((item) => item.result.status === 'FAIL' || item.result.status === 'ERROR' || item.result.status === 'MISSING');
const skipped = gateResults.filter((item) => item.result.status === 'SKIP' || item.result.status === 'SKIPPED');
const passed = gateResults.filter((item) => item.result.status === 'PASS');

console.log('通过 ' + passed.length + ' / 失败 ' + failed.length + ' / 跳过 ' + skipped.length + ' / 总计 ' + totalGates);

if (failed.length === 0 && skipped.length === 0) {
  console.log('PASS 0 / ' + totalGates);
  process.exit(0);
}

if (failed.length === 0) {
  console.log('PASS 0 / ' + totalGates + '（' + skipped.length + ' 项跳过，不计入通过率，见 R-8.17.2）');
  process.exit(0);
}

console.log('FAIL ' + failed.length + ' / ' + totalGates + '（门禁未全通过，verify.md 已生成但第 3 节会显示失败项）');
process.exit(1);
