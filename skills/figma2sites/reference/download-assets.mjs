#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);

function argOf(name, fallback) {
  const index = args.indexOf(name);
  if (index === -1) return fallback;
  return args[index + 1];
}

const requestsPath = argOf('--requests', null);
const outputDirectory = argOf('--output', null);
const fileKey = argOf('--file-key', null);
const scale = argOf('--scale', '3');

const token = process.env.FIGMA_TOKEN;

if (!requestsPath || !outputDirectory || !fileKey) {
  console.error('Usage: download-assets.mjs --requests <asset-requests.json> --output <dir> --file-key <key> [--scale 3]');
  process.exit(1);
}

if (!token) {
  console.error('missing env FIGMA_TOKEN');
  process.exit(1);
}

const requests = JSON.parse(fs.readFileSync(requestsPath, 'utf8'));
fs.mkdirSync(outputDirectory, { recursive: true });

const idToFileName = new Map();
for (const item of requests) {
  idToFileName.set(item.id, item.fileName);
}

async function requestWithRetry(url, options, attemptLimit) {
  let attempt = 1;
  const limit = attemptLimit || 6;
  while (attempt <= limit) {
    const requestOptions = Object.assign({}, options, { signal: AbortSignal.timeout(120000) });
    let response;
    try {
      response = await fetch(url, requestOptions);
    } catch (error) {
      if (attempt < limit) {
        await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
        attempt += 1;
        continue;
      }
      throw new Error('网络请求失败（' + error.message + '）: ' + url);
    }
    if (response.status === 200) {
      return response;
    }
    if (response.status === 429 && attempt < limit) {
      await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
      attempt += 1;
      continue;
    }
    throw new Error('HTTP ' + response.status + ' for ' + url);
  }
  throw new Error('retry exhausted for ' + url);
}

async function fetchRenderUrls(ids, format, scaleValue) {
  const result = {};
  const batchSize = 40;
  const scaleParam = format === 'svg' ? '' : '&scale=' + scaleValue;

  for (let start = 0; start < ids.length; start += batchSize) {
    const batch = ids.slice(start, start + batchSize);
    const url =
      'https://api.figma.com/v1/images/' + fileKey +
      '?ids=' + encodeURIComponent(batch.join(',')) +
      '&format=' + format + scaleParam;

    try {
      const response = await requestWithRetry(url, { headers: { 'X-Figma-Token': token } });
      const payload = await response.json();
      const images = (payload && payload.images) || {};
      for (const key of batch) {
        if (images[key]) result[key] = images[key];
      }
    } catch (error) {
      console.error('batch fail ' + start + ': ' + error.message);
    }
    console.log('batch ' + (start + batch.length) + '/' + ids.length + ' resolved=' + Object.keys(result).length);
  }
  return result;
}

