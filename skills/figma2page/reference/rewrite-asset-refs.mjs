#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);

function argOf(name, fallback) {
  const index = args.indexOf(name);
  if (index === -1) return fallback;
  return args[index + 1];
}

const htmlPath = argOf('--html', null);
const rewriteMapPath = argOf('--rewrite-map', null);

if (!htmlPath || !rewriteMapPath) {
  console.error('Usage: rewrite-asset-refs.mjs --html <index.html> --rewrite-map <rewrite-map.json>');
  process.exit(1);
}

let rewriteMap = [];
if (fs.existsSync(rewriteMapPath)) {
  rewriteMap = JSON.parse(fs.readFileSync(rewriteMapPath, 'utf8'));
}

const assetDirectory = path.dirname(path.resolve(rewriteMapPath));
const knownPairs = new Set(rewriteMap.map((entry) => entry.from + ' -> ' + entry.to));

if (fs.existsSync(assetDirectory)) {
  for (const fileName of fs.readdirSync(assetDirectory)) {
    if (!fileName.endsWith('.svg')) continue;
    const pngName = fileName.replace(/\.svg$/, '.png');
    const key = pngName + ' -> ' + fileName;
    if (knownPairs.has(key)) continue;
    rewriteMap.push({ from: pngName, to: fileName });
    knownPairs.add(key);
  }
}

let html = fs.readFileSync(htmlPath, 'utf8');
let rewritten = 0;
let skippedMissingTarget = 0;

for (const entry of rewriteMap) {
  const before = 'src="assets/' + entry.from + '"';
  const after = 'src="assets/' + entry.to + '"';
  if (html.indexOf(before) < 0) continue;
  const targetPath = path.join(assetDirectory, entry.to);
  if (!fs.existsSync(targetPath)) {
    skippedMissingTarget += 1;
    continue;
  }
  html = html.split(before).join(after);
  rewritten += 1;
}

fs.writeFileSync(htmlPath, html, 'utf8');
console.log('rewritten ' + rewritten + ' / ' + rewriteMap.length + ' asset references');
if (skippedMissingTarget > 0) {
  console.log('skipped ' + skippedMissingTarget + ' entries whose target file is absent');
}
