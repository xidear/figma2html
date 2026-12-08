import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);

function argOf(name, fallback) {
  const index = args.indexOf(name);
  if (index === -1) return fallback;
  return args[index + 1];
}

const outputDirectory = argOf('--output-dir', null);

if (!outputDirectory) {
  console.error('Usage: verify-asset-references.mjs --output-dir <产出目录> [--verbose]');
  process.exit(1);
}

const verbose = args.includes('--verbose');

function collectHtmlFiles(rootDirectory) {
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
      if (!entry.name.endsWith('.html')) continue;
      collected.push(absolute);
    }
  }
  return collected.sort();
}

const htmlFiles = collectHtmlFiles(outputDirectory);

if (htmlFiles.length === 0) {
  console.log('=== 素材引用完整性门禁（R-8.14.7）===');
  console.log('产出目录: ' + outputDirectory);
  console.log('');
  console.log('未找到任何 HTML 文件。');
  console.log('');
  console.log('SKIP 0 / 0');
  process.exit(2);
}

const localReferencePattern = /(?:src|href)="([^"]+)"/g;
const dataUriPattern = /^data:/i;
const remotePattern = /^https?:\/\//i;
const anchorPattern = /^#/;

let totalReferences = 0;
let localReferences = 0;
let remoteReferences = 0;
let dataUriReferences = 0;
const missing = [];
const duplicateTargets = new Map();

for (const htmlPath of htmlFiles) {
  const html = fs.readFileSync(htmlPath, 'utf8');
  const baseDirectory = path.dirname(htmlPath);
  const relativeHtml = path.relative(outputDirectory, htmlPath).split(path.sep).join('/');

  localReferencePattern.lastIndex = 0;
  let match;
  while ((match = localReferencePattern.exec(html)) !== null) {
    const reference = match[1];
    totalReferences += 1;

    if (dataUriPattern.test(reference)) { dataUriReferences += 1; continue; }
    if (remotePattern.test(reference)) { remoteReferences += 1; continue; }
    if (anchorPattern.test(reference)) continue;

    const cleanReference = reference.split('?')[0].split('#')[0];
    if (!cleanReference) continue;

    localReferences += 1;
    const resolved = path.resolve(baseDirectory, cleanReference);

    if (!fs.existsSync(resolved)) {
      missing.push({ html: relativeHtml, reference: cleanReference, resolved });
      continue;
    }

    const key = resolved;
    if (!duplicateTargets.has(key)) duplicateTargets.set(key, []);
    duplicateTargets.get(key).push(relativeHtml);
  }
}

const svgWithoutPngTwin = [];
const assetDirectoryCandidates = new Set();
for (const htmlPath of htmlFiles) {
  assetDirectoryCandidates.add(path.join(path.dirname(htmlPath), 'assets'));
}

for (const assetDirectory of assetDirectoryCandidates) {
  if (!fs.existsSync(assetDirectory)) continue;
  let entries;
  try {
    entries = fs.readdirSync(assetDirectory);
  } catch (error) {
    continue;
  }
  for (const fileName of entries) {
    if (!fileName.endsWith('.svg')) continue;
    const pngTwin = fileName.replace(/\.svg$/, '.png');
    if (entries.indexOf(pngTwin) < 0) {
      svgWithoutPngTwin.push(path.join(path.basename(assetDirectory), fileName));
    }
  }
}

const limitationPath = path.join(outputDirectory, 'known-limitations.json');
const registeredTargets = new Set();
const registeredEntries = [];

if (fs.existsSync(limitationPath)) {
  let entries;
  try {
    entries = JSON.parse(fs.readFileSync(limitationPath, 'utf8'));
  } catch (error) {
    console.error('known-limitations.json 解析失败: ' + error.message);
    process.exit(1);
  }
  for (const entry of entries) {
    if (!entry || !Array.isArray(entry.targets)) continue;
    registeredEntries.push(entry);
    for (const target of entry.targets) registeredTargets.add(target);
  }
}

const knownLimitationHits = [];
const unexpectedMissing = [];
for (const item of missing) {
  if (registeredTargets.has(item.reference)) {
    knownLimitationHits.push(item);
  } else {
    unexpectedMissing.push(item);
  }
}

console.log('=== 素材引用完整性门禁（R-8.14.7）===');
console.log('产出目录: ' + outputDirectory);
console.log('HTML 文件: ' + htmlFiles.length);
console.log('');
console.log('=== 引用统计 ===');
console.log('  引用总数:       ' + totalReferences);
console.log('  本地引用:       ' + localReferences);
console.log('  远程引用:       ' + remoteReferences);
console.log('  data URI:       ' + dataUriReferences);
console.log('  缺失目标文件:   ' + missing.length);
console.log('  已登记限制:     ' + knownLimitationHits.length);
console.log('  未登记缺失:     ' + unexpectedMissing.length);
console.log('');

if (registeredEntries.length > 0) {
  console.log('=== 已登记限制 ===');
  for (const entry of registeredEntries) {
    console.log('  [' + entry.kind + '] ' + entry.scope);
    console.log('      ' + entry.targets.join(', '));
    if (verbose) {
      console.log('      依据: ' + entry.evidence);
      console.log('      核实日期: ' + entry.verifiedAt);
    }
  }
  console.log('');
}

if (unexpectedMissing.length > 0) {
  console.log('=== 未登记缺失（必须修复）===');
  for (const item of unexpectedMissing.slice(0, 30)) {
    console.log('  [' + item.html + '] ' + item.reference);
  }
  if (unexpectedMissing.length > 30) console.log('  （另有 ' + (unexpectedMissing.length - 30) + ' 处）');
  console.log('');
}

if (verbose && svgWithoutPngTwin.length > 0) {
  console.log('=== 只有 svg 没有同名 png 的素材（正常，仅供核对）===');
  for (const name of svgWithoutPngTwin.slice(0, 30)) console.log('  ' + name);
  console.log('');
}

if (unexpectedMissing.length === 0) {
  if (knownLimitationHits.length > 0) {
    console.log('结论：全部本地引用可解析，' + knownLimitationHits.length + ' 处缺失已登记为已知限制。');
  } else {
    console.log('结论：全部本地引用都能解析到真实文件。');
  }
  console.log('');
  console.log('PASS 0 / ' + localReferences);
  process.exit(0);
}

console.log('FAIL ' + unexpectedMissing.length + ' / ' + localReferences);
process.exit(1);
