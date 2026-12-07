import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);

function argOf(name, fallback) {
  const index = args.indexOf(name);
  if (index === -1) return fallback;
  return args[index + 1];
}

const outputDirectory = argOf('--output-dir', null);
const format = argOf('--format', 'text');

if (!outputDirectory) {
  console.error('Usage: generate-dependency-graph.mjs --output-dir <产出目录> [--format text|mermaid|json]');
  process.exit(1);
}

function collectFiles(rootDirectory, extensions) {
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
      if (!extensions.some((extension) => entry.name.endsWith(extension))) continue;
      collected.push(absolute);
    }
  }
  return collected.sort();
}

function relativeOf(absolutePath) {
  return path.relative(outputDirectory, absolutePath).split(path.sep).join('/');
}

function layerOf(fileName) {
  const base = path.basename(fileName).toLowerCase();
  if (base.indexOf('token') >= 0) return 'tokens';
  if (base.indexOf('base') >= 0 || base.indexOf('reset') >= 0) return 'base';
  if (base.indexOf('component') >= 0) return 'components';
  if (base.indexOf('page') >= 0) return 'pages';
  return 'unclassified';
}

const cssFiles = collectFiles(outputDirectory, ['.css']);
const htmlFiles = collectFiles(outputDirectory, ['.html']);
const jsFiles = collectFiles(outputDirectory, ['.js', '.mjs']);

const nodes = new Map();
for (const absolute of [...cssFiles, ...htmlFiles, ...jsFiles]) {
  const relative = relativeOf(absolute);
  nodes.set(relative, {
    relative,
    layer: absolute.endsWith('.css') ? layerOf(relative) : 'page-document',
    bytes: fs.statSync(absolute).size,
    imports: []
  });
}

const cssImportPattern = /@import\s+(?:url\()?['"]([^'"]+)['"]/g;
const htmlLinkPattern = /<link[^>]*href="([^"]+\.css)"/g;
const htmlScriptPattern = /<script[^>]*src="([^"]+\.(?:js|mjs))"/g;

for (const [relative, node] of nodes) {
  const absolute = path.join(outputDirectory, relative);
  const content = fs.readFileSync(absolute, 'utf8');
  const baseDirectory = path.dirname(absolute);

  if (relative.endsWith('.css')) {
    cssImportPattern.lastIndex = 0;
    let match;
    while ((match = cssImportPattern.exec(content)) !== null) {
      const resolved = path.relative(outputDirectory, path.resolve(baseDirectory, match[1])).split(path.sep).join('/');
      if (nodes.has(resolved)) node.imports.push(resolved);
    }
  } else if (relative.endsWith('.html')) {
    for (const pattern of [htmlLinkPattern, htmlScriptPattern]) {
      pattern.lastIndex = 0;
      let match;
      while ((match = pattern.exec(content)) !== null) {
        const resolved = path.relative(outputDirectory, path.resolve(baseDirectory, match[1])).split(path.sep).join('/');
        if (nodes.has(resolved)) node.imports.push(resolved);
      }
    }
  }
}

const referencedBy = new Map();
for (const [relative, node] of nodes) {
  for (const imported of node.imports) {
    if (!referencedBy.has(imported)) referencedBy.set(imported, []);
    referencedBy.get(imported).push(relative);
  }
}

const layerOrder = { tokens: 0, base: 1, components: 2, pages: 3, 'page-document': 4, unclassified: 5 };
const violations = [];
for (const [relative, node] of nodes) {
  for (const imported of node.imports) {
    const target = nodes.get(imported);
    if (!target) continue;
    if (layerOrder[target.layer] > layerOrder[node.layer]) {
      violations.push({ from: relative, fromLayer: node.layer, to: imported, toLayer: target.layer });
    }
  }
}

const leaves = [...nodes.values()].filter((node) => !referencedBy.has(node.relative) || referencedBy.get(node.relative).length === 0);
const roots = [...nodes.values()].filter((node) => node.imports.length === 0 && (!referencedBy.has(node.relative) || referencedBy.get(node.relative).length === 0));

if (format === 'json') {
  const payload = {
    outputDirectory,
    nodeCount: nodes.size,
    nodes: [...nodes.values()].map((node) => ({
      path: node.relative,
      layer: node.layer,
      bytes: node.bytes,
      imports: node.imports,
      referencedBy: referencedBy.get(node.relative) || []
    })),
    violations,
    leaves: leaves.map((node) => node.relative),
    isolated: roots.map((node) => node.relative)
  };
  console.log(JSON.stringify(payload, null, 1));
  process.exit(violations.length > 0 ? 1 : 0);
}

if (format === 'mermaid') {
  const lines = ['graph TD'];
  for (const [relative, node] of nodes) {
    const safeId = 'n' + [...nodes.keys()].indexOf(relative);
    lines.push('  ' + safeId + '["' + relative + '"]');
  }
  for (const [relative, node] of nodes) {
    const fromId = 'n' + [...nodes.keys()].indexOf(relative);
    for (const imported of node.imports) {
      const toId = 'n' + [...nodes.keys()].indexOf(imported);
      lines.push('  ' + fromId + ' --> ' + toId);
    }
  }
  console.log(lines.join('\n'));
  process.exit(violations.length > 0 ? 1 : 0);
}

console.log('=== 依赖图（R-7.18）===');
console.log('产出目录: ' + outputDirectory);
console.log('节点总数: ' + nodes.size);
console.log('');

const byLayer = new Map();
for (const node of nodes.values()) {
  if (!byLayer.has(node.layer)) byLayer.set(node.layer, []);
  byLayer.get(node.layer).push(node);
}

console.log('=== 按层列出 ===');
for (const layer of ['tokens', 'base', 'components', 'pages', 'page-document', 'unclassified']) {
  const entries = byLayer.get(layer);
  if (!entries || entries.length === 0) continue;
  console.log(layer + '  (' + entries.length + ' 个)');
  for (const node of entries) {
    const inbound = referencedBy.get(node.relative) || [];
    const status = inbound.length === 0 ? '叶子，无人引用' : '被 ' + inbound.length + ' 个文件引用';
    console.log('  ' + node.relative.padEnd(30) + String(node.bytes).padStart(8) + ' 字节  ' + status);
    if (node.imports.length > 0) {
      console.log('    → ' + node.imports.join(', '));
    }
    if (inbound.length > 0) {
      console.log('    ← ' + inbound.join(', '));
    }
  }
  console.log('');
}

console.log('=== 依赖方向检查 ===');
if (violations.length === 0) {
  console.log('  PASS 所有依赖方向合法（只向下依赖）');
} else {
  for (const violation of violations) {
    console.log('  FAIL ' + violation.from + '（' + violation.fromLayer + '）反向引用 ' + violation.to + '（' + violation.toLayer + '）');
  }
}

console.log('');
console.log('=== 孤立节点 ===');
const isolated = roots.filter((node) => node.imports.length === 0 && (!referencedBy.has(node.relative) || referencedBy.get(node.relative).length === 0));
if (isolated.length === 0) {
  console.log('  无');
} else {
  for (const node of isolated) console.log('  ' + node.relative + '（既不引用别人，也无人引用）');
}

process.exit(violations.length > 0 ? 1 : 0);
