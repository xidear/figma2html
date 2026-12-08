import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);

function argOf(name, fallback) {
  const index = args.indexOf(name);
  if (index === -1) return fallback;
  return args[index + 1];
}

const htmlPath = argOf('--html', null);
const decisionsPath = argOf('--decisions', null);
const designPath = argOf('--design', null);

if (!htmlPath) {
  console.error('Usage: verify-motion.mjs --html <index.html> [--decisions <decisions.md>] [--design <node.json>]');
  process.exit(1);
}

if (!fs.existsSync(htmlPath)) {
  console.error('产物不存在: ' + htmlPath);
  process.exit(1);
}

const html = fs.readFileSync(htmlPath, 'utf8');

function extractStyleBlocks(source) {
  const blocks = [];
  const pattern = /<style[^>]*>([\s\S]*?)<\/style>/g;
  let match;
  while ((match = pattern.exec(source)) !== null) {
    blocks.push(match[1]);
  }
  return blocks;
}

function stripComments(cssText) {
  return cssText.replace(/\/\*[\s\S]*?\*\//g, '');
}

const layoutProperties = ['width', 'height', 'top', 'left', 'right', 'bottom', 'margin', 'margin-top', 'margin-left', 'margin-right', 'margin-bottom', 'padding', 'padding-top', 'padding-left', 'padding-right', 'padding-bottom'];
const paintProperties = ['background', 'background-color', 'color', 'border-color', 'box-shadow', 'fill', 'stroke'];
const safeProperties = ['transform', 'opacity'];

function parseTransitionProperties(value) {
  const properties = [];
  for (const part of String(value).split(',')) {
    const tokens = part.trim().split(/\s+/);
    if (tokens.length === 0 || !tokens[0]) continue;
    properties.push(tokens[0]);
  }
  return properties;
}

const durationRangeByProperty = {
  transform: { min: 60, max: 300 },
  opacity: { min: 100, max: 300 }
};

function parseDurationMs(token) {
  const text = String(token || '').trim();
  if (!text) return null;
  if (/ms$/i.test(text)) {
    const value = parseFloat(text);
    return Number.isFinite(value) ? value : null;
  }
  if (/s$/i.test(text)) {
    const value = parseFloat(text);
    return Number.isFinite(value) ? value * 1000 : null;
  }
  return null;
}

function parseEasing(token) {
  const text = String(token || '').trim();
  if (!text) return null;
  if (/^(linear|ease|ease-in|ease-out|ease-in-out|step-start|step-end)$/i.test(text)) return text.toLowerCase();
  if (/^cubic-bezier\(/i.test(text)) return 'cubic-bezier';
  if (/^steps\(/i.test(text)) return 'steps';
  return null;
}

function analyzeTiming(declarationValue, kindLabel) {
  const problems = [];
  for (const part of String(declarationValue).split(',')) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) continue;

    let propertyName = null;
    const durations = [];
    let easing = null;

    for (const token of tokens) {
      const duration = parseDurationMs(token);
      if (duration !== null) {
        durations.push(duration);
        continue;
      }
      const easingName = parseEasing(token);
      if (easingName) {
        easing = easingName;
        continue;
      }
      if (!propertyName && /^[a-zA-Z-]+$/.test(token)) {
        propertyName = token.toLowerCase();
        continue;
      }
      if (/^\d/.test(token) && !/ms$|s$/i.test(token)) {
        problems.push({ kind: 'duration-without-unit', detail: kindLabel + ' 的时长 ' + token + ' 缺少单位（应写 ms 或 s）' });
      }
    }

    if (propertyName && durations.length > 0) {
      const range = durationRangeByProperty[propertyName];
      if (range) {
        const duration = durations[0];
        if (duration < range.min || duration > range.max) {
          problems.push({
            kind: 'duration-out-of-range',
            detail: kindLabel + ' 动 ' + propertyName + ' 的时长 ' + duration + 'ms 超出建议区间 ' + range.min + '~' + range.max + 'ms（R-6.6）'
          });
        }
      }
    }
  }
  return problems;
}

function findDeclarations(cssText, propertyName) {
  const results = [];
  const pattern = new RegExp('(^|[;{\\s])' + propertyName + '\\s*:\\s*([^;}]+)', 'gi');
  let match;
  while ((match = pattern.exec(cssText)) !== null) {
    results.push(match[2].trim());
  }
  return results;
}

function findKeyframes(cssText) {
  const results = [];
  const pattern = /@keyframes\s+([a-zA-Z0-9_-]+)\s*\{/g;
  let match;
  while ((match = pattern.exec(cssText)) !== null) {
    let depth = 0;
    let index = match.index + match[0].length - 1;
    const start = index;
    for (; index < cssText.length; index += 1) {
      if (cssText[index] === '{') depth += 1;
      if (cssText[index] === '}') {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    results.push({ name: match[1], body: cssText.slice(start + 1, index) });
  }
  return results;
}

const styleBlocks = extractStyleBlocks(html);
const allCss = stripComments(styleBlocks.join('\n'));

const findings = [];
let checkedTransitions = 0;
let checkedKeyframes = 0;
let checkedAnimations = 0;

const transitionValues = findDeclarations(allCss, 'transition');
let timingChecked = 0;
for (const value of transitionValues) {
  const timingProblems = analyzeTiming(value, 'transition');
  for (const problem of timingProblems) {
    timingChecked += 1;
    findings.push({ kind: problem.kind, detail: problem.detail + '。原值: ' + value });
  }

  const properties = parseTransitionProperties(value);
  for (const property of properties) {
    checkedTransitions += 1;
    const normalized = property.toLowerCase();
    if (safeProperties.indexOf(normalized) >= 0) continue;
    if (normalized === 'all') {
      findings.push({
        kind: 'transition-all',
        detail: 'transition 使用 all，会连带触发重排属性；应显式列出 transform/opacity。原值: ' + value
      });
      continue;
    }
    if (layoutProperties.indexOf(normalized) >= 0) {
      findings.push({
        kind: 'transition-layout-property',
        detail: 'transition 动 ' + property + '（触发重排，违反 R-6.7）。原值: ' + value
      });
      continue;
    }
    if (paintProperties.indexOf(normalized) >= 0) {
      findings.push({
        kind: 'transition-paint-property',
        detail: 'transition 动 ' + property + '（非 transform/opacity，可能掉帧）。原值: ' + value
      });
    }
  }
}

const keyframesList = findKeyframes(allCss);
for (const keyframe of keyframesList) {
  checkedKeyframes += 1;
  for (const property of layoutProperties) {
    const pattern = new RegExp('(^|[;{\\s])' + property + '\\s*:', 'i');
    if (pattern.test(keyframe.body)) {
      findings.push({
        kind: 'keyframes-layout-property',
        detail: '@keyframes ' + keyframe.name + ' 里动 ' + property + '（触发重排，违反 R-6.7）'
      });
    }
  }
}

const animationValues = findDeclarations(allCss, 'animation');
const animationNames = [];
for (const value of animationValues) {
  checkedAnimations += 1;
  const tokens = value.split(/\s+/);
  if (tokens.length > 0) animationNames.push(tokens[0]);

  const durations = tokens.map(parseDurationMs).filter((item) => item !== null);
  if (durations.length === 0) {
    findings.push({
      kind: 'animation-missing-duration',
      detail: 'animation 未声明时长，会用默认值（通常是 0s，等于无动画）。原值: ' + value
    });
  } else if (durations[0] > 400) {
    findings.push({
      kind: 'animation-duration-too-long',
      detail: 'animation 时长 ' + durations[0] + 'ms 超过 400ms，交互反馈会显得迟钝（R-6.6）。原值: ' + value
    });
  }
}

const definedKeyframeNames = new Set(keyframesList.map((item) => item.name));
for (const name of animationNames) {
  if (name === 'none') continue;
  if (!definedKeyframeNames.has(name)) {
    findings.push({
      kind: 'animation-undefined-keyframes',
      detail: 'animation 引用了未定义的 @keyframes: ' + name
    });
  }
}

const scriptBlocks = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
const inlineStyleWrites = [];
for (const scriptText of scriptBlocks) {
  const setIntervalPattern = /setInterval\s*\(/g;
  const requestAnimationFramePattern = /requestAnimationFrame\s*\(/g;
  const styleWritePattern = /\.style\.[a-zA-Z]+\s*=/g;

  const hasSetInterval = setIntervalPattern.test(scriptText);
  const hasRaf = requestAnimationFramePattern.test(scriptText);
  const styleWrites = scriptText.match(styleWritePattern);

  if (hasSetInterval && styleWrites && styleWrites.length > 0) {
    inlineStyleWrites.push('setInterval 配合直接改 style（违反 R-6.7：不许用 JS 定时器逐帧改样式）');
  }
  if (hasRaf && styleWrites && styleWrites.length > 3) {
    inlineStyleWrites.push('requestAnimationFrame 里大量直接改 style，需人工确认是否只动 transform/opacity');
  }
}

for (const issue of inlineStyleWrites) {
  findings.push({ kind: 'js-frame-animation', detail: issue });
}

let motionTableStatus = 'NOT_PROVIDED';
let implementedCount = 0;
let rejectedCount = 0;

if (decisionsPath && fs.existsSync(decisionsPath)) {
  const decisionsText = fs.readFileSync(decisionsPath, 'utf8');
  const hasImplementedSection = /已实现的动效|已实现动效/.test(decisionsText);
  const hasRejectedSection = /判定不加的动效|不加的动效/.test(decisionsText);

  if (!hasImplementedSection || !hasRejectedSection) {
    motionTableStatus = 'INCOMPLETE';
    findings.push({
      kind: 'motion-table-missing-section',
      detail: 'decisions.md 缺少「已实现的动效」或「判定不加的动效」其中一栏（R-6.9）'
    });
  } else {
    motionTableStatus = 'PROVIDED';
    const lines = decisionsText.split('\n');
    let currentSection = '';
    for (const line of lines) {
      if (/已实现的动效|已实现动效/.test(line)) { currentSection = 'implemented'; continue; }
      if (/判定不加的动效|不加的动效/.test(line)) { currentSection = 'rejected'; continue; }
      if (!line.trim().startsWith('|')) continue;
      if (/^\|[\s\-:|]+\|$/.test(line.trim())) continue;
      if (/^\|\s*(动效|场景|效果)\s*\|/.test(line.trim())) continue;
      if (currentSection === 'implemented') implementedCount += 1;
      if (currentSection === 'rejected') rejectedCount += 1;
    }
    if (implementedCount === 0 && rejectedCount === 0) {
      findings.push({
        kind: 'motion-table-empty',
        detail: '两栏表都没有内容行（R-6.9：没有这张表 = 没考虑过动效）'
      });
    }
  }
} else {
  findings.push({
    kind: 'motion-table-not-provided',
    detail: '未提供 decisions.md，无法核对动效两栏表（R-6.9）'
  });
}

let designMotionHints = [];
if (designPath && fs.existsSync(designPath)) {
  const design = JSON.parse(fs.readFileSync(designPath, 'utf8'));
  (function walk(node) {
    if (!node) return;
    if (node.type === 'TEXT' && node.style && node.style.textTruncation === 'ENDING') {
      designMotionHints.push(node.id);
    }
    if (Array.isArray(node.children)) node.children.forEach(walk);
  })(design);
}

console.log('=== 动效门禁（R-6.4 / R-6.6 / R-6.7 / R-6.8 / R-6.9）===');
console.log('样式块: ' + styleBlocks.length + '  CSS 字节: ' + allCss.length);
console.log('transition 声明: ' + transitionValues.length + '（属性项 ' + checkedTransitions + '）');
console.log('@keyframes: ' + keyframesList.length);
console.log('animation 声明: ' + checkedAnimations);
console.log('时长区间违规: ' + timingChecked);
console.log('两栏表状态: ' + motionTableStatus + '（已实现 ' + implementedCount + ' 条 / 不加 ' + rejectedCount + ' 条）');
console.log('');

const checkedTotal = checkedTransitions + checkedKeyframes + checkedAnimations + timingChecked;

if (checkedTotal === 0) {
  console.log('=== 空转检测（R-8.17）===');
  console.log('产物里没有任何 transition / @keyframes / animation，门禁未执行任何比对，不许报 PASS。');
  if (motionTableStatus !== 'PROVIDED') {
    console.log('且 decisions.md 两栏表未提供，R-6.9 也未满足。');
  }
  console.log('');
  console.log('SKIP 0 / 0');
  process.exit(2);
}

if (findings.length === 0) {
  console.log('PASS 0 / ' + checkedTotal);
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

console.log('=== 明细（前 30）===');
for (const finding of findings.slice(0, 30)) {
  console.log('[' + finding.kind + ']');
  console.log('    ' + finding.detail);
}
if (findings.length > 30) {
  console.log('  ... 还有 ' + (findings.length - 30) + ' 条');
}

console.log('');
console.log('FAIL ' + findings.length + ' / ' + checkedTotal);
process.exit(1);
