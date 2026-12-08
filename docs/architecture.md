# 架构说明

本仓库把「Figma 设计稿落地成像素级还原 HTML」拆成**四个可独立验证的层**，
每层都有对应的机械门禁。本文说明层与层的关系、门禁的职责边界、以及为什么这样切分。

## 一、两个 skill 的分工

```
figma2page / figma2frame    单页面版
  输入：一个画板节点 JSON
  输出：一份 HTML + 一份素材目录
  规则：321 条
  门禁：9 个

figma2sites / figma2html    全站版
  输入：多个画板节点 JSON
  输出：多页 HTML + 四层框架（tokens / base / components / pages）
  规则：343 条（单页面版全部 + 22 条框架层）
  门禁：11 个（单页面版全部 + 2 个框架门禁）
```

两版共享同一套还原层规则与门禁脚本。`verify-version-parity.mjs` 守住这个共享关系，
任何一侧单独改动都会报错。

## 二、四层模型

```
① 还原层     读节点 JSON → 算样式 → 输出 HTML
             渲染器：reference/render-figma-html.mjs
             门禁：8 个还原门禁

② 框架层     分层、抽组件、命名规范、资源分流
             门禁：verify-framework-layers.mjs、verify-data-and-resources.mjs

③ 交付层     生成 verify.md、依赖图、冻结清单
             工具：generate-verify-md.mjs、generate-dependency-graph.mjs、verify-frozen-snapshot.mjs

④ 治理层     规则集自身的完整性
             门禁：verify-skill-integrity.mjs、verify-portability.mjs、
                   verify-version-parity.mjs、verify-figma-readonly.mjs
```

**依赖方向只允许向下**：

```
还原层 ← 框架层 ← 交付层 ← 治理层
```

框架层**不许反向修改**还原层的样式计算逻辑（R-13.5）。判定方法：加框架分层时，
286 张样本的还原门禁结果必须与冻结时完全一致。

## 三、11 个门禁的职责边界

### 还原层门禁（8 个，两版都有）

| 门禁 | 脚本 | 检查什么 | 不检查什么 |
|---|---|---|---|
| 元素覆盖 | `verify-node-coverage.mjs` | 设计稿每个可见节点在产物里有对应元素 | 位置是否对 |
| 布局结构 | `verify-layout-structure.mjs` | flex 方向、内边距、间距、绝对定位 | 颜色是否对 |
| 渐变蒙版 | `verify-gradient-and-mask.mjs` | 渐变类型、色标位置、蒙版方向 | 实际渲染色 |
| 视觉渲染 | `verify-visual-render.mjs` | 破图、溢出、同级重叠、文字裁切 | 色值精度 |
| 颜色字体 | `verify-color-and-typography.mjs` | RGB 距离、字号、字重、行高、字体可用性 | 布局 |
| 动效声明 | `verify-motion.mjs` | 时长区间、缓动曲线、动效两栏表 | 实际播放效果 |
| 渐变像素 | `verify-gradient-pixels.mjs` | 截图逐像素采样，比对渐变实际渲染色 | 布局与字体 |
| 动效播放 | `verify-motion-playback.mjs` | 零时长、linear 缓动、动布局属性、无限循环 | 视觉还原 |

### 框架层门禁（2 个，仅全站版）

| 门禁 | 脚本 | 检查什么 |
|---|---|---|
| 框架分层 | `verify-framework-layers.mjs` | 四层划分、层依赖方向、类名前缀、重复声明块、固定高度、内联样式 |
| 数据资源 | `verify-data-and-resources.mjs` | 数据标注、硬编码后端值、前端区划与枚举、必填提示、状态覆盖、资源分流 |

### 跨层门禁（1 个，两版都有）

| 门禁 | 脚本 | 检查什么 |
|---|---|---|
| 素材引用 | `verify-asset-references.mjs` | 每条 `src` / `href` 是否解析到真实文件 |

## 四、门禁的三种结果

```
PASS   全部比对通过
FAIL   有失败项，必须修复
SKIP   门禁未执行任何比对
```

**SKIP 永远不计入通过率**（R-8.17）。理由：门禁没执行任何比对时报 PASS，
等于用「没检查」冒充「检查通过」。

SKIP 必须分类计数并给出技术原因：

