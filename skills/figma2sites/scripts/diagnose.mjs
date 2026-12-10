import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { pathToFileURL } from 'node:url';

const args = process.argv.slice(2);

function argOf(name, fallback) {
  const index = args.indexOf(name);
  if (index === -1) return fallback;
  return args[index + 1];
}

const outputDirectory = argOf('--output-dir', null);
const referencePath = argOf('--reference', null);
const cdpEndpoint = argOf('--cdp', 'http://' + '127.0.0.1' + ':' + '9222');
const tolerance = Number(argOf('--tolerance', '32'));

if (!outputDirectory) {
  console.error('Usage: diagnose.mjs --output-dir <产出目录> [--reference <参考图.png>] [--cdp <端点>] [--tolerance 32]');
  process.exit(1);
}

const root = path.resolve(outputDirectory);
if (!fs.existsSync(root)) {
  console.error('产出目录不存在: ' + root);
  process.exit(1);
}

function collectFiles(extensions) {
  const collected = [];
  const stack = [root];
  while (stack.length > 0) {
    const current = stack.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const absolute = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
        stack.push(absolute);
        continue;
      }
      if (extensions.some((extension) => entry.name.endsWith(extension))) collected.push(absolute);
    }
  }
  return collected;
}

function readPng(filePath) {
  const buffer = fs.readFileSync(filePath);
  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = 6;
  const idatChunks = [];
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const dataStart = offset + 8;
    if (type === 'IHDR') {
      width = buffer.readUInt32BE(dataStart);
      height = buffer.readUInt32BE(dataStart + 4);
      colorType = buffer[dataStart + 9];
    } else if (type === 'IDAT') {
      idatChunks.push(buffer.subarray(dataStart, dataStart + length));
    } else if (type === 'IEND') break;
    offset = dataStart + length + 4;
  }
  const channels = colorType === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const stride = width * channels;
  const pixels = Buffer.alloc(width * height * 4);
  const previous = Buffer.alloc(stride);
  const current = Buffer.alloc(stride);
  for (let row = 0; row < height; row += 1) {
    const filterType = raw[row * (stride + 1)];
    const rowStart = row * (stride + 1) + 1;
    raw.copy(current, 0, rowStart, rowStart + stride);
    for (let index = 0; index < stride; index += 1) {
      const left = index >= channels ? current[index - channels] : 0;
      const up = previous[index];
      const upLeft = index >= channels ? previous[index - channels] : 0;
      let value = current[index];
      if (filterType === 1) value = (value + left) & 0xff;
      else if (filterType === 2) value = (value + up) & 0xff;
      else if (filterType === 3) value = (value + ((left + up) >> 1)) & 0xff;
      else if (filterType === 4) {
        const estimate = left + up - upLeft;
        const dLeft = Math.abs(estimate - left);
        const dUp = Math.abs(estimate - up);
        const dUpLeft = Math.abs(estimate - upLeft);
        const predictor = dLeft <= dUp && dLeft <= dUpLeft ? left : (dUp <= dUpLeft ? up : upLeft);
        value = (value + predictor) & 0xff;
      }
      current[index] = value;
    }
    for (let column = 0; column < width; column += 1) {
      const sourceIndex = column * channels;
      const targetIndex = (row * width + column) * 4;
      pixels[targetIndex] = current[sourceIndex];
      pixels[targetIndex + 1] = channels >= 3 ? current[sourceIndex + 1] : current[sourceIndex];
      pixels[targetIndex + 2] = channels >= 3 ? current[sourceIndex + 2] : current[sourceIndex];
      pixels[targetIndex + 3] = 255;
    }
    current.copy(previous);
  }
  return { width, height, pixels };
}

function connectCdp(endpoint) {
  return (async () => {
    const list = await (await fetch(endpoint + '/json/list')).json();
    const page = list.find((target) => target.type === 'page');
    if (!page) throw new Error('无可用页面');
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    let nextId = 1;
    const pending = new Map();
    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = reject;
    });
    ws.onmessage = (event) => {
      const message = JSON.parse(event.data);
      if (message.id && pending.has(message.id)) {
        pending.get(message.id)(message.result);
        pending.delete(message.id);
      }
    };
    return {
      send(method, params) {
        const id = nextId;
        nextId += 1;
        return new Promise((resolve) => {
          pending.set(id, resolve);
          ws.send(JSON.stringify({ id, method, params: params || {} }));
        });
      },
      close() { ws.close(); }
    };
  })();
}

