import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);

function argOf(name, fallback) {
  const index = args.indexOf(name);
  if (index === -1) return fallback;
  return args[index + 1];
}

const sampleDirectory = argOf('--samples', 'D:\\works\\ymy\\.probe\\regression-samples');

if (!fs.existsSync(sampleDirectory)) {
  console.error('样本目录不存在: ' + sampleDirectory);
  process.exit(1);
}

function collectEntries(root) {
  const entries = [];
  (function walk(node, ancestors) {
    if (!node) return;
    entries.push({ node, ancestors });
    if (Array.isArray(node.children)) {
      node.children.forEach((child) => walk(child, ancestors.concat([node])));
    }
  })(root, []);
  return entries;
}

function hasHiddenAncestor(ancestors) {
  return ancestors.some((ancestor) => ancestor.visible === false);
}

function analyzeFrame(root) {
  const entries = collectEntries(root);
  const features = {
    masks: 0,
    verticalGradients: 0,
    nonVerticalGradients: 0,
    multiStopGradients: 0,
    gradientClampNeeded: 0,
    oversizedImages: 0,
    truncatedText: 0,
    autoLayoutFrames: 0,
    nonUniformRadius: 0,
    rotationNodes: 0,
    effects: 0,
    strokes: 0,
    hiddenNodes: 0,
    clippedFrames: 0,
    imageFills: 0
  };

  let visibleCount = 0;
  let maxDepth = 0;

  for (const entry of entries) {
    const node = entry.node;
    maxDepth = Math.max(maxDepth, entry.ancestors.length);

    if (node.visible === false || hasHiddenAncestor(entry.ancestors)) {
      features.hiddenNodes += 1;
      continue;
    }
    visibleCount += 1;

    if (node.isMask === true) features.masks += 1;
    if (node.rotation) features.rotationNodes += 1;
    if (Array.isArray(node.rectangleCornerRadii) && new Set(node.rectangleCornerRadii).size > 1) {
      features.nonUniformRadius += 1;
    }
    if (Array.isArray(node.effects) && node.effects.length > 0) features.effects += 1;
    if (Array.isArray(node.strokes) && node.strokes.length > 0) features.strokes += 1;

    if (node.type === 'FRAME') {
      if (node.layoutMode && node.layoutMode !== 'NONE') features.autoLayoutFrames += 1;
      if (node.clipsContent === true) features.clippedFrames += 1;
    }

    if (node.type === 'TEXT') {
      const style = node.style || {};
      if (style.textTruncation === 'ENDING' || (style.maxLines && style.maxLines > 0)) {
        features.truncatedText += 1;
      }
    }

    for (const fill of node.fills || []) {
      if (!fill) continue;

      if (fill.type === 'IMAGE') {
        features.imageFills += 1;
        const box = node.absoluteBoundingBox || {};
        const parent = entry.ancestors[entry.ancestors.length - 1];
        const parentBox = parent && parent.absoluteBoundingBox;
        if (parentBox && parentBox.width > 0 && box.width > parentBox.width * 1.05) {
          features.oversizedImages += 1;
        }
      }

      if (fill.type && String(fill.type).indexOf('GRADIENT') === 0) {
        const stops = fill.gradientStops || [];
        if (stops.length > 2) features.multiStopGradients += 1;

        const handles = fill.gradientHandlePositions || [];
        if (handles.length >= 2) {
          const start = handles[0];
          const end = handles[1];
          if (Math.abs(start.x - end.x) < 0.001) {
            features.verticalGradients += 1;
            if (start.y > 0.001 || end.y < 0.999) features.gradientClampNeeded += 1;
          } else {
            features.nonVerticalGradients += 1;
          }
        }
      }
    }
  }

  const box = root.absoluteBoundingBox || {};
  return {
    name: root.name,
    id: root.id,
    width: Math.round(box.width || 0),
    height: Math.round(box.height || 0),
    totalNodes: entries.length,
    visibleNodes: visibleCount,
    maxDepth,
    features
  };
}

const files = fs.readdirSync(sampleDirectory).filter((name) => name.endsWith('.json') && name !== 'structure-report.json').sort();

if (files.length === 0) {
  console.error('样本目录里没有 json');
  process.exit(1);
}

const results = [];

console.log('=== 多设计稿回归：特征覆盖矩阵 ===');
console.log('样本目录: ' + sampleDirectory);
console.log('样本数: ' + files.length);
console.log('');

for (const name of files) {
  const root = JSON.parse(fs.readFileSync(path.join(sampleDirectory, name), 'utf8'));
  results.push({ file: name, ...analyzeFrame(root) });
}

const featureLabels = [
  ['masks', '蒙版 R-4.11.2'],
  ['verticalGradients', '垂直渐变 R-4.9.1'],
  ['nonVerticalGradients', '非垂直渐变 R-4.10'],
  ['multiStopGradients', '多段渐变 R-4.2'],
  ['gradientClampNeeded', '渐变需钳制 R-4.9.1'],
  ['oversizedImages', '图片需裁切 R-4.11.1'],
  ['truncatedText', '文字截断 R-4.1'],
  ['autoLayoutFrames', '自动布局 R-5.4'],
  ['nonUniformRadius', '四角不同圆角 R-6.1'],
  ['rotationNodes', '旋转节点 R-4.1'],
  ['effects', '效果/阴影 R-6.1'],
  ['strokes', '描边 R-6.1'],
  ['hiddenNodes', '隐藏节点 R-4.3'],
  ['clippedFrames', '裁切容器 R-4.11.1'],
  ['imageFills', '图片填充 R-4.11']
];

console.log('=== 各样本规模 ===');
for (const r of results) {
  console.log('  [' + r.file.replace('.json', '') + '] ' + JSON.stringify(r.name) + ' ' + r.width + 'x' + r.height + '  节点 ' + r.totalNodes + '（可见 ' + r.visibleNodes + '，深度 ' + r.maxDepth + '）');
}
console.log('');

console.log('=== 特征覆盖矩阵（数字 = 出现次数）===');
const header = '特征'.padEnd(26) + results.map((r) => r.file.replace('.json', '').slice(0, 12).padStart(14)).join('');
console.log(header);
console.log('-'.repeat(header.length));

const untriggered = [];
for (const [key, label] of featureLabels) {
  const row = label.padEnd(26) + results.map((r) => String(r.features[key]).padStart(14)).join('');
  console.log(row);
  const totalAcrossSamples = results.reduce((sum, r) => sum + r.features[key], 0);
  if (totalAcrossSamples === 0) untriggered.push(label);
}

console.log('');
console.log('=== 结论 ===');
const triggered = featureLabels.length - untriggered.length;
console.log('特征被触发: ' + triggered + ' / ' + featureLabels.length);

if (untriggered.length > 0) {
  console.log('');
  console.log('以下特征在全部样本中出现 0 次，按 R-4.2.1 标注为「未触发」而非「已验证」：');
  for (const label of untriggered) {
    console.log('  - ' + label);
  }
}

fs.writeFileSync(
  path.join(sampleDirectory, 'regression-matrix.json'),
  JSON.stringify({ samples: results, untriggered }, null, 1),
  'utf8'
);

console.log('');
console.log('矩阵已写入: ' + path.join(sampleDirectory, 'regression-matrix.json'));
