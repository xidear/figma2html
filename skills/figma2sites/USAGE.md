# figma2sites 使用说明

**全站版**：多个 Figma 页面 → 四层框架产出（tokens / base / components / pages）。

带框架思维，抽共享组件与全局 CSS。

`figma2sites` 与 `figma2html` 内容完全相同，任选其一调用。

只转单个画板、不需要共享组件时，用 `figma2page`（别名 `figma2frame`）。

## 一、调用方式（三种，任选）

### 方式 1：在 DSH 会话里说一句话（推荐）

直接说需求，DSH 会自动加载这个 skill：

```
用 figma2sites 把 <Figma 链接> 整站落地成框架产出
```

或更简单：

```
落地这个设计稿：https://www.figma.com/design/<fileKey>/<name>?node-id=<nodeId>
```

触发词：`figma2sites`、`figma2html`、`整站落地`、`Figma 转 HTML`、`设计稿还原`。

### 方式 2：在 Cursor 里

`@figma2sites` 或直接描述任务，Cursor 会按 `.cursor/skills/` 下的规则执行。

### 方式 3：直接跑门禁脚本（不经过 AI）

```powershell
$node = 'C:\Users\admin\AppData\Local\hermes\node\node.exe'
$skill = 'C:\Users\admin\.dsh\skills\figma2sites'

# 单条门禁
& $node "$skill\scripts\verify-node-coverage.mjs" --design node.json --html index.html

# 生成完整 verify.md（10 个门禁一次跑完）
& $node "$skill\scripts\generate-verify-md.mjs" `
  --design node.json `
  --html index.html `
  --output verify.md `
  --profiles <画像目录> `
  --cdp http://127.0.0.1:9222
```

## 二、安装位置

| 位置 | 路径 | 用途 |
|---|---|---|
| DSH | `C:\Users\admin\.dsh\skills\figma2sites\` | DSH 会话自动加载 |
| DSH 别名 | `C:\Users\admin\.dsh\skills\figma2html\` | 内容相同 |
| Cursor | `D:\works\ymy\.cursor\skills\figma2sites\` | Cursor 会话自动加载 |
| Cursor 别名 | `D:\works\ymy\.cursor\skills\figma2html\` | 内容相同 |
| 开源 | `https://github.com/xidear/figma2html/tree/main/skills/figma2sites` | 公开分享 |

## 三、前置条件

### 1. 项目配置文件

在项目根目录建 `.figma-project.yaml`：

```yaml
name: <项目名>
figma_file_key: <Figma 文件 key>
<端名>.path: <端目录>
<端名>.runtime: <mp-weixin | h5 | ...>
<端名>.build_command: <构建命令>
<端名>.artifact_path: <产物路径>
<端名>.viewer: <预览工具>
<端名>.measure: <度量方式>
<端名>.style_convention: <风格约定>
<端名>.unit_formula: <单位换算>
```

### 2. Figma Token

```powershell
$env:FIGMA_TOKEN = 'figd_xxx'
```

### 3. CDP（只有 4 个门禁需要）

```powershell
& 'C:\Program Files\Google\Chrome\Application\chrome.exe' `
  --remote-debugging-port=9222 `
  --user-data-dir='D:\works\ymy\.probe\chrome-cdp-profile' `
  --headless=new --disable-gpu about:blank
```

## 四、22 个脚本速查

### 还原层门禁（9 个）

```powershell
# ① 元素覆盖：设计稿每个可见节点都有对应元素
verify-node-coverage.mjs --design node.json --html index.html

# ② 布局结构：flex 方向、内边距、间距、绝对定位
verify-layout-structure.mjs --design node.json --html index.html

# ③ 渐变蒙版：三段法、色标位置、蒙版方向
verify-gradient-and-mask.mjs --design node.json --html index.html

# ④ 视觉渲染：破图、溢出、同级重叠、文字裁切
verify-visual-render.mjs --design node.json --html index.html --cdp http://127.0.0.1:9222

# ⑤ 颜色字体：RGB 距离、字号、字重、行高、字体可用性
verify-color-and-typography.mjs --design node.json --html index.html --cdp http://127.0.0.1:9222

# ⑥ 动效声明：时长、缓动、动效两栏表
verify-motion.mjs --html index.html --decisions decisions.md

# ⑦ 渐变像素：截图逐像素采样
verify-gradient-pixels.mjs --design node.json --html index.html --cdp http://127.0.0.1:9222