async function main() {
  const ids = requests.map((item) => item.id);

  const vectorTypes = new Set();
  const vectorIds = [];
  const pngIds = [];

  const designPath = argOf('--design', null);
  if (designPath && fs.existsSync(designPath)) {
    const design = JSON.parse(fs.readFileSync(designPath, 'utf8'));
    const nodeById = new Map();
    (function walk(node) {
      if (!node) return;
      nodeById.set(node.id, node);
      if (Array.isArray(node.children)) node.children.forEach(walk);
    })(design);

    for (const id of ids) {
      const node = nodeById.get(id);
      if (!node) {
        pngIds.push(id);
        continue;
      }
      const hasChildren = Array.isArray(node.children) && node.children.length > 0;
      const fills = node.fills || [];
      const isImageFill = fills.some((fill) => fill && fill.type === 'IMAGE' && fill.visible !== false);
      const vectorTypeList = ['VECTOR', 'BOOLEAN_OPERATION', 'ELLIPSE', 'REGULAR_POLYGON', 'STAR', 'POLYGON', 'LINE'];
      if (!isImageFill && !hasChildren && vectorTypeList.indexOf(node.type) >= 0) {
        vectorTypes.add(id);
        vectorIds.push(id);
      } else {
        pngIds.push(id);
      }
    }
  } else {
    pngIds.push(...ids);
  }

  console.log('PNG 请求: ' + pngIds.length + '  SVG 请求: ' + vectorIds.length);

  const pngUrls = pngIds.length > 0 ? await fetchRenderUrls(pngIds, 'png', scale) : {};
  const svgUrls = vectorIds.length > 0 ? await fetchRenderUrls(vectorIds, 'svg', 1) : {};

  let saved = 0;
  const missing = [];

  const downloadJobs = [];

  for (const [id, url] of Object.entries(pngUrls)) {
    const fileName = idToFileName.get(id);
    if (!fileName) continue;
    downloadJobs.push({ id, url, fileName });
  }

  for (const [id, url] of Object.entries(svgUrls)) {
    const fileName = idToFileName.get(id);
    if (!fileName) continue;
    const svgFileName = fileName.replace(/\.png$/, '.svg');
    downloadJobs.push({ id, url, fileName: svgFileName, rewriteHtml: { from: fileName, to: svgFileName } });
  }

  for (const job of downloadJobs) {
    try {
      const response = await requestWithRetry(job.url, {});
      const buffer = Buffer.from(await response.arrayBuffer());
      fs.writeFileSync(path.join(outputDirectory, job.fileName), buffer);
      saved += 1;
    } catch (error) {
      console.error('download fail ' + job.id + ': ' + error.message);
      missing.push(job.id);
    }
  }

  if (missing.length > 0) {
    const imageRefByNodeId = new Map();
    if (designPath && fs.existsSync(designPath)) {
      const design = JSON.parse(fs.readFileSync(designPath, 'utf8'));
      (function walk(node) {
        if (!node) return;
        const imageFill = (node.fills || []).find((fill) => fill && fill.type === 'IMAGE' && fill.imageRef);
        if (imageFill) imageRefByNodeId.set(node.id, imageFill.imageRef);
        if (Array.isArray(node.children)) node.children.forEach(walk);
      })(design);
    }

    const neededRefs = [...new Set(missing.map((id) => imageRefByNodeId.get(id)).filter(Boolean))];
    if (neededRefs.length > 0) {
      console.log('回退取原图: ' + neededRefs.length + ' 个 imageRef');
      try {
        const response = await requestWithRetry(
          'https://api.figma.com/v1/files/' + fileKey + '/images',
          { headers: { 'X-Figma-Token': token } }
        );
        const payload = await response.json();
        const imageUrls = (payload && payload.meta && payload.meta.images) || {};

        for (const nodeId of missing.slice()) {
          const imageRef = imageRefByNodeId.get(nodeId);
          if (!imageRef) continue;
          const imageUrl = imageUrls[imageRef];
          if (!imageUrl) {
            console.log('  无原图: ' + nodeId + ' ref=' + imageRef);
            continue;
          }
          const fileName = idToFileName.get(nodeId);
          if (!fileName) continue;
          try {
            const imageResponse = await requestWithRetry(imageUrl, {});
            const buffer = Buffer.from(await imageResponse.arrayBuffer());
            fs.writeFileSync(path.join(outputDirectory, fileName), buffer);
            saved += 1;
            const index = missing.indexOf(nodeId);
            if (index >= 0) missing.splice(index, 1);
            console.log('  回退成功: ' + nodeId + ' -> ' + fileName);
          } catch (downloadError) {
            console.log('  回退下载失败: ' + nodeId + ' ' + downloadError.message);
          }
        }
      } catch (error) {
        console.log('  取原图清单失败: ' + error.message);
      }
    }
  }

  const rewriteMap = downloadJobs
    .filter((job) => job.rewriteHtml)
    .map((job) => job.rewriteHtml);

  fs.writeFileSync(
    path.join(outputDirectory, 'rewrite-map.json'),
    JSON.stringify(rewriteMap, null, 1),
    'utf8'
  );

  console.log('');
  console.log('saved=' + saved + ' / ' + downloadJobs.length);
  console.log('missing=' + missing.length + (missing.length > 0 ? ' -> ' + missing.join(', ') : ''));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
