import zlib from 'node:zlib';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function decodePng(buffer) {
  if (!buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('不是有效的 PNG 文件');
  }

  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatChunks = [];

  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;

    if (type === 'IHDR') {
      width = buffer.readUInt32BE(dataStart);
      height = buffer.readUInt32BE(dataStart + 4);
      bitDepth = buffer[dataStart + 8];
      colorType = buffer[dataStart + 9];
      const interlace = buffer[dataStart + 12];
      if (interlace !== 0) throw new Error('不支持隔行扫描 PNG');
      if (bitDepth !== 8) throw new Error('只支持 8 位深度，当前 ' + bitDepth);
      if (colorType !== 6 && colorType !== 2) throw new Error('只支持 RGBA 或 RGB，当前 colorType=' + colorType);
    } else if (type === 'IDAT') {
      idatChunks.push(buffer.subarray(dataStart, dataEnd));
    } else if (type === 'IEND') {
      break;
    }

    offset = dataEnd + 4;
  }

  if (idatChunks.length === 0) throw new Error('PNG 缺少 IDAT 数据');

  const compressed = Buffer.concat(idatChunks);
  const raw = zlib.inflateSync(compressed);

  const channelCount = colorType === 6 ? 4 : 3;
  const bytesPerPixel = channelCount;
  const stride = width * bytesPerPixel;
  const pixels = Buffer.alloc(width * height * 4);

  let previousRow = Buffer.alloc(stride);

  for (let row = 0; row < height; row += 1) {
    const filterType = raw[row * (stride + 1)];
    const rowStart = row * (stride + 1) + 1;
    const currentRow = Buffer.from(raw.subarray(rowStart, rowStart + stride));

    for (let index = 0; index < stride; index += 1) {
      const left = index >= bytesPerPixel ? currentRow[index - bytesPerPixel] : 0;
      const up = previousRow[index];
      const upperLeft = index >= bytesPerPixel ? previousRow[index - bytesPerPixel] : 0;

      let value = currentRow[index];
      if (filterType === 1) value = (value + left) & 0xff;
      else if (filterType === 2) value = (value + up) & 0xff;
      else if (filterType === 3) value = (value + Math.floor((left + up) / 2)) & 0xff;
      else if (filterType === 4) {
        const p = left + up - upperLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upperLeft);
        const predictor = pa <= pb && pa <= pc ? left : (pb <= pc ? up : upperLeft);
        value = (value + predictor) & 0xff;
      }
      currentRow[index] = value;
    }

    for (let column = 0; column < width; column += 1) {
      const sourceIndex = column * bytesPerPixel;
      const targetIndex = (row * width + column) * 4;
      pixels[targetIndex] = currentRow[sourceIndex];
      pixels[targetIndex + 1] = currentRow[sourceIndex + 1];
      pixels[targetIndex + 2] = currentRow[sourceIndex + 2];
      pixels[targetIndex + 3] = channelCount === 4 ? currentRow[sourceIndex + 3] : 255;
    }

    previousRow = currentRow;
  }

  return { width, height, pixels };
}

export function readPixel(decoded, x, y) {
  if (x < 0 || y < 0 || x >= decoded.width || y >= decoded.height) return null;
  const index = (y * decoded.width + x) * 4;
  return {
    r: decoded.pixels[index],
    g: decoded.pixels[index + 1],
    b: decoded.pixels[index + 2],
    a: decoded.pixels[index + 3] / 255
  };
}
