# 门禁参考

23 个脚本的完整参数、输出格式与退出码。全部脚本用 Node.js 运行，无第三方依赖。

## 退出码约定

```
0   PASS   全部比对通过
1   FAIL   有失败项，必须修复
2   SKIP   门禁未执行任何比对
```

**SKIP 永远不计入通过率**（R-8.17）。CI 里 SKIP 视为通过，FAIL 中断构建。

---

## 一、还原层门禁

### verify-node-coverage.mjs

覆盖条款：R-8.12、R-8.12.1～3、R-4.7、R-11.5

```bash
node verify-node-coverage.mjs --design node.json --html index.html [--verbose]
```

检查设计稿每个可见节点在产物里都有对应元素。

```text
=== 元素覆盖门禁（R-11.5 / R-4.7）===
设计稿总节点: 561（含根）
应渲染节点: 245
产物输出标签: 246
设计稿隐藏节点: 256（按 R-4.3 不应可见）
布尔运算操作数: 59（按 R-4.11.6 由父节点整体导出）
隐藏节点输出但不可见: 0（合规：标签在但 display:none）

=== 分类统计 ===
  缺失-文字节点:   0
  缺失-蒙版节点:   0
  缺失-容器节点:   0

PASS 0 / 245
```

**跳过条件**：设计稿全部节点都是布尔运算操作数时输出 `SKIP 0 / 0`。

---

### verify-layout-structure.mjs

覆盖条款：R-8.13、R-8.13.1～3、R-5.1、R-5.3、R-5.4、R-5.8

```bash
node verify-layout-structure.mjs --design node.json --html index.html [--absolute-ratio 0.75]
```

检查 flex 方向、内边距、间距、绝对定位与设计稿一致。

`--absolute-ratio`：绝对定位节点占比超过该值时提示「布局可能整体退化为绝对定位」。

---

### verify-gradient-and-mask.mjs

覆盖条款：R-8.11、R-4.8、R-4.9.1、R-4.11.2

```bash
node verify-gradient-and-mask.mjs --design node.json --html index.html
```

检查渐变类型、色标位置、蒙版方向。

**跳过条件**（四类，各自计数）：

```text
① 已转图片，渐变由图片承载
② isMask 节点，蒙版不渲染自身外观
③ 布尔运算操作数，由父节点整体导出
④ 祖先 visible=false，设计稿本就不显示
```

---

### verify-visual-render.mjs

覆盖条款：R-8.14、R-8.14.1～7

```bash
node verify-visual-render.mjs --design node.json --html index.html --cdp http://127.0.0.1:9222
```

检查破图、溢出、同级重叠、文字裁切。

```text
=== 视觉渲染门禁（R-8.14）===
设计稿本身重叠的兄弟对: 18
可见节点: 134 / 136

=== 统计 ===
根节点尺寸: 实际 375x812，设计 375x812
破图（严重）: 0
破图（节点 < 3px）: 0
溢出（非设计预期）: 0
溢出（设计稿本身裁切，已排除）: 5
同级重叠（设计稿无此重叠）: 0
同级重叠（设计稿本身重叠，已排除）: 15
文字被裁切（非设计预期）: 0
文字被裁切（设计稿要求 ENDING，已排除）: 0

PASS 0 / 134
```

**需要 CDP。**

---

### verify-color-and-typography.mjs

覆盖条款：R-8.16、R-8.16.1～7

```bash
node verify-color-and-typography.mjs --design node.json --html index.html --cdp http://127.0.0.1:9222 \
  [--color-tolerance 3] [--size-tolerance 1]
```

检查纯色与文字色 RGB 距离、字号、字重、行高、字体可用性。

**字体判定的两段式口径**（R-8.16.7）：

```text
font-family 只允许两段：设计稿声明的字体 + 一个通用字体族
有通用族兜底 → font-family-missing-with-fallback（环境限制，不算缺陷）
无通用族兜底 → font-family-unavailable（缺陷，必须补）
```

**需要 CDP。**

---

### verify-motion.mjs

覆盖条款：R-6.9

```bash
node verify-motion.mjs --html index.html [--decisions decisions.md] [--design node.json]
```

检查动效时长区间、缓动曲线、动效两栏表。

`--decisions` 指向动效两栏表（判定加 / 判定不加）。

---

### verify-gradient-pixels.mjs

