import fs from 'node:fs';

export function argOf(args, name, fallback) {
  const index = args.indexOf(name);
  if (index === -1) return fallback;
  return args[index + 1];
}

export function readText(filePath) {
  return fs.readFileSync(filePath, 'utf8');
}

export async function fetchJson(url, timeoutMs) {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs || 30000) });
  if (!response.ok) throw new Error('HTTP ' + response.status + ' ' + url);
  return response.json();
}

export function collectEntries(design) {
  const entries = [];
  (function walk(node, ancestors) {
    if (!node) return;
    entries.push({ node, ancestors });
    if (Array.isArray(node.children)) {
      for (const child of node.children) walk(child, ancestors.concat([node]));
    }
  })(design, []);
  return entries;
}

export function hasHiddenAncestor(ancestors) {
  return ancestors.some((node) => node && node.visible === false);
}