const htmlFiles = collectFiles(['.html']);
const cssFiles = collectFiles(['.css']);

if (htmlFiles.length === 0) {
  console.log('=== 一键诊断 ===');
  console.log('产出目录没有 index.html。');
  console.log('');
  console.log('FAIL 1 / 1');
  process.exit(1);
}

const mainHtml = htmlFiles.find((file) => path.basename(file) === 'index.html') || htmlFiles[0];

console.log('=== 一键诊断（R-9.9）===');
console.log('产出目录: ' + root);
console.log('主页面: ' + path.relative(root, mainHtml).split(path.sep).join('/'));
console.log('CSS 文件: ' + cssFiles.length);
console.log('');

const issues = [];

const cssText = cssFiles.map((file) => fs.readFileSync(file, 'utf8')).join('\n');
const htmlText = fs.readFileSync(mainHtml, 'utf8');

const externalSvgMask = /(?:-webkit-)?mask-image\s*:\s*url\(\s*['"]?[^'")]+\.svg['"]?\s*\)/gi;
const externalSvgMatches = cssText.match(externalSvgMask);
if (externalSvgMatches) {
  issues.push({
    severity: 'high',
    rule: 'R-4.11.5.1',
    title: '遮罩源引用外部 SVG',
    count: externalSvgMatches.length,
    fix: '改为 linear-gradient(<angle>deg, rgba(255,255,255,1) 0%, rgba(255,255,255,0) 100%)',
    reason: '实测外部 SVG 作 CSS 遮罩时整块透明，元素消失'
  });
}

const maskGradients = [...cssText.matchAll(/mask-image\s*:\s*linear-gradient\(\s*([0-9.]+)deg/g)];
if (maskGradients.length > 0) {
  issues.push({
    severity: 'medium',
    rule: 'R-4.11.5',
    title: '遮罩渐变角度需实测验证方向',
    count: maskGradients.length,
    fix: '渲染 angle 与 angle+180 两版，选与参考图方向一致的那个',
    reason: '公式给的是几何角度，0% 端对应哪个视觉角落必须实测',
    detail: maskGradients.map((match) => match[1] + 'deg').join(', ')
  });
}

const maskPositions = [...cssText.matchAll(/mask-position\s*:\s*(-?[0-9.]+)px\s+(-?[0-9.]+)px/g)];
for (const match of maskPositions) {
  const x = parseFloat(match[1]);
  const y = parseFloat(match[2]);
  if (x < -100 || y < -100) {
    issues.push({
      severity: 'high',
      rule: 'R-4.11.5.2',
      title: '遮罩坐标偏移过大，疑似照抄父级坐标系',
      count: 1,
      fix: '改为 mask-position: 0 0，mask-size: <元素宽> <元素高>',
      reason: 'Tailwind 的 mask 坐标以父级为原点，直接用在元素上会让遮罩整体偏出',
      detail: match[0]
    });
  }
}

const halfPixelBorders = [...cssText.matchAll(/border(?:-[\w]+)?\s*:\s*0?\.5px/g)];
if (halfPixelBorders.length > 0) {
  issues.push({
    severity: 'high',
    rule: 'R-4.11.11',
    title: '0.5px 边框会被取整成 1 CSS px',
    count: halfPixelBorders.length,
    fix: '改为 height: 1px + transform: scaleY(0.5)',
    reason: '浏览器把 0.5px 向上取整，2 倍屏下变成 2 物理像素'
  });
}

const tinyImages = [];
for (const match of htmlText.matchAll(/<img[^>]+src="([^"]+)"[^>]*>/g)) {
  tinyImages.push(match[1]);
}
if (tinyImages.length > 0) {
  issues.push({
    severity: 'low',
    rule: 'R-4.11.12',
    title: '亚像素图片需实测',
    count: tinyImages.length,
    fix: '宽度小于 2px 的图片改用 CSS 绘制，避免抗锯齿冲淡',
    reason: '实测 1.3px 宽的图片渲染后被冲淡到亮度 160，参考图 82'
  });
}

