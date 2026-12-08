import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);

function argOf(name, fallback) {
  const index = args.indexOf(name);
  if (index === -1) return fallback;
  return args[index + 1];
}

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const skillDirectory = argOf('--skill-dir', path.join(scriptDirectory, '..'));

const WRITE_METHOD_PATTERN = /method\s*:\s*['"](POST|PUT|PATCH|DELETE)['"]/i;
const POWERSHELL_WRITE_PATTERN = /-Method\s+(Post|Put|Patch|Delete)\b/i;
const FIGMA_HOST_PATTERN = /api\.figma\.com|figma\.com\/v1/i;
const OAUTH_ENDPOINT_PATTERN = /\/v1\/oauth\/|\/oauth\/(register|token|authorize)/i;

const ALLOWED_OAUTH_ENDPOINTS = [
  '/v1/oauth/mcp/register',
  '/v1/oauth/token',
  '/v1/oauth/refresh'
];

const findings = [];
let scannedFiles = 0;
let figmaCalls = 0;

function collectFiles(rootDirectory) {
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
      if (!/\.(mjs|js|cjs|ps1|ts)$/.test(entry.name)) continue;
      collected.push(absolute);
    }
  }
  return collected;
}

const files = collectFiles(skillDirectory);

for (const filePath of files) {
  scannedFiles += 1;
  const content = fs.readFileSync(filePath, 'utf8');
  const lines = content.split('\n');
  const relativeName = path.relative(skillDirectory, filePath).split(path.sep).join('/');

  const figmaCallCount = (content.match(FIGMA_HOST_PATTERN) || []).length;
  figmaCalls += figmaCallCount;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const hasWriteMethod = WRITE_METHOD_PATTERN.test(line) || POWERSHELL_WRITE_PATTERN.test(line);
    if (!hasWriteMethod) continue;

    const contextStart = Math.max(0, index - 6);
    const contextEnd = Math.min(lines.length, index + 7);
    const context = lines.slice(contextStart, contextEnd).join('\n');

    const targetsFigma = FIGMA_HOST_PATTERN.test(context);
    if (!targetsFigma) continue;

    const isOauthEndpoint = OAUTH_ENDPOINT_PATTERN.test(context);
    const isAllowedOauth = isOauthEndpoint && ALLOWED_OAUTH_ENDPOINTS.some((endpoint) => context.indexOf(endpoint) >= 0);

    if (isAllowedOauth) {
      console.log('允许：' + relativeName + ':' + (index + 1) + ' OAuth 端点调用（不修改设计内容）');
      continue;
    }

    findings.push({
      file: relativeName,
      line: index + 1,
      text: line.trim(),
      isOauthEndpoint
    });
  }
}

console.log('=== Figma 只读门禁 ===');
console.log('扫描目录: ' + skillDirectory);
console.log('扫描文件: ' + scannedFiles);
console.log('Figma 主机引用: ' + figmaCalls + ' 处');
console.log('');

if (findings.length === 0) {
  console.log('结论：全部 Figma 调用均为读取，未发现写设计内容的代码路径。');
  console.log('');
  console.log('PASS 0 / 1');
  process.exit(0);
}

console.log('=== 违规明细 ===');
for (const finding of findings) {
  console.log('[' + finding.file + ':' + finding.line + ']');
  console.log('    ' + finding.text);
  if (finding.isOauthEndpoint) {
    console.log('    命中 OAuth 端点但不在允许清单内');
  }
}
console.log('');
console.log('FAIL ' + findings.length + ' / 1');
process.exit(1);
