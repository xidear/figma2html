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

if (!fs.existsSync(rewriteMapPath)) {
  console.log('no rewrite map, skip');
  process.exit(0);
}

const rewriteMap = JSON.parse(fs.readFileSync(rewriteMapPath, 'utf8'));
let html = fs.readFileSync(htmlPath, 'utf8');
let rewritten = 0;

for (const entry of rewriteMap) {
  const before = 'src="assets/' + entry.from + '"';
  const after = 'src="assets/' + entry.to + '"';
  if (html.indexOf(before) >= 0) {
    html = html.split(before).join(after);
    rewritten += 1;
  }
}

fs.writeFileSync(htmlPath, html, 'utf8');
console.log('rewritten ' + rewritten + ' / ' + rewriteMap.length + ' asset references');