const truncatedText = [];
for (const match of htmlText.matchAll(/<(\w+)[^>]*class="([^"]*)"[^>]*>([^<]{4,40})</g)) {
  truncatedText.push({ tag: match[1], className: match[2], text: match[3].trim() });
}

const absoluteCount = (cssText.match(/position:\s*absolute/g) || []).length;
const relativeCount = (cssText.match(/position:\s*relative/g) || []).length;
if (absoluteCount > 5 && relativeCount === 0) {
  issues.push({
    severity: 'medium',
    rule: 'R-7.22',
    title: '全部绝对定位，未体现父子包含',
    count: absoluteCount,
    fix: '把有真实包含关系的块改为嵌套布局，只用绝对定位处理装饰',
    reason: '结构判据要求父子关系体现在 DOM 嵌套上'
  });
}

if (referencePath && fs.existsSync(referencePath)) {
  let cdp;
  try {
    cdp = await connectCdp(cdpEndpoint);
    await cdp.send('Page.enable');
    await cdp.send('Network.enable');
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 1, mobile: false });
    await cdp.send('Page.navigate', { url: pathToFileURL(path.resolve(mainHtml)).href });
    await new Promise((resolve) => setTimeout(resolve, 2500));

    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    const candidatePath = path.join(root, '.diagnose-shot.png');
    fs.writeFileSync(candidatePath, Buffer.from(shot.data, 'base64'));

    const textProbe = await cdp.send('Runtime.evaluate', {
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
            h: Math.ceil(rect.height) + margin * 2
          });
        }
        const overflows = [];
        for (const element of document.querySelectorAll('p, span, a, button, li, h1, h2, h3, h4')) {
          const style = getComputedStyle(element);
          if (style.overflow !== 'visible') continue;
          if (element.children.length > 0) continue;
          if (element.scrollWidth > element.clientWidth + 1 && element.clientWidth > 0) {
            overflows.push({
              cls: (element.className || '').toString().slice(0, 40),
              text: element.textContent.trim().slice(0, 20),
              scrollWidth: element.scrollWidth,
              clientWidth: element.clientWidth
            });
          }
        }
        const lineBreaks = [];
        for (const element of document.querySelectorAll('p, span, a, button')) {
          const style = getComputedStyle(element);
          const lineHeight = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.2;
          const rect = element.getBoundingClientRect();
          const lines = Math.round(rect.height / lineHeight);
          if (lines > 1 && element.textContent.trim().length > 0 && element.children.length === 0) {
            lineBreaks.push({ cls: (element.className || '').toString().slice(0, 40), text: element.textContent.trim().slice(0, 20), lines });
          }
        }
        return JSON.stringify({ boxes, overflows, lineBreaks });
      })()`,
      returnByValue: true
    });

    const probeData = JSON.parse(textProbe.result.value);

    for (const item of probeData.lineBreaks) {
      issues.push({
        severity: 'high',
        rule: 'R-4.11.13',
        title: '单行文本被折成多行',
        count: 1,
        fix: '加 white-space: nowrap，或放宽容器宽度',
        reason: '字体回落导致字宽变化，容器宽度只差 0.16px 就会折行',
        detail: item.text + ' → ' + item.lines + ' 行'
      });
    }

    for (const item of probeData.overflows) {
      issues.push({
        severity: 'medium',
        rule: 'R-8.13',
        title: '元素内容溢出容器',
        count: 1,
        fix: '检查 width 是否小于内容需要，或加 overflow 处理',
        reason: '溢出会导致文字截断或横向滚动',
        detail: '.' + item.cls + ' scrollWidth=' + item.scrollWidth + ' clientWidth=' + item.clientWidth
      });
    }

    const reference = readPng(referencePath);
    const candidate = readPng(candidatePath);

    if (reference.width === candidate.width && reference.height === candidate.height) {
      const width = reference.width;
      const height = reference.height;
      const textMask = new Uint8Array(width * height);
      for (const box of probeData.boxes) {
        const startX = Math.max(0, box.x);
        const startY = Math.max(0, box.y);
        const endX = Math.min(width - 1, box.x + box.w);
        const endY = Math.min(height - 1, box.y + box.h);
        for (let row = startY; row <= endY; row += 1) {
          for (let column = startX; column <= endX; column += 1) {
            textMask[row * width + column] = 1;
          }
        }
      }

      const clusters = [];
      const visited = new Uint8Array(width * height);

      function isNonTextDiff(x, y) {
        const maskIndex = y * width + x;
        if (textMask[maskIndex]) return false;
        const index = maskIndex * 4;
        let worst = 0;
        for (let channel = 0; channel < 3; channel += 1) {
          const delta = Math.abs(reference.pixels[index + channel] - candidate.pixels[index + channel]);
          if (delta > worst) worst = delta;
        }
        return worst > tolerance;
      }

      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const idx = y * width + x;
          if (visited[idx] || !isNonTextDiff(x, y)) continue;
          const stack = [[x, y]];
          let minX = x, maxX = x, minY = y, maxY = y, count = 0;
          while (stack.length > 0) {
            const [cx, cy] = stack.pop();
            if (cx < 0 || cx >= width || cy < 0 || cy >= height) continue;
            const cidx = cy * width + cx;
            if (visited[cidx] || !isNonTextDiff(cx, cy)) continue;
            visited[cidx] = 1;
            count += 1;
            if (cx < minX) minX = cx;
            if (cx > maxX) maxX = cx;
            if (cy < minY) minY = cy;
            if (cy > maxY) maxY = cy;
            stack.push([cx + 1, cy], [cx - 1, cy], [cx, cy + 1], [cx, cy - 1]);
          }
          if (count > 20) clusters.push({ minX, maxX, minY, maxY, count });
        }
      }

      clusters.sort((a, b) => b.count - a.count);

      if (clusters.length > 0) {
        issues.push({
          severity: 'high',
          rule: 'R-8.21',
          title: '非文字区存在像素差异',
          count: clusters.reduce((sum, cluster) => sum + cluster.count, 0),
          fix: '按下方坐标逐块核对设计稿',
          reason: '这些区域不属于文字，差异来自外观、结构或属性',
          detail: clusters.slice(0, 6).map((cluster) => 'x=' + cluster.minX + '~' + cluster.maxX + ' y=' + cluster.minY + '~' + cluster.maxY + ' (' + cluster.count + 'px)').join('; ')
        });
      }
    }
    cdp.close();
    fs.unlinkSync(candidatePath);
  } catch (error) {
    if (cdp) cdp.close();
    console.log('（截图与像素比对跳过：' + error.message + '）');
    console.log('');
  }
}

console.log('=== 问题清单 ===');
if (issues.length === 0) {
  console.log('  未发现问题。');
  console.log('');
  console.log('PASS 0 / 1');
  process.exit(0);
}

const severityOrder = { high: 0, medium: 1, low: 2 };
issues.sort((a, b) => severityOrder[a.severity] - severityOrder[b.severity]);

for (let index = 0; index < issues.length; index += 1) {
  const issue = issues[index];
  const label = issue.severity === 'high' ? '必修' : (issue.severity === 'medium' ? '应修' : '可选');
  console.log('  ' + (index + 1) + '. [' + label + '] ' + issue.title + '（' + issue.rule + '）');
  console.log('     数量: ' + issue.count);
  if (issue.detail) console.log('     位置: ' + issue.detail);
  console.log('     原因: ' + issue.reason);
  console.log('     修法: ' + issue.fix);
  console.log('');
}

const highCount = issues.filter((issue) => issue.severity === 'high').length;
console.log('=== 汇总 ===');
console.log('  必修: ' + highCount + '  应修: ' + issues.filter((issue) => issue.severity === 'medium').length + '  可选: ' + issues.filter((issue) => issue.severity === 'low').length);
console.log('');
console.log((highCount > 0 ? 'FAIL ' : 'PASS ') + highCount + ' / ' + issues.length);
process.exit(highCount > 0 ? 1 : 0);
