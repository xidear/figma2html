# 固定样本说明

三个自包含样本，用于 CI 在无 Figma token、无外网的情况下验证门禁行为。

**每个样本都覆盖不同的门禁路径。** 只有让门禁真正执行比对，
才能证明它工作；一个永远 SKIP 的门禁等于不存在。

## 一、六个样本的分工

| 样本 | 大小 | 覆盖的门禁路径 |
|---|---|---|
| `fixtures/` | 15.9 KB | 图片素材、布局、覆盖、素材引用 |
| `fixtures/gradient/` | 1.7 KB | 渐变节点、渐变像素真实采样 |
| `fixtures/mask/` | 3.1 KB | 蒙版双分支、蒙版像素采样 |
| `fixtures/motion/` | 1.7 KB | 动效声明、动效播放 |
| `fixtures/typography/` | 3.2 KB | 文字字号字重行高、纯色背景 |
| `fixtures/multipage/` | 4.3 KB | 四层框架、数据资源、依赖图 |

## 二、fixtures/（单页图片样本）

```text
fixtures/
├── frame.json              2185 字节   37×41 画板，含 1 个图片节点
├── index.html              1220 字节   对应 HTML
├── decisions.md            1174 字节   动效两栏表
└── assets/
    ├── 1047_1722.png      11232 字节   唯一引用的图片
    ├── asset-requests.json   60 字节
    └── rewrite-map.json       2 字节
```

**门禁结果**：

```text
元素覆盖    PASS 0 / 1
布局结构    PASS 0 / 1
渐变蒙版    SKIP 0 / 0   无渐变无蒙版
视觉渲染    PASS 0 / 2
颜色字体    SKIP 0 / 0   无纯色文字节点
渐变像素    SKIP 0 / 0   无渐变容器
素材引用    PASS 0 / 4   4 条引用全部解析到真实文件
```

**覆盖的能力**：图片素材下载与引用、绝对定位布局、素材引用完整性。

## 三、fixtures/gradient/（渐变样本）

```text
fixtures/gradient/
├── frame.json   1111 字节   200×200 画板
└── index.html    614 字节
```

结构：

```text
gradient:root   FRAME      200×200
└ gradient:fill RECTANGLE  160×160   GRADIENT_LINEAR 垂直
```

渐变参数：

```text
handle:  (0.5, 0) → (0.5, 1)              垂直向下
色标 0:  rgba(31, 124, 109, 1)            深青
色标 1:  rgba(217, 241, 235, 1)           浅青
```

**门禁结果**：

```text
元素覆盖    PASS 0 / 1
布局结构    PASS 0 / 1
渐变蒙版    PASS 0 / 1
视觉渲染    PASS 0 / 2
颜色字体    SKIP 0 / 0
渐变像素    PASS 0 / 9   ← 9 个采样点真实比对
素材引用    PASS 0 / 0
```

**覆盖的能力**：渐变声明正确性、渐变像素真实渲染色。

## 四、fixtures/mask/（蒙版样本）

```text
fixtures/mask/
├── frame.json   1932 字节   240×240 画板
└── index.html   1137 字节
```

结构：

```text
mask:root       FRAME      240×240
└ mask:group    GROUP      200×200
  ├ mask:shape    ELLIPSE      isMask=true  maskType=ALPHA  160×160
  └ mask:content  RECTANGLE    渐变  200×200
```

**门禁结果**：

```text
元素覆盖    PASS 0 / 3   含蒙版节点的独立标签
布局结构    PASS 0 / 1
渐变蒙版    PASS 0 / 2   渐变 + 蒙版双分支
视觉渲染    PASS 0 / 3
颜色字体    SKIP 0 / 0
渐变像素    PASS 0 / 1   蒙版区域采样
素材引用    PASS 0 / 0
```

**覆盖的能力**：蒙版节点不能被隐藏、不能被渲染成色块、必须按 maskType 裁剪。

## 五、fixtures/motion/（动效样本）

```text
fixtures/motion/
├── frame.json      671 字节   240×240 画板，含 1 个纯色矩形
├── index.html      704 字节   入场淡入 320ms ease-out
└── decisions.md    322 字节   动效两栏表
```

动效参数：

```text
@keyframes motion-fade-in   opacity 0 → 1
animation: 320ms ease-out both
单次播放，不循环
```

**门禁结果**：

```text
元素覆盖    PASS 0 / 1
布局结构    PASS 0 / 1
渐变蒙版    SKIP 0 / 0
视觉渲染    PASS 0 / 2
颜色字体    PASS 0 / 1   纯色矩形
动效声明    PASS 0 / 2   @keyframes + animation
动效播放    PASS 0 / 1   真实播放采样
素材引用    PASS 0 / 0
```

**覆盖的能力**：动效声明格式、动效两栏表、真实播放采样、零时长、linear 缓动、无限循环。

**三个违规分支已逐一验证**：