# ⑧ 动效播放：零时长、linear、动布局属性、无限循环、无视觉变化
verify-motion-playback.mjs --design node.json --html index.html --cdp http://127.0.0.1:9222

# ⑨ 素材引用：每条 src / href 是否解析到真实文件
verify-asset-references.mjs --output-dir <产出目录>
```

### 框架层门禁（2 个）

```powershell
# 四层分层、类名前缀、重复声明块、固定高度、内联样式
verify-framework-layers.mjs --output-dir <产出目录>

# 数据标注、硬编码后端值、前端区划与枚举、必填提示、状态覆盖、资源分流
verify-data-and-resources.mjs --output-dir <产出目录> --delivery 交付说明.md
```

### 治理门禁（5 个）

```powershell
# skill 自检：条款编号、悬空引用、脚本缺失、未引用脚本、项目专有标识符
verify-skill-integrity.mjs --skill SKILL.md

# 可移植性实证：虚拟项目代入 + 标识符扫描
verify-portability.mjs [--skill SKILL.md]

# 跨版本一致性：条款漂移、脚本漂移、框架脚本泄漏
verify-version-parity.mjs --full <全站版目录> --frame <单页面版目录>

# Figma 只读审计：扫描任何写设计内容的 POST/PUT/PATCH/DELETE
verify-figma-readonly.mjs --skill-dir <skill 目录>

# 冻结校验：逐文件 SHA256 比对
verify-frozen-snapshot.mjs <冻结目录>
```

### 交付工具（6 个）

```powershell
# 一次生成 verify.md（11 个门禁）
generate-verify-md.mjs --design node.json --html index.html --output verify.md --cdp http://127.0.0.1:9222

# 依赖图（text / mermaid / json）
generate-dependency-graph.mjs --output-dir <产出目录> --format mermaid

# CSS 纪律：内联样式、!important、深层嵌套
verify-page-css-discipline.mjs --src <页面源码目录>

# 回归矩阵：多张样本的特征覆盖统计
run-regression-matrix.mjs --samples <样本目录>

# 交叉验证：多张样本 × 多个门禁
run-cross-validation.mjs --samples <样本目录> --outputs <产物目录>

# png-decoder.mjs：无独立入口，被其他脚本 import 使用
```

### 已知限制登记

产出目录可放 `known-limitations.json`，把已确认的外部限制与真实退化分开：

```json
[
 {
  "scope": "产出目录名",
  "kind": "figma-server-null-image",
  "targets": ["assets/xxx.png"],
  "evidence": "GET /v1/images/...&format=png 与 format=svg 均返回 null",
  "verifiedAt": "2026-12-08",
  "action": "记录为服务端限制，不计入退化"
 }
]
```

`verify-asset-references.mjs` 会把它分两类计数：

```text
已登记限制 → 不计入 FAIL，输出里单列
未登记缺失 → 计入 FAIL，必须修复
```

**登记不许掩盖代码缺陷**。判定方法：把该节点单独调一次 API，
返回 `null` 才算外部限制；返回正常 URL 说明是代码没取到，必须修代码。

## 五、退出码约定

```
0  PASS   全部通过
1  FAIL   有失败项
2  SKIP   门禁未执行任何比对（不算通过）
```

**SKIP 永远不计入通过率。**

## 六、典型工作流

```powershell
# 1. 拉设计稿节点数据
$env:FIGMA_TOKEN = 'figd_xxx'
# 调 Figma API 拿 node.json

# 2. 渲染
& $node "$skill\reference\render-figma-html.mjs" --design node.json --output index.html

# 3. 下载素材
& $node "$skill\reference\download-assets.mjs" `
  --requests assets/asset-requests.json `
  --output assets `
  --file-key <fileKey> `
  --design node.json `
  --scale 3

# 4. 改写素材引用（png → svg）
& $node "$skill\reference\rewrite-asset-refs.mjs" `
  --html index.html `
  --rewrite-map assets/rewrite-map.json

# 5. 跑全部门禁，生成 verify.md
& $node "$skill\scripts\generate-verify-md.mjs" `
  --design node.json `
  --html index.html `
  --output verify.md `
  --cdp http://127.0.0.1:9222
```

## 七、当前版本

```text
规则:     343 条
脚本:     22 个
门禁:     11 个（9 还原 + 2 框架）
自检:     PASS 0 / 367
实测基线: 286 张真实稿，覆盖 199 个画板名称（100%）
素材引用: 286 PASS / 0 FAIL
```
