# 贡献指南

本仓库的核心约束是：**每条规则必须有一个能机械判定的门禁**。
写了规则但没写脚本，等于没有这条规则。

本文说明新增或修改规则时的完整流程，以及必须通过的检查清单。

## 一、四种改动类型

| 类型 | 改什么 | 必须同时改什么 |
|---|---|---|
| 新增规则 | SKILL.md 加条款 | 加门禁脚本 + 写进脚本清单表 + 补实测记录 |
| 修改门禁 | 门禁脚本的判据 | 改对应条款正文 + 重跑全量回归 |
| 修缺陷 | 渲染器或门禁的代码 | 补一条规则防止复发 + 补真实反例 |
| 只改文档 | README / docs | 无 |

**只有第四类不需要跑门禁。** 前三类都必须跑完本文第三节的检查清单。

## 二、新增一条规则的完整流程

### 第 1 步：确认这条规则能机械判定

不能机械判定的规则不写。判定的标准是：

```
能写出一个脚本，输入是产物或源码，输出是 PASS / FAIL / SKIP
```

反例：「注意视觉层次」不能判定，不写。
正例：「子元素包围盒超出父容器且父级非 clipsContent」能判定，写。

### 第 2 步：在 SKILL.md 加条款

条款格式固定：

```markdown
**R-X.Y** 一句话说清要求。

```
正确：<可复制的写法>
错误：<可复制的写法>
```

理由：<为什么这样规定>

> 真实反例：<哪个样本、什么现象、根因、修正前后的数字>
```

**必填项**：

- 条款编号：接在现有编号后，不跳号、不重号
- 正误对照：`正确：` 与 `错误：` 各给可复制的代码
- 理由：说清为什么，不是复述规则
- 真实反例：必须来自实际样本，带样本名与修正前后数据

**禁止**：

- 写「注意」「适当」「合理」这类不可判定的词
- 引用不存在的条款编号
- 出现项目专有标识符（项目名、仓库名、业务术语）

### 第 3 步：写门禁脚本

放在 `scripts/` 目录，命名 `verify-<检查对象>.mjs`。

**必须遵守的四条**：

```
① 退出码：0 = PASS，1 = FAIL，2 = SKIP
② 空转必须报 SKIP：检查数为 0 时输出 SKIP 0 / 0 并退出 2，禁止报 PASS
③ 输出末行固定格式：PASS n / N 或 FAIL n / N 或 SKIP 0 / 0
④ 无第三方依赖，只用 Node 内置模块
```

**跳过必须分类计数**，不许只报一个 SKIP 总数：

```js
console.log('跳过（背景含图片，无法计算合成色）: ' + imageBackdropCount);
console.log('跳过（祖先链含渐变，无法计算合成色）: ' + gradientAncestorCount);
```

### 第 4 步：写进脚本清单表

SKILL.md 第 14 章（全站版）/ 第 13 章（单页面版）的脚本表必须加一行：

```markdown
| `verify-xxx.mjs` | R-X.Y | `--参数 <值>` | 一句话说检查什么 |
```

**漏这一步 `verify-skill-integrity.mjs` 会报 `unreferenced-script`。**

### 第 5 步：两个版本都要加

还原层规则两版都要有。框架层规则只加全站版。

加完跑跨版本门禁确认：

```bash
node skills/figma2sites/scripts/verify-version-parity.mjs \
  --full skills/figma2sites --frame skills/figma2page
```

全站版独有的条款必须匹配 `R-7.7`~`R-7.20` 或 `R-13.x` 编号范围，否则报 `fidelity-rule-missing-in-frame`。

### 第 6 步：正负双样本验证

**只证明「合规样本能通过」不够，必须证明「违规样本会被抓到」。**

```bash
# 正样本：合规产出
node verify-xxx.mjs --input 合规样本     # 期望 PASS

# 负样本：故意造违规
node verify-xxx.mjs --input 违规样本     # 期望 FAIL 且报出具体问题
```

负样本要造得具体。举例：测「可变容器写死高度」，负样本要真的写
`.list-container { height: 400px }`，不能只放一个空文件。