覆盖条款：R-8.18、R-8.18.1～14

```bash
node verify-gradient-pixels.mjs --design node.json --html index.html --cdp http://127.0.0.1:9222 \
  [--tolerance 12] [--samples 9]
```

截图逐像素采样，比对渐变实际渲染色。

```text
=== 渐变像素门禁（R-8.18）===
渐变容器: 2
跳过（背景含图片，无法计算合成色）: 0
跳过（祖先链含渐变，无法计算合成色）: 0
采样点数: 4（每节点 3x3 网格）
被遮挡跳过: 2（上层元素覆盖，无法采样）
被图片覆盖跳过: 12（采样点落在图片上）
颜色容差: 12  透明度容差: 0.1
```

**蒙版形状判定**（R-8.18.14）：

```text
矩形蒙版 → 按外接矩形
椭圆蒙版 → ((x-cx)/rx)² + ((y-cy)/ry)² ≤ 1
其他形状 → 按外接矩形，输出里标注「未实现精确判定」
```

**需要 CDP。**

---

### verify-motion-playback.mjs

覆盖条款：R-8.19、R-8.19.1～5

```bash
node verify-motion-playback.mjs --design node.json --html index.html --cdp http://127.0.0.1:9222
```

检查零时长、linear 缓动、动布局属性、无限循环、无视觉变化。

**需要 CDP。**

---

## 二、框架层门禁

### verify-framework-layers.mjs

覆盖条款：R-7.7、R-7.8、R-7.8.1、R-7.9、R-7.11、R-7.17、R-7.19

```bash
node verify-framework-layers.mjs --output-dir 产出目录 [--verbose]
```

检查七类问题：

```text
① layer-dependency-reversed          层依赖反向（tokens/components 引用 pages）
② bare-class-name                    无前缀裸类名（.box / .title / .item 等）
③ component-named-by-page            用页面名给组件类命名（.home-header）
④ repeated-structure-not-extracted   重复结构未抽取（同一结构 ≥2 页但无 components 层）
⑤ duplicated-style-block             相同声明块出现 ≥2 次（R-7.8.1 口径）
⑥ fixed-height-on-variable-container 可变容器写死高度（.list-container { height: 400px }）
⑦ large-inline-style                 大块内联样式（>512 字节且占页面 >20%）
```

**跳过条件**：单页产出（页面数 = 1）输出 `SKIP 0 / 0`。

---

### verify-data-and-resources.mjs

覆盖条款：R-7.13、R-7.14、R-7.15、R-7.16、R-7.20

```bash
node verify-data-and-resources.mjs --output-dir 产出目录 [--delivery 交付说明.md] [--verbose]
```

检查九类问题：

```text
① no-data-annotation              已声明接入数据但无 data-field 标注
② hardcoded-backend-data          已标注但仍有硬编码区划 / 距离 / 分页
③ frontend-region-data            前端内置行政区划数组
④ enum-values-in-frontend         前端比较 ≥3 个枚举字面量
⑤ missing-required-hint           有输入控件但无必填标记或无 form 容器
⑥ missing-state-registration      有交互元素但缺错误态 / 加载态 / 空态
⑦ missing-design-gap-section      交付说明缺「设计疏漏清单」一节
⑧ remote-image-without-lazy       远程图片无 loading="lazy"
⑨ low-resolution-raster           大尺寸位图文件过小（字节/像素 < 0.02）
```

**跳过条件**：页面既无 `data-field` / `data-placeholder`，也无 `fetch(` / `axios.` / `request(` / `$api.` 时，
数据类判据输出 `SKIP 0 / 0`。

---

## 三、跨层门禁

### verify-asset-references.mjs

覆盖条款：R-8.14.7、R-8.14.8

```bash
node verify-asset-references.mjs --output-dir 产出目录 [--verbose]
```

检查每条 `src` / `href` 是否解析到真实文件。

```text
=== 素材引用完整性门禁（R-8.14.7）===
产出目录: D:\...\frame-2519-10598
HTML 文件: 1

=== 引用统计 ===
  引用总数:       19
  本地引用:       19
  远程引用:       0
  data URI:       0
  缺失目标文件:   2
  已登记限制:     2
  未登记缺失:     0

=== 已登记限制 ===
  [figma-server-null-image] frame-2519-10598
      assets/2519_11028.png, assets/2519_11034.png

结论：全部本地引用可解析，2 处缺失已登记为已知限制。

PASS 0 / 19
```

