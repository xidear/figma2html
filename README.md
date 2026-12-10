# Figma2HTML

[![gates](https://github.com/xidear/figma2html/actions/workflows/gates.yml/badge.svg)](https://github.com/xidear/figma2html/actions/workflows/gates.yml)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

把 Figma 设计稿落地成**像素级还原**的 HTML/CSS 的通用规则集与可执行门禁。

不是又一个「设计稿转代码」的模板生成器。它解决的是同一个问题的另一面：
**生成出来的代码，怎么证明它真的和设计稿一样？**

文档：

- [架构说明](docs/architecture.md) — 四层模型与门禁职责边界
- [门禁参考](docs/gates.md) — 24 个脚本的参数、输出格式与退出码
- [贡献指南](docs/contributing.md) — 新增规则的完整流程与提交前检查清单
- [固定样本说明](fixtures/README.md) — 五个样本各覆盖哪些门禁路径
- [回归记录](docs/regression/README.md) — 286 张真实稿的扫描结果与复现方法
- [与轻量方案的对比](docs/comparison.md) — 74.9 倍体积换来什么，含四方实测数据

## 两个版本

每个版本有两个等价名字，任选其一调用。

| 定位 | 名字 | 规则 | 脚本 | 产出 |
|---|---|---|---|---|
| **单页面**（不带框架思维） | `figma2page` | 322 条 | 19 个 | 一个画板 → 一份 HTML + 一份素材目录 |
| **全站**（带框架思维） | `figma2sites` | 344 条 | 24 个 | 多页 + 四层框架（tokens / base / components / pages） |

**怎么选**：只转一个画板、不需要共享组件与全局 CSS → `figma2page`。
要把整个设计稿的几十个页面一起转、需要统一头部 / tabBar / 金刚区 / 全局样式 → `figma2sites`。

两个版本共享同一套还原层规则与 9 类还原门禁。全站版额外包含框架分层、
数据与资源分流、依赖图、像素级回归 4 类规则与 2 个框架门禁。

`figma2page` 与 `figma2sites` 是两套独立规则集，各自对应一种产出形态。
保留两个名字只为方便记忆与调用，规则与门禁逐字一致。

## 核心主张

> **没有门禁的「还原」只是自我感觉良好。**

本规则集把「还原」拆成 8 类**机械可核验**的断言，每一类都有配套脚本，
能对任意设计稿跑出 `PASS / FAIL / SKIP` 与具体失败项。

| 门禁 | 条款 | 检查内容 |
|---|---|---|
| 元素覆盖 | R-8.12 | 设计稿每个可见节点在产物里都有对应元素 |
| 布局结构 | R-8.13 | flex 方向、内边距、间距、绝对定位与设计一致 |
| 渐变蒙版 | R-8.11 | 渐变三段法、色标位置、蒙版类型与方向 |
| 视觉渲染 | R-8.14 | 破图、溢出、同级重叠、文字裁切 |
| 颜色字体 | R-8.16 | 纯色/文字色 RGB 距离、字号、字重、行高、字体可用性 |
| 动效声明 | R-6.9 | 时长区间、缓动曲线、动效两栏表 |
| 渐变像素 | R-8.18 | 截图逐像素采样，比对渐变实际渲染色 |
| 动效播放 | R-8.19 | 零时长、linear 缓动、动布局属性、无限循环、无视觉变化 |
| 素材引用 | R-8.14.7 | 每条 src / href 是否解析到真实文件 |

层与层的关系、每个门禁的职责边界、为什么这样切分，见 [架构说明](docs/architecture.md)。

## 实测基线

```text
样本：286 张真实设计稿，覆盖 199 个画板名称（100%）
判定：286 × 11 门禁
结果：2191 PASS，1 FAIL，668 SKIP，0 ERR
```

各门禁分布：

| 门禁 | PASS | FAIL | SKIP |
|---|---|---|---|
| 元素覆盖 | 285 | 0 | 1 |
| 布局结构 | 286 | 0 | 0 |
| 渐变蒙版 | 233 | 0 | 53 |
| 视觉渲染 | 285 | 1 | 0 |
| 颜色字体 | 237 | 0 | 49 |
| 动效声明 | 286 | 0 | 0 |
| 渐变像素 | 17 | 0 | 269 |
| 动效播放 | 286 | 0 | 0 |
| 框架分层 | 0 | 0 | 286 |
| 数据资源 | 276 | 0 | 10 |
| 素材引用 | 286 | 0 | 0 |

**唯一的 FAIL** 是 `frame-2519-10598`：Figma 服务端对 2 个布尔运算节点
（`2519:11028`、`2519:11034`）返回 `images[id] = null`。
两种格式都试过，PNG 与 SVG 全部为 `null`，其 4 个祖先节点也全部为 `null`。
这是服务端限制，不是规则或代码缺陷。

**SKIP 都有明确技术原因，不是漏检**：

```text
框架分层 286 张全部 SKIP    样本是单页产出，没有分层可比（R-7.19 判据为多页面强制）
渐变像素 269 张 SKIP        渐变被图片或上层元素覆盖，无法采样
渐变蒙版 53 张 SKIP         无渐变节点，或渐变已随矢量转为 SVG
颜色字体 49 张 SKIP         无纯色或文字节点
元素覆盖 1 张 SKIP          全部节点都是布尔运算操作数，由父节点整体导出
数据资源 10 张 SKIP         含设计稿示例值但未声明接入数据（R-7.13 口径）
```

## 关键发现

本规则集里每一条「真实反例」都来自实际踩过的坑。举几个：

**蒙版方向反了**：CSS `linear-gradient` 的 0% 在渐变线**反向端**。
从 Figma handle 算出的角度必须 `+ 180`，否则遮罩整体反向。
实测：仙鹤图被遮没、标题反被树影压住。

**亚像素描边被取整**：CSS 写 `border-bottom: 0.5px`，
浏览器 `computedStyle.borderBottomWidth` 返回 `1px`，2 倍屏下就是 2 个物理像素。
唯一可行写法是 `height: 1px` + `transform: scaleY(0.5)`。
逐像素实测：

| 写法 | 实际物理像素 |
|---|---|
| `border-bottom: 0.5px` | 2 |
| `height: 0.5px` 绝对定位 | 0（被丢弃） |
| `height: 1px` + `scaleY(0.5)` | **1** |

**布尔运算被当普通矩形**：`BOOLEAN_OPERATION` 的子节点是运算操作数，
不是独立可见元素。整节点必须导出为图片，否则图标渲染成纯黑方块。

**字体回退栈是硬编码**：`font-family: '设计稿字体', -apple-system, "某中文字体", Arial, sans-serif`
把某个平台的字体偏好写进了产物。
正确写法只有两段：`'设计稿字体', sans-serif`，通用族由字体名推导。

**蒙版按外接矩形判定而非形状**：门禁采样渐变像素时，若只按蒙版外接矩形判断
「这个点在不在可见区」，椭圆蒙版会把矩形四角也算进去。
实测 `frame-1405-4107` 的 `1405:4441` 被椭圆蒙版裁成拱形，
`(94%, 6%)` 与 `(94%, 50%)` 两点按矩形判定为「蒙版内」，
期望 `rgba(221,240,242,1)`、实际 `rgba(255,255,255,1)`，距离 39 → 误报 2 个 FAIL。
改用椭圆方程后这两点方程值为 **1.025 / 1.242**（> 1，在椭圆外），正确跳过。
修正后全量 5 个同类误报全部消除，而门禁 PASS 数仍是 17，覆盖没有下降。

**改一处漏一处**：同一套规则拆成两个 skill 后，一处修复容易只落在一个 skill 里。
实测发生过两次：字体判据改成两段式后单页面版没跟上；
渐变蒙版形状判定加上后单页面版也没跟上。
现在有 `verify-version-parity.mjs` 守着，条款漂移与脚本漂移都会报错。

## 目录结构

两个目录，各对应一种产出形态。

```
skills/
├── figma2page/                单页面版（322 条规则，19 个脚本）
│   ├── SKILL.md
│   ├── USAGE.md
│   ├── scripts/
│   │   ├── verify-node-coverage.mjs
│   │   ├── verify-layout-structure.mjs
│   │   ├── verify-gradient-and-mask.mjs
│   │   ├── verify-visual-render.mjs
│   │   ├── verify-color-and-typography.mjs
│   │   ├── verify-motion.mjs
│   │   ├── verify-gradient-pixels.mjs
│   │   ├── verify-motion-playback.mjs
│   │   ├── verify-asset-references.mjs
│   │   ├── verify-page-css-discipline.mjs
│   │   ├── verify-skill-integrity.mjs
│   │   ├── verify-portability.mjs
│   │   ├── verify-path-resolution.mjs
│   │   ├── verify-figma-readonly.mjs
│   │   ├── run-regression-matrix.mjs
│   │   ├── run-regression-sweep.mjs
│   │   ├── run-cross-validation.mjs
│   │   ├── generate-verify-md.mjs
│   │   └── png-decoder.mjs
│   └── reference/
│       ├── render-figma-html.mjs
│       ├── download-assets.mjs
│       └── rewrite-asset-refs.mjs
│
└── figma2sites/               全站版（344 条规则，24 个脚本）
    ├── SKILL.md
    ├── USAGE.md
    ├── scripts/               单页面版全部 19 个，另加 5 个框架层
    │   ├── verify-framework-layers.mjs      四层分层 / 类名前缀 / 重复声明块
    │   ├── verify-data-and-resources.mjs    数据标注 / 资源分流 / 状态覆盖
    │   ├── generate-dependency-graph.mjs    依赖图（text / mermaid / json）
    │   ├── verify-frozen-snapshot.mjs       冻结基线 SHA256 校验
    │   ├── verify-version-parity.mjs        跨版本条款与脚本漂移检查
    │   └── （其余 19 个与单页面版相同）
    └── reference/
        ├── render-figma-html.mjs
        ├── download-assets.mjs
        └── rewrite-asset-refs.mjs
```

## 使用方式

### 1. 作为 AI 编码助手的规则集

把 `skills/figma2page/` 或 `skills/figma2sites/` 放进你的 skill 目录（Cursor / Claude Code / DSH 等），
在项目根目录建 `.figma-project.yaml` 填入 7 个变量：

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

规则正文不含任何项目专有值，换项目只需换这个文件。

### 2. 作为门禁直接跑

```bash
node scripts/verify-node-coverage.mjs --design node.json --html index.html
node scripts/verify-visual-render.mjs --design node.json --html index.html --cdp http://127.0.0.1:9222
node scripts/verify-color-and-typography.mjs --design node.json --html index.html --cdp http://127.0.0.1:9222
```

退出码：`0` = PASS，`1` = FAIL，`2` = SKIP（门禁未执行任何比对，不算通过）。

### 3. 自检

```bash
node scripts/verify-skill-integrity.mjs --skill SKILL.md
node scripts/verify-portability.mjs
```

`verify-portability.mjs` 会做一次虚拟项目代入测试：
把规则集原样用于一个虚构项目，扫描是否出现任何项目专有标识符。

## 持续集成

每次推送与拉取请求跑 5 个 job，覆盖全部 24 个脚本：

| Job | 内容 |
|---|---|
| 规则集完整性 | 4 个 skill 各跑一遍条款检查与可移植性 |
| Figma 只读审计 | 4 个 skill 各扫一遍写操作 |
| 跨版本一致性 | 单页版与全站版条款对齐 |
| 固定样本门禁 | 渲染 fixture 后跑覆盖、布局、渐变蒙版、素材引用 |
| 浏览器门禁 | 启动 headless Chrome 后跑视觉、颜色、渐变像素、动效播放 |

浏览器 job 启动 Chrome 后轮询 CDP 端点，就绪再跑门禁：

```bash
google-chrome --headless=new --disable-gpu --no-sandbox \
  --remote-debugging-port=9222 --user-data-dir=/tmp/chrome-profile about:blank &

for attempt in $(seq 1 30); do
  if curl -sf http://127.0.0.1:9222/json/version > /dev/null; then
    echo "CDP 就绪（第 ${attempt} 次探测）"
    exit 0
  fi
  sleep 1
done
echo "CDP 启动超时"
exit 1
```

退出码由 `run-gate-allowing-skip.sh` 统一处理：0 与 2 算通过，其他算失败。
**SKIP 不算失败，但真实 FAIL 必须中断构建。**

## 框架级分层

多页面产出时，规则要求按四层组织，不许各页各自建组件：

```
① tokens     设计变量：颜色、字号、字重、行高、圆角、间距、阴影、时长
② base       全局重置、盒模型、字体栈、滚动条、安全区变量
③ components 可复用组件：头部、tabBar、列表项、轮播、金刚区、弹窗、空态
④ pages      单页专有：仅属于该页的布局与样式
```

判据是**可机械核验的**：抽取前统计该样式块在全部页面里的出现次数，次数 ≥2 才抽。

命名前缀固定：`.g-` 全局、`.c-` 组件、`.p-<页面名>-` 单页。
禁止无前缀裸类名，禁止用页面名给组件类命名（`.home-header` 说明头部被复制了，而不是被复用）。

## 已知限制

**1. Figma 服务端导出限制**

个别区域的节点，Figma API 返回 `{"err": null, "images": {"<id>": null}}`，HTTP 状态是 200。

实测 `frame-2519-10598` 的 **2 个节点**取不到图片：

```text
2519:11028  BOOLEAN_OPERATION "Union"  5x10
2519:11034  BOOLEAN_OPERATION "Union"  5x10
```

两种格式都试过，全部返回 `null`：

```text
GET /v1/images/{key}?ids=2519:11028,2519:11034&format=png   → null / null
GET /v1/images/{key}?ids=2519:11028,2519:11034&format=svg   → null / null
```

其 4 个祖先节点也全部为 `null`：`2519:11027`、`2519:11033`、`2519:11026`、`2519:11032`。

这是服务端区域限制，与代码无关。门禁如实报 FAIL，不掩盖。

> 该样本曾报 9 处破图。其中 **7 处是代码缺陷**，已由 R-8.14.7 修复：
> 素材目录跨运行复用，旧批次下载的 `.svg` 不在当次 `rewrite-map.json` 里，
> HTML 引用停在从未下载过的 `.png`。修正后破图从 9 降到 2。

**2. 字体缺失**

设计稿常用 macOS 专有字体（`PingFang SC`、`DINPro`、`Songti SC`、`SimHei` 等）。
在没有这些字体的机器上，产物按 R-8.16.7 降级到通用字体族，
字体门禁判为 `font-family-missing-with-fallback`，不算缺陷。
要 100% 还原必须提供 web font。

**3. 截图高度上限**

Chrome 单次截图在高 DPR 下有时限。实测 6784px 可在 729ms 内完成，
7958px 即使 `readyState=complete` 也会在 180s 超时。
渐变像素门禁对超过 6800px 的画板主动跳过并计入 SKIP。

**4. 蒙版形状判定**

椭圆蒙版按椭圆方程精确判定，矩形按外接矩形。
其他形状（`STAR`、`REGULAR_POLYGON` 等）按外接矩形处理，
输出里会标注「蒙版形状未实现精确判定」。

## 设计哲学

1. **规则必须可机械核验**。写「要注意对齐」没用，写「溢出检测：子元素包围盒超出父容器且父级非 clipsContent」才有用。
2. **SKIP 不算通过**。门禁没执行任何比对时报 SKIP 并退出码 2，不许报 PASS。
3. **不许为了让数字好看而放宽判据**。曾经为了让渐变像素门禁 PASS 数变多而放宽跳过条件，
   结果只增加了误判风险，没有任何真实覆盖。
4. **改能力之前先冻结能力**。冻结不是备份，是带 SHA256 清单的基线。
5. **前档回归数必须不变**。加框架分层后，286 张样本的 11 门禁结果必须与冻结时一致。

## 许可

MIT