### 第 7 步：全量回归

新增或修改门禁后，必须跑 286 张样本的全量回归：

```bash
# 单条门禁全量
for dir in regression-outputs/*/; do
  node verify-xxx.mjs --output-dir "$dir"
done
```

**判定标准**：新门禁在 286 张样本上的 PASS / FAIL / SKIP 分布要有明确解释。
出现 FAIL 必须逐个核实是真缺陷还是门禁误判。

## 三、提交前的检查清单

逐条跑，全部通过才能提交：

```bash
# 1. 四份 skill 的条款完整性
for skill in figma2page figma2frame figma2sites figma2html; do
  node skills/$skill/scripts/verify-skill-integrity.mjs --skill skills/$skill/SKILL.md
done

# 2. 可移植性（禁止项目专有标识符）
for skill in figma2page figma2frame figma2sites figma2html; do
  node skills/$skill/scripts/verify-portability.mjs
done

# 3. 路径解析（禁止手写 file:// 前缀）
for skill in figma2page figma2frame figma2sites figma2html; do
  node skills/$skill/scripts/verify-path-resolution.mjs --skill-dir skills/$skill
done

# 4. Figma 只读（禁止写操作）
for skill in figma2page figma2frame figma2sites figma2html; do
  node skills/$skill/scripts/verify-figma-readonly.mjs --skill-dir skills/$skill
done

# 5. 跨版本一致性
node skills/figma2sites/scripts/verify-version-parity.mjs \
  --full skills/figma2sites --frame skills/figma2page
```

**五条全部 PASS 才算完成。** 任何一条 FAIL 都要修到 PASS，不许绕过。

## 四、常见返工原因

| 症状 | 原因 | 修法 |
|---|---|---|
| `duplicate-id` | 新条款编号撞了 | 查现有最大编号，往后接 |
| `dangling-reference` | 引用了不存在的条款 | 检查编号拼写，或补上被引用的条款 |
| `unreferenced-script` | 加了脚本没写进清单表 | 补表格行 |
| `missing-script` | 清单表写了但脚本不存在 | 补脚本文件或删表格行 |
| `fidelity-rule-missing-in-frame` | 还原层规则只加在全站版 | 同步到单页面版 |
| `frame-has-framework-script` | 框架脚本混进单页面版 | 从单页面版删除 |
| `shared-script-diverged` | 共享脚本两版内容不同 | 同步；只有 `generate-verify-md.mjs` 允许不同 |
| `manual-file-url` | 手写 `file:///` 前缀 | 改 `pathToFileURL(path.resolve(...))` |
| `project-specific-in-rules` | 规则正文出现项目专有标识符 | 换成占位符或通用表述 |

## 五、冻结与演进

改能力之前先冻结能力。冻结不是备份，是带 SHA256 清单的基线。

```bash
# 冻结
node skills/figma2sites/scripts/verify-frozen-snapshot.mjs <冻结目录>
```

**能力升级必须分档推进**：

```
第 1 档（像素还原）：单页 HTML，逐元素对齐设计稿
第 2 档（框架分层）：多页共享 tokens / base / components / pages
第 3 档（工程接入）：接后端字段、路由、状态管理
```

每档升级后必须重跑全量回归，确认前一档的能力未退化。
判据是「前档回归数不变」——286 张样本的门禁结果必须与冻结时一致。

## 六、已知限制的处理

确认是外部限制（不是代码缺陷）时，写 `known-limitations.json`：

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

**登记前必须核实**：把该节点单独调一次 API，返回 `null` 才算外部限制。
返回正常 URL 说明是代码没取到，必须修代码。

历史教训：9 处破图全部被当成 API 限制登记，逐个核实后发现 7 处是代码缺陷。

## 七、提交信息格式

```
<动词> <改了什么>

<为什么改，一句话>

<如果是修缺陷>
证据：<实测数据、报错原文、修正前后对比>
```

**禁止**在提交信息里写「优化」「完善」「调整」这类无信息动词。
写「修正 file URL 构造」「新增路径解析门禁」这类能看出改了什么的具体动词。