```
无渐变容器        设计稿本来就没有渐变
全部容器被遮挡    渐变被图片或上层元素盖住，无法采样
画板过高          超过 Chrome 截图能力上限（6800px）
单页产出          没有分层可比（框架分层门禁）
未声明接入数据    数据类判据无法执行
```

## 五、已知限制的登记机制

已确认的外部限制放 `known-limitations.json`，与真实退化分开：

```json
[
 {
  "scope": "产出目录名",
  "kind": "限制类型",
  "targets": ["assets/xxx.png"],
  "evidence": "实测依据",
  "verifiedAt": "核实日期",
  "action": "处理方式"
 }
]
```

门禁把缺失分两类：

```
已登记限制   → 不计入 FAIL，输出里单列
未登记缺失   → 计入 FAIL，必须修复
```

**登记不许掩盖代码缺陷**。判定方法：把该节点单独调一次 API，
返回 `null` 才算外部限制；返回正常 URL 说明是代码没取到，必须修代码。

这条规则的由来：`frame-2519-10598` 曾报 9 处破图，全部被当成 API 限制，
逐个核实后发现 7 处是代码缺陷、2 处是真限制。

## 六、四个治理门禁

| 门禁 | 守什么 | 抓什么 |
|---|---|---|
| `verify-skill-integrity.mjs` | 规则集自身完整性 | 条款编号重复、悬空引用、脚本缺失、未引用脚本、项目专有标识符混入 |
| `verify-portability.mjs` | 规则能否换项目用 | 用虚拟项目代入，扫描是否出现项目专有标识符 |
| `verify-version-parity.mjs` | 两版是否漂移 | 还原层条款缺失、单页版多出条款、共享脚本不一致、框架脚本泄漏 |
| `verify-figma-readonly.mjs` | 只读保证 | 任何写 Figma 设计内容的 POST / PUT / PATCH / DELETE |

**只读保证为什么必要**：skill 用的 token 属于真人设计师账号，
写进去的任何改动都记在该设计师名下，无法从版本作者字段区分。
所以「只读」必须是代码级约束，不能靠人工审查。

## 七、交付物结构

单页面版：

```
产出目录/
├── index.html
├── decisions.md              动效两栏表
├── known-limitations.json    可选，已登记限制
└── assets/
    ├── xxx.svg               矢量素材
    ├── xxx.png               位图素材
    └── rewrite-map.json      png → svg 改写映射
```

全站版：

```
产出目录/
├── pages/
│   ├── home.html
│   ├── detail.html
│   └── ...
├── styles/
│   ├── tokens.css            设计变量
│   ├── base.css              全局重置
│   ├── components.css        可复用组件
│   └── pages.css             单页专有
├── assets/
│   └── <page>/               按页分目录
└── verify.md                 11 个门禁结果
```

## 八、素材引用的两条硬约束

**约束 1：改写以目录实际内容为准**（R-8.14.7）

素材目录跨运行复用。上一次下载的 `.svg` 不在本次 `rewrite-map.json` 里，
只信 map 就会把 HTML 引用留在从未下载的 `.png`。

正确做法：读 map → 扫描目录补全 svg 映射 → 逐条验证目标存在 → 改写。

**约束 2：路径按页隔离**

页面移到 `pages/` 子目录后，`src="assets/x.png"` 会解析成 `pages/assets/x.png`。
正确做法：素材放 `assets/<page>/`，引用写 `../assets/<page>/x.png`。

## 九、实测基线

```
样本：286 张真实设计稿，覆盖 199 个画板名称（100%）
判定：286 × 11 门禁
```

单页面版 9 门禁分布：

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
| 素材引用 | 286 | 0 | 0 |

全站版另有 2 个门禁，286 张单页样本全部 SKIP（没有分层可比）。

## 十、为什么这样切分

**切分依据是可验证性，不是功能**。

一个门禁只测一件能机械判定的事。测布局的门禁不看颜色，测颜色的门禁不看布局。
理由是：一个门禁同时测三件事时，失败信息说不清是哪件错了，也无法单独放宽某一项的容差。

**层与层之间只通过产物交互**。还原层输出 HTML，框架层读 HTML 做检查，
治理层读规则文本做检查。这样任何一层出问题都能单独定位。

**每条规则必须有一个门禁**（R-8.6）。写了规则但没写脚本 = 该条无门禁，
等于没有这条规则。