**已知限制登记**：产出目录放 `known-limitations.json`：

```json
[
 {
  "scope": "frame-2519-10598",
  "kind": "figma-server-null-image",
  "targets": ["assets/2519_11028.png", "assets/2519_11034.png"],
  "evidence": "GET /v1/images/...&format=png 与 format=svg 均返回 null",
  "verifiedAt": "2026-12-08",
  "action": "记录为服务端限制，不计入退化"
 }
]
```

**跳过条件**：产出目录无 HTML 文件时输出 `SKIP 0 / 0`。

---

## 四、治理门禁

### verify-skill-integrity.mjs

覆盖条款：R-9.8.3、R-12.7

```bash
node verify-skill-integrity.mjs --skill SKILL.md
```

检查五类问题：

```text
duplicate-id              条款编号重复
dangling-reference        引用了不存在的条款
missing-script            文档引用的脚本不存在
unreferenced-script       脚本存在但文档未引用
project-specific-in-rules 规则正文出现项目专有标识符
```

```text
=== Skill 自检（R-9.8.3 / R-12.7）===
文件: SKILL.md
字节: 89941
定义条款: 343
被引用条款: 118
引用脚本: 22

PASS 0 / 367
```

---

### verify-portability.mjs

覆盖条款：R-0.1、R-0.2

```bash
node verify-portability.mjs [--skill SKILL.md]
```

用虚拟项目（`acme-bank-app`）代入规则集，扫描是否出现项目专有标识符。

```text
=== 可移植性实证：虚构项目代入测试 ===
  {PROJECT}    出现 8 次  虚拟值=acme-bank-app
  {RUNTIME}    出现 3 次  虚拟值=h5
  {BUILD}      出现 2 次  虚拟值=pnpm build:mobile
  ...
=== 结论 ===
PASS：规则正文不含任何项目专有标识符。
```

---

### verify-version-parity.mjs

覆盖条款：R-13.6

```bash
node verify-version-parity.mjs --full figma2sites目录 --frame figma2page目录
```

检查四类漂移：

```text
① fidelity-rule-missing-in-frame   单页版缺少还原层条款
② frame-has-extra-rule             单页版多出完整版没有的条款
③ shared-script-diverged           共享脚本内容不一致
④ frame-has-framework-script       单页版混入了框架层脚本
```

```text
=== 跨版本一致性门禁 ===
=== 条款 ===
  完整版: 341 条
  单页版: 319 条
  完整版独有: 22 条（应全部为框架层）
  单页版独有: 0 条（应为 0）

=== 脚本 ===
  完整版: 23 个
  单页版: 18 个
  共享: 18 个
  共享但内容不同: 1 个（generate-verify-md.mjs）
  完整版独有: 5 个

PASS 0 / 7
```

**条款计数口径**：本门禁只统计**两段以上**编号（`R-7.7`、`R-8.14.7`），
所以数字比 `verify-skill-integrity` 少 2 条 —— 后者把顶层编号（`R-0`、`R-11`）也算进去。

两个数字都对，只是统计范围不同。跨版本比较用两段以上的口径，
因为顶层编号条款在两版里必然一致，不需要逐条比对。

**允许的差异白名单**：只有 `generate-verify-md.mjs` 允许不同（门禁数量不同）。

---

### verify-figma-readonly.mjs

覆盖条款：R-13.7

```bash
node verify-figma-readonly.mjs --skill-dir skill目录
```

扫描任何写 Figma 设计内容的调用。

```text
允许：GET /v1/files/{key}/nodes
允许：GET /v1/images/{key}
允许：GET /v1/files/{key}/images
允许：GET <S3 预签名 URL>
允许：POST /v1/oauth/mcp/register

禁止：POST/PUT/PATCH/DELETE 目标是 Figma 文件或节点接口
禁止：use_figma 及任何 Figma 插件执行接口
```

---

### verify-frozen-snapshot.mjs

覆盖条款：R-13.1、R-13.2

```bash
node verify-frozen-snapshot.mjs 冻结目录
```

逐文件 SHA256 比对冻结清单。

---

## 五、交付工具

### generate-verify-md.mjs

覆盖条款：R-12.8

