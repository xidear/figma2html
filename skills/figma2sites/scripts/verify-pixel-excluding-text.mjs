import fs from 'node:fs';
import zlib from 'node:zlib';

const args = process.argv.slice(2);

function argOf(name, fallback) {
  const index = args.indexOf(name);
  if (index === -1) return fallback;
  return args[index + 1];
}

const referencePath = argOf('--reference', null);
const candidatePath = argOf('--candidate', null);
const textBoxesPath = argOf('--text-boxes', null);
const tolerance = Number(argOf('--tolerance', '32'));
const maxNonTextRate = Number(argOf('--max-non-text-rate', '2.0'));

if (!referencePath || !candidatePath || !textBoxesPath) {
  console.error('Usage: verify-pixel-excluding-text.mjs --reference <参考图.png> --candidate <产物截图.png> --text-boxes <boxes.json> [--tolerance 32] [--max-non-text-rate 2.0]');
  process.exit(1);
}

for (const filePath of [referencePath, candidatePath, textBoxesPath]) {
  if (!fs.existsSync(filePath)) {
    console.error('文件不存在: ' + filePath);
    process.exit(1);
  }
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

const reference = readPng(referencePath);
const candidate = readPng(candidatePath);

if (reference.width !== candidate.width || reference.height !== candidate.height) {
  console.log('=== 排除文字的像素门禁（R-8.21）===');
  console.log('尺寸不同: ' + reference.width + 'x' + reference.height + ' vs ' + candidate.width + 'x' + candidate.height);
  console.log('');
  console.log('FAIL 1 / 1');
  process.exit(1);
}

const width = reference.width;
const height = reference.height;
const textBoxes = JSON.parse(fs.readFileSync(textBoxesPath, 'utf8'));

if (!Array.isArray(textBoxes) || textBoxes.length === 0) {
  console.log('=== 排除文字的像素门禁（R-8.21）===');
  console.log('文字包围盒文件为空，无法区分文字区与非文字区。');
  console.log('');
  console.log('SKIP 0 / 0');
  process.exit(2);
}

const textMask = new Uint8Array(width * height);
for (const box of textBoxes) {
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

let textDiff = 0;
let textTotal = 0;
let nonTextDiff = 0;
let nonTextTotal = 0;
const worstNonText = [];

for (let row = 0; row < height; row += 1) {
  for (let column = 0; column < width; column += 1) {
    const index = (row * width + column) * 4;
    let worst = 0;
    for (let channel = 0; channel < 3; channel += 1) {
      const delta = Math.abs(reference.pixels[index + channel] - candidate.pixels[index + channel]);
      if (delta > worst) worst = delta;
    }
    const maskIndex = row * width + column;
    if (textMask[maskIndex]) {
      textTotal += 1;
      if (worst > tolerance) textDiff += 1;
    } else {
      nonTextTotal += 1;
      if (worst > tolerance) {
        nonTextDiff += 1;
        if (worstNonText.length < 200) worstNonText.push({ x: column, y: row, delta: worst });
      }
    }
  }
}

const nonTextRate = nonTextTotal > 0 ? (nonTextDiff / nonTextTotal * 100) : 0;
const textRate = textTotal > 0 ? (textDiff / textTotal * 100) : 0;

console.log('=== 排除文字的像素门禁（R-8.21）===');
console.log('尺寸: ' + width + 'x' + height + '   容差: ' + tolerance);
console.log('文字包围盒: ' + textBoxes.length + ' 个');
console.log('');
console.log('=== 差异分解 ===');
console.log('  文字区: ' + String(textDiff).padStart(6) + ' / ' + String(textTotal).padStart(6) + ' 像素（' + textRate.toFixed(2) + '%）  字体渲染差异，不计入判定');
console.log('  非文字: ' + String(nonTextDiff).padStart(6) + ' / ' + String(nonTextTotal).padStart(6) + ' 像素（' + nonTextRate.toFixed(2) + '%）  外观/结构/属性差异');
console.log('');

if (worstNonText.length > 0) {
  console.log('=== 非文字差异样本（前 12）===');
  const sorted = [...worstNonText].sort((a, b) => b.delta - a.delta).slice(0, 12);
  for (const item of sorted) {
    console.log('  (' + item.x + ',' + item.y + ')  差 ' + item.delta);
  }
  console.log('');
}

console.log('=== 判定 ===');
console.log('  非文字差异率 ' + nonTextRate.toFixed(2) + '%  上限 ' + maxNonTextRate.toFixed(2) + '%');

if (nonTextRate <= maxNonTextRate) {
  console.log('');
  console.log('PASS 0 / 1');
  process.exit(0);
}

console.log('');
console.log('FAIL 1 / 1');
process.exit(1);