```text
animation: fade 0ms ease-out both      → animation-zero-duration
animation: fade 320ms linear both      → animation-linear-easing
animation: fade 320ms ease-out infinite → animation-infinite
```

**两栏表必须有两个固定章节**：`## 已实现的动效` 与 `## 判定不加的动效`。
缺任一个报 `motion-table-missing-section`。

## 六、fixtures/typography/（文字样本）

```text
fixtures/typography/
├── frame.json   2072 字节   320×200 画板
└── index.html   1167 字节
```

结构：

```text
type:root    FRAME      320×200
├ type:title   TEXT      20px / 600 / 行高 28px / rgba(17,17,17,1)
├ type:body    TEXT      14px / 400 / 行高 20px / rgba(102,102,102,1)
└ type:panel   RECTANGLE 纯色 rgba(31,124,109,1)
```

**门禁结果**：

```text
元素覆盖    PASS 0 / 3
布局结构    PASS 0 / 1
渐变蒙版    SKIP 0 / 0
视觉渲染    PASS 0 / 4
颜色字体    PASS 0 / 3   1 个纯色 + 2 个文字
动效声明    SKIP 0 / 0
动效播放    SKIP 0 / 0
素材引用    PASS 0 / 0
```

**覆盖的能力**：字号、字重、行高、文字色、纯色背景、字体可用性降级。

**三个违规分支已逐一验证**：

```text
font-size: 24px（设计稿 20px）      → font-size-mismatch
color: rgba(255,0,0,1)              → text-color-mismatch
background: rgba(0,0,0,1)           → color-mismatch
```

**字体缺失的处理**：本机无 `PingFang SC`，门禁判为
`font-family-missing-with-fallback` 并单列，不计入 FAIL（R-8.16.6）。
要 100% 还原需提供 web font。

## 七、fixtures/multipage/（四层框架样本）

```text
fixtures/multipage/
├── pages/
│   ├── home.html      1002 字节
│   ├── detail.html     868 字节
│   └── service.html    886 字节
└── styles/
    ├── tokens.css      242 字节   9 个设计变量
    ├── base.css        339 字节   全局重置
    ├── components.css  870 字节   6 个共享组件
    └── pages.css       126 字节   单页专有
```

三页共享的组件：

```text
.c-header         头部栏
.c-list-item      列表项（相邻项之间有分割线）
.c-tabbar         tabBar
.c-scroll-region  滚动区（flex:1 + overflow-y:auto）
.c-hero           卡片容器
.c-empty          空态
```

**门禁结果**：

```text
框架分层    PASS 0 / 8   四层划分、类名前缀、无重复声明块
数据资源    PASS 0 / 6   无硬编码后端值、有状态覆盖
素材引用    PASS 0 / 3
依赖图      PASS 所有依赖方向合法
```

依赖链：

```text
pages/*.html → styles/pages.css → components.css → base.css → tokens.css
```

**覆盖的能力**：四层划分、层依赖方向、类名前缀、重复声明块、可变容器高度、
状态覆盖、资源分流。

## 八、为什么用手工样本

真实设计稿的样本都太大：

```text
能通过渐变像素门禁的 17 个真实样本
最小的 frame-1483-12903:  json 228710 字节 + html 24486 字节
```

手工造的样本只要 1.7 KB，且同样触发真实比对。

**代价是手工样本可能漏掉真实场景的复杂性。** 所以真实稿回归仍要跑：

```text
286 张真实稿 × 11 门禁 = 3146 次判定
覆盖 199 个画板名称（100%）
```

CI 跑固定样本证明门禁没坏，本地跑真实稿证明门禁够用。两者都要。

## 九、新增样本的要求

新增 fixture 时：

```text
① 必须能让至少一个门禁从 SKIP 变成 PASS
   只触发 SKIP 的样本没有价值

② 必须配套造一个违规版本，验证门禁能 FAIL
   只证明合规样本能过，等于没证明门禁在工作

③ 总体积控制在 10 KB 以内
   超过就该考虑裁剪节点，而不是提交大文件

④ 不需要 Figma token、不连外网
   CI 环境无凭据，样本必须自包含
```

## 十、CI 里的样本使用

```text
固定样本门禁 job
  渲染 fixtures/frame.json
  元素覆盖 / 布局结构 / 渐变蒙版 / 素材引用
  元素覆盖（蒙版样本）/ 渐变蒙版（蒙版样本）    fixtures/mask
  动效声明（动效样本）                        fixtures/motion

浏览器门禁 job
  视觉渲染 / 颜色字体 / 渐变像素 / 动效播放      fixtures
  渐变像素（真实采样）                        fixtures/gradient
  视觉渲染（渐变样本）                        fixtures/gradient
  渐变像素（蒙版样本）                        fixtures/mask
  动效播放（动效样本）                        fixtures/motion
  颜色字体（动效样本）                        fixtures/motion
  颜色字体（文字样本）                        fixtures/typography

框架层门禁 job
  框架分层 / 数据资源 / 素材引用 / 依赖图        fixtures/multipage
```