```bash
node generate-verify-md.mjs --design node.json --html index.html [--output verify.md] \
  [--project-config .figma-project.yaml] [--profiles 画像目录] [--cdp endpoint] [--task 名称]
```

一次跑全部门禁，生成 verify.md。

```text
=== verify.md 生成（R-12.8）===
输出: verify.md
画板: 226:1535 375x844

  元素覆盖       PASS  PASS 0 / 245
  布局结构       PASS  PASS 0 / 47
  渐变蒙版       PASS  PASS 0 / 9
  视觉渲染       PASS  PASS 0 / 233
  颜色字体       PASS  PASS 0 / 45
  动效声明       PASS  PASS 0 / 42
  渐变像素       SKIP  SKIP 0 / 0
  动效播放       PASS  PASS 0 / 1
  框架分层       SKIP  SKIP 0 / 0
  数据资源       PASS  PASS 0 / 6
  素材引用       PASS  PASS 0 / 48

门禁通过: 9 / 9（另有 2 个跳过，不计入分母，见 R-8.17.2）
```

---

### generate-dependency-graph.mjs

覆盖条款：R-7.18、R-7.18.1

```bash
node generate-dependency-graph.mjs --output-dir 产出目录 [--format text|mermaid|json]
```

三种格式：

```text
text     人读：按层列出字节数、引用谁、被谁引用、是否叶子
mermaid  贴文档：graph TD + 节点 + 边
json     机器读：nodes[] + violations[] + leaves[] + isolated[]
```

---

### run-regression-matrix.mjs

覆盖条款：R-9.5

```bash
node run-regression-matrix.mjs --samples 样本目录
```

统计多张样本的结构特征覆盖。

---

### run-cross-validation.mjs

覆盖条款：R-9.5

```bash
node run-cross-validation.mjs --samples 样本目录 --outputs 产物目录 [--scripts 脚本目录]
```

多张样本 × 多个门禁的交叉验证。

---

### verify-page-css-discipline.mjs

覆盖条款：R-14.4、R-14.5

```bash
node verify-page-css-discipline.mjs --src 页面源码目录
```

检查内联样式、`!important`、深层嵌套。

---

### png-decoder.mjs

无独立入口，被其他脚本 import 使用。解析 PNG 为像素数组。

---

## 六、CI 与本地回归的分工

CI 分 5 个 job，覆盖全部 23 个脚本：

| Job | 跑什么 | 数量 |
|---|---|---|
| 规则集完整性 | `verify-skill-integrity` + `verify-portability`，4 个 skill 各一遍 | 8 |
| Figma 只读审计 | `verify-figma-readonly`，4 个 skill 各一遍 | 4 |
| 跨版本一致性 | `verify-version-parity` | 1 |
| 固定样本门禁 | 渲染 fixture 后跑 `verify-node-coverage`、`verify-layout-structure`、`verify-gradient-and-mask`、`verify-asset-references` | 4 |
| 浏览器门禁 | 启动 headless Chrome 后跑 `verify-visual-render`、`verify-color-and-typography`、`verify-gradient-pixels`、`verify-motion-playback` | 4 |

浏览器 job 的步骤：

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

**SKIP 处理**：`run-gate-allowing-skip.sh` 把退出码 0 与 2 都当通过，
其他退出码当失败。逻辑集中在一个文件里，避免每个步骤各写一套。

本地回归跑同一套脚本，额外可跑多张样本的批量回归：

```text
verify-gradient-pixels    需要 CDP
verify-motion-playback    需要 CDP
```

**CI 与本地用同一份脚本，不维护两套判定逻辑。**

## 七、路径解析的硬要求

4 个浏览器门禁都用 `pathToFileURL(path.resolve(htmlPath)).href` 构造导航 URL。

```
正确：file:///D:/works/.../fixtures/index.html
错误：file:///fixtures/index.html        ← 相对路径直接拼前缀，指向文件系统根
```

**不要用字符串拼接构造 file URL。** 相对路径、Windows 盘符、UNC 路径三种情况都会出错。

> 真实反例：4 个门禁原先写 `'file:///' + htmlPath.replace(/\\/g, '/')`。
> 本地传绝对路径时正常，CI 传相对路径 `fixtures/index.html` 时
> 得到 `file:///fixtures/index.html`，页面永远加载不出来，
> 轮询 20 秒后报 `页面求值失败（超时） 最后一次 probe="waiting"`。
