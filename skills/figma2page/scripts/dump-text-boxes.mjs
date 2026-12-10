import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const args = process.argv.slice(2);

function argOf(name, fallback) {
  const index = args.indexOf(name);
  if (index === -1) return fallback;
  return args[index + 1];
}

const endpoint = argOf('--cdp', 'http://' + '127.0.0.1' + ':' + '9222');
const htmlPath = argOf('--html', null);
const outputPath = argOf('--output', null);

if (!htmlPath || !outputPath) {
  console.error('Usage: dump-text-boxes.mjs --html <index.html> --output <boxes.json> [--cdp <端点>]');
  process.exit(1);
}

const list = await (await fetch(endpoint + '/json/list')).json();
const page = list.find((target) => target.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
let nextId = 1;
const pending = new Map();
await new Promise((resolve) => { ws.onopen = resolve; });
ws.onmessage = (event) => {
  const message = JSON.parse(event.data);
  if (message.id && pending.has(message.id)) {
    pending.get(message.id)(message.result);
    pending.delete(message.id);
  }
};
function send(method, params) {
  const id = nextId;
  nextId += 1;
  return new Promise((resolve) => {
    pending.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params: params || {} }));
  });
}

await send('Page.enable');
await send('Network.enable');
await send('Network.setCacheDisabled', { cacheDisabled: true });
await send('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: pathToFileURL(path.resolve(htmlPath)).href });
await new Promise((resolve) => setTimeout(resolve, 2500));

const probe = await send('Runtime.evaluate', {
  expression: `(() => {
    const boxes = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode()) !== null) {
      const text = node.textContent.trim();
      if (!text) continue;
      const parent = node.parentElement;
      if (!parent) continue;
      const style = getComputedStyle(parent);
      if (style.visibility === 'hidden' || style.display === 'none') continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const rect = range.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      const fontSize = parseFloat(style.fontSize) || 16;
      const margin = Math.max(4, Math.ceil(fontSize * 0.5));
      boxes.push({
        x: Math.floor(rect.left) - margin,
        y: Math.floor(rect.top) - margin,
        w: Math.ceil(rect.width) + margin * 2,
        h: Math.ceil(rect.height) + margin * 2,
        fontSize,
        text: text.slice(0, 24)
      });
    }
    return JSON.stringify(boxes);
  })()`,
  returnByValue: true
});

const boxes = JSON.parse(probe.result.value);
fs.writeFileSync(outputPath, JSON.stringify(boxes, null, 1) + '\n', 'utf8');
console.log('文字包围盒已导出: ' + outputPath);
console.log('  数量: ' + boxes.length);
for (const box of boxes.slice(0, 8)) {
  console.log('    (' + box.x + ',' + box.y + ') ' + box.w + 'x' + box.h + '  ' + box.text);
}

ws.close();
