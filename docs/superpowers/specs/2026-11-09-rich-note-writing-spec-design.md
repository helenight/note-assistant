# 新版笔记写作规范设计（study_notes_v2 / rich cards）

日期：2026-11-09  
状态：设计待评审  
适用范围：`study_notes_v1` 生成路线、笔记卡片渲染与导出

## 1. 背景与目标

`lecture-study-notes` skill 的目标是：把已校对课堂转写整理成一份可直接复习、自测和打印的完整学习包——原子笔记、Cornell 式线索栏、总结、对比表、常见混淆、考试型题、间隔复习计划和覆盖审计，并且所有课堂结论只来自转写。

App 当前的 `study_notes_v1` 已经复用了这套目标，但写作规范仍停留在“紧凑纯文字卡”：

- 正文 250–700 字，超出由 `card-length.cjs` 自动切进 `expandedDetails`；
- `sections` 只允许 `bullets/steps/paragraph`；
- 对比表被明确规定只能放 `expandedDetails`，正文看不到；
- 每课固定 4 组对比表；
- 详情页把术语、例子、易混、线索、自测全部塞进一个“展开完整解释、步骤与例子”折叠区。

结果是：数据里其实有表格和箭头，但用户打开知识卡看到的仍是纯文字。新版规范要把卡片恢复成 skill 的完整学习卡，并让表格、箭头流程成为正文的一等公民。

这与旧版“复习摘要页是完整学习包、详细笔记页保持紧凑”的决定相反。本设计明确以新版为准：**详细笔记页承载完整卡片；复习摘要页只保留全课级内容，不重复每张卡的术语/例子/易混/线索/自测**。页面归属见 5.7。

### 目标

1. 打开每张知识卡就能看到正文、表格、箭头流程、关键术语、例子、易混点；回忆线索在宽屏以侧栏呈现，自测答案折叠。
2. 视觉块按内容触发，不按模板硬凑。
3. 规范与 skill 的卡片解剖一致：core + sections + terms + example + confusion + cues + questions + links + sources + doubts。
4. 复习包继续提供本课导航、总结、横向对比、常见混淆、考试型题、复习计划和覆盖审计。
5. 考前复习页复刻 `细胞生物学期中复习.html` 的体验：六种题型、隐藏答案自测、只看 ★★★、进度条、粘性目录、打印/存 PDF，并同时支持课程级和课次级。
6. 旧笔记不静默改写；新规范只作用于新生成或用户主动重新生成的笔记。

### 非目标

- 不引入外部知识、联网搜索或教材扩写。
- 不生成课程图片、示意图或 AI 绘图；图片仍来自用户资料。
- 不新增“重新生成/清理/迁移”按钮；仍走现有生成流程。
- 不改变笔记模型 `deepseek-v4.1-flash-1017`。
- 不把每张卡变成无边界的长文；仍然是一卡一主题。

### 反目标

- 为了凑表格而编造对比关系。
- 为了凑箭头而把并列内容写成假流程。
- 为了让卡片“看起来丰富”而重复正文、堆砌小标题。
- 把表格/流程切进折叠区，导致用户仍然看不到。

## 2. 约束

- 只使用本次 payload 中已确认的课堂转写，以及用户已选定并已处理的课件/教材片段。
- 课件/教材只用于核对术语、结构、图表和例题；只来自资料而非课堂原话的结论必须标注 `（资料核对）`。
- 每张卡至少引用一个课堂 `sourceId`，`sourceIds` 必须覆盖该卡所讲课堂片段的连续范围。
- 保留数值、单位、方向、条件、例外和实验对照。
- 不确定内容只放 `doubts`，不写进正文冒充事实。
- 提示词规则集中在 `desktop/prompt-contract.cjs`；阶段模块只组装 payload，不复制规则句。
- 不静默覆盖用户笔记；重新生成时沿用现有 `generated_blocks` / 回收站机制。

## 3. 现行规范审计

| 现行规则 | 位置 | 问题 | 新规范处理 |
|---|---|---|---|
| 正文 250–700 字，超出自动折叠 | `STUDY_NOTE.body`、`card-length.cjs` | 表格/流程刚写完就被切走；长度由字数而非内容决定 | 改为结构预算：散文 250–800 字，表格/流程单独计；超长优先拆卡，不切视觉块 |
| `sections` 仅 `bullets/steps/paragraph` | `STUDY_NOTE.writerContract`、`normalizeSections()` | 表格、箭头流程没有合法位置 | 新增 `table`、`flow` |
| 对比表只能放 `expandedDetails` | `STUDY_NOTE.comparison` | 与“打开就能看到”冲突 | 对比表进入正文；`expandedDetails` 只留长推导、资料核对、原句 |
| 每课固定 4 组对比表 | `STUDY_NOTE.limits.comparisons` | 有些课凑不出，容易硬编 | 改为 0–6 组，按内容触发；无对比时不生成 |
| 每张卡必须 3–6 条 cues、1–3 道题 | `STUDY_NOTE.detail` | 纯概念卡被强制填充 | 保留数量下限，但允许短卡 2 条 cues；题目必须有答案 |
| 单节 >450 字告警、最多 5 节 | `card-structure.cjs` | 机制卡被压扁 | 单节散文 >220 字告警；最多 5 节（含视觉块） |
| 标题不得含标点、2–24 字 | `TITLE.studyRule` | 基本合理，但“与”字标题被误伤风险 | 保留 2–24 字和不含句末标点；允许“A与B的比较” |
| 每课 12–18 张卡 | `STUDY_NOTE.limits` | 与 skill 的 10–18 不一致 | 改为 10–18 张 |
| 卡片类型仅概念/结构/功能/机制/推导/例题 | `STUDY_NOTE.kinds` | 缺少比较、实验 | 新增 `比较`、`实验` |
| `expandedDetails` 承载全部细节 | `detailsFor()`、`card_presentation.document` | 详情页只剩一个折叠区 | 术语/例子/易混/线索/自测直接进正文；折叠区只留补充材料 |

## 4. 方案选择

- **A. 只扩展正文块类型**：改动小，但术语/例子/易混仍在折叠区，达不到 skill 卡片形态。
- **B. 完整对齐 skill 卡片（已选）**：正文 + 表格/流程 + 术语/例子/易混直接展示，线索侧栏，自测折叠，`expandedDetails` 只留补充材料。改动最大，但目标最完整。
- **C. 分层卡片**：正文 + 学习辅助区 + 折叠自测；介于 A/B 之间，但用户已选 B。

本设计按 B 展开。

## 5. 新版写作规范

### 5.1 总原则

1. **一卡一主题**：概念、机制、结构、过程、比较或实验；两个独立机制拆卡，同一机制的碎片合并。
2. **先结论后展开**：`core` 一句话说清这张卡要记住什么，再写 2–5 个小节。
3. **结构由内容决定**：比较用表，机制/过程用箭头流程或编号步骤，结构用分点，概念用短段落；没有合适结构就不硬加。
4. **视觉块必须可读**：表格维度一致、流程方向明确；读者不看正文也能从表中/流程中读出关系。
5. **可自测**：每张卡有回忆线索和至少一道可从本卡回答的题。
6. **可追溯**：每个结论能回到课堂片段；不确定内容放 `doubts`。

### 5.2 卡片类型与骨架

每张卡声明 `kind`，写作时按骨架组织，但不要求小节标题逐字一致。

| kind | 适用内容 | 推荐骨架 | 视觉块 |
|---|---|---|---|
| 概念 | 定义、分类、属性 | 定义 → 关键属性 → 边界/例子 | 一般不强制；分类 ≥2 类且维度一致时可用表 |
| 结构 | 组成、空间关系 | 整体 → 组成部分 → 空间排列 → 功能 | 分点为主；部件-功能对照可用表 |
| 功能 | 功能表现、机制、条件 | 功能 → 机制 → 条件/调控 | 机制链 ≥3 节点时可用 flow |
| 机制 | 过程、通路、调控 | 触发条件 → 步骤 → 结果 → 调控/例外 | ≥3 个有序步骤用 flow；条件复杂用 steps |
| 比较 | 两个或多个对象/类型 | 比较对象 → 维度表 → 结论/适用边界 | 必须至少 1 张 table |
| 实验 | 实验、观察、证据 | 问题 → 方法 → 观察 → 结论 → 局限 | 方法用 steps；分组对照可用 table |
| 推导 | 公式、逻辑链 | 已知 → 推导 → 结论 | 推导用 steps；数量关系可用 table |
| 例题 | 计算/应用题 | 题干 → 步骤 → 答案 | 步骤用 steps |

### 5.3 区块类型与触发规则

`sections[].kind` 允许五种：

1. `paragraph`：一段连续解释；适合定义、结论、边界说明。
2. `bullets`：并列、分类、属性、例子；条目之间无先后。
3. `steps`：有先后但不需要画箭头的步骤；渲染为编号列表。
4. `table`：≥2 个对象 × ≥2 个共同维度的比较；必须提供 `columns` 和 `rows`。
5. `flow`：≥3 个节点、方向或因果顺序明确的线性链；`items` 按顺序给出节点。

触发规则：

- `kind=比较` 必须至少 1 张 `table`；如果课堂只比较 1 个维度，改用 `bullets`，不要造表。
- `kind=机制` 或标题/小节含“步骤/过程/通路/机制”时：节点 ≥3 且顺序重要 → `flow`；否则 `steps`。
- `kind=实验`：方法用 `steps`；实验组/对照组比较用 `table`。
- `kind=结构`：部件与功能一一对应时可用 `table`；空间关系用 `bullets` 或 `paragraph`。
- `kind=概念`：默认 `paragraph`/`bullets`；只有分类 ≥2 类且维度一致时才用 `table`。
- 每张卡最多 2 个视觉块（`table` + `flow` 合计）。
- 没有合适的表/流程就不放；宁缺毋滥。

### 5.4 结构预算（替代 250–700 字硬切）

- `core`：≤120 个可见字符。
- 小节数：2–5 个（含视觉块所在小节）。
- 散文小节：单节 ≤220 个可见字符；全卡散文（core + paragraph/bullets/steps 的正文，不含表格单元格和流程节点）250–800 字。
- `table`：2–4 列 × 2–6 行；每个单元格 ≤40 字；第一列是维度名。
- `flow`：3–7 个节点；每个节点 ≤30 字；只允许线性链，不画分支。
- 卡片总可见字符可超过 800，只要超出部分来自表格/流程；不得把表格/流程切进折叠区。
- 散文 >1000 字或小节 >5 个：优先拆成两张卡；无法拆时只把纯散文段落移入 `expandedDetails`，表格/流程保留正文。

### 5.5 字段规范

每张卡返回：

```json
{
  "key": "n1",
  "title": "2至24字具体名词短语",
  "titleAnchor": "标题所指的具体对象或机制",
  "kind": "概念|结构|功能|机制|比较|实验|推导|例题",
  "priority": 3,
  "core": "一句话核心结论",
  "sections": [
    {"heading": "小节标题", "kind": "paragraph|bullets|steps|table|flow", "items": ["..."], "columns": ["维度", "对象A", "对象B"], "rows": [["...", "...", "..."]]}
  ],
  "terms": [{"term": "术语", "meaning": "本课中的含义"}],
  "example": {"kind": "实验|例子|例题", "text": "例子"},
  "confusion": "错误理解 → 正确理解 → 为什么",
  "cues": ["回忆提示"],
  "questions": [{"q": "问题", "a": "答案"}],
  "links": [{"to": "n2", "type": "先修|对比|因果|并列", "reason": "为什么相关"}],
  "sourceIds": ["课堂ID"],
  "doubts": [{"quote": "正文原句", "kind": "术语|数值|事实", "reason": "为什么不确定"}]
}
```

字段要求：

- `priority` 只能取 1/2/3；3 = 老师明确说考试/重点/反复讲，或核心机制；2 = 应掌握；1 = 认识即可。缺省为 2。
- `terms` 0–6 条；只收本课真正用到的术语，不把标题逐字重复成术语。
- `example` 可选；有实验/例题时优先写，必须来自课堂。
- `confusion` 可选；比较、机制、易混概念建议写。
- `cues` 3–6 条；短卡允许 2 条。
- `questions` 1–3 道；至少一道机制解释题，一道“如果……会怎样/如何区分”题；答案必须能从本卡正文回答。
- `links` 最多 3 条；只指向本次笔记的 key。
- `doubts` 只放课堂中确实不确定的内容；不得用 `待确认` 填充正文。
- `table` 的 `rows` 每行长度必须等于 `columns` 长度；不允许空单元格。
- `flow` 的 `items` 不得自带 `→`、`⇒`、`->` 等箭头符号；箭头由渲染器添加，避免双箭头。

### 5.6 标题

- 2–24 个汉字/字符，具体名词或动词短语。
- 不能是一整句话、定义句、教材章节路径或“第X节”“一、”。
- 不能使用“机制、特点、分类、过程、概述、补充”等泛词单独作标题。
- 不得含逗号、句号、分号、冒号；允许“与”“和”“及”等连接词，例如“载体蛋白与通道蛋白的比较”。
- 标题核心词必须能在本卡正文或所引课堂原句中逐字找到。
- `titleAnchor` 必须比 `title` 更具体，不能是泛词。

### 5.7 复习包与页面归属

复习包元素：

- **本课导航**：big question + 3–6 个问题链 + 笔记关系。
- **本课总结**：≤5 句，写逻辑、因果和前后关系，不逐条复述卡片。
- **横向对比**：0–6 组，按内容触发；每组 2–4 列 × 2–6 行；只比较课堂讲过的对象；列维度一致。**不设最少组数**：没有可比较对象时允许 0 组，不生成占位表，不再用相邻卡片硬凑表。
- **常见混淆**：3–8 条，每条“错误理解 → 正确理解 → 为什么”。
- **考试型题**：5–10 道，覆盖定义、机制、比较、应用；每题给参考答案和 2–4 个得分点。
- **复习计划**：固定 5 阶段（当天 10 分钟、24 小时内 20 分钟、第 3 天 15 分钟、第 7 天 15 分钟、第 21 天 10 分钟），每阶段写具体任务。
- **覆盖审计**：覆盖 ≥90% 的实质教学时间；每个省略必须给理由。

页面归属（沿用现有页面名称，不新增页面）：

| 页面 | 承载内容 |
|---|---|
| 详细笔记 | 完整卡片：正文 + 表格/流程 + 关键术语 + 例子 + 常见混淆 + 回忆线索侧栏 + 自测 + 知识联系 + 出处 |
| 复习摘要 | 本课导航、本课总结、横向对比（0–6 组）、常见混淆、复习计划、覆盖与出处；不重复每张卡片的术语/例子/线索/自测 |
| 复习卡片 | 现有原子复习项：术语问答、填空、机制排序、辨析；从新卡片重新生成 |
| 考前复习（原“复习测试”） | 课程级 / 课次级两种范围；HTML 式六题型复习包 + 考试型自测 + 现有 AI 试卷生成 |
| 课程导图 | 保持不变 |

这样详细笔记页是完整学习卡，复习摘要页只做全课级汇总，复习卡片承担主动回忆，考前复习页承担按题型的冲刺练习，避免同一内容在多处重复。

### 5.8 证据与不确定

- 课堂转写是唯一课堂结论来源；课件/教材只做核对。
- 每张卡至少 1 个课堂 `sourceId`；`sourceIds` 覆盖连续范围。
- 数值、单位、方向、条件、例外必须保留，不得只写结论。
- 不确定内容放 `doubts`；正文不出现“待确认”。
- 不写“本节重点/掌握/熟悉/了解/考点/难点/必考”；重要性放 `emphasis`。

### 5.9 禁用项

- 不用 `- ` 或 `• ` 作为正文条目标记；用 `bullets`/`steps` 的 JSON 结构。
- 不用 HTML、Markdown 强调标记或 `$...$` 包整段；数学公式用标准 LaTeX。
- 不把整段转写粘贴进卡片。
- 不用“如图所示”，除非资料图确实附在卡上。
- 不为了视觉块编造对比对象、维度、步骤或方向。

### 5.10 考前复习包（六种题型）

“考前复习”页复刻 `细胞生物学期中复习.html` 的复习体验，支持**课程级**和**课次级**两种范围：

- 课程级：汇总多节课/多章，按课次顺序组织；可跨课次筛选。
- 课次级：只使用当前课次的已采用笔记。
- 两种范围共用同一套渲染组件和交互，只改变数据来源。

页面结构（顺序固定）：

1. **考前优先级**：★★★/★★/★ 表格，列出考点、课次/章节、最可能题型；默认展示优先级最高的前 40 条。
2. **分章速记**：按课次/章节给出必背条目；条目带优先级。
3. **名词英译汉**：英文术语 → 中文术语；可先遮住中文自测。
4. **名词解释**：术语 + 定义 + 关键词 + 功能/意义。
5. **选择题**：题干 + 4 个选项；正确项带勾选标记，隐藏答案时勾选和解析一起隐藏。
6. **填空题**：题干含空格；答案和解析默认显示，可随“隐藏答案自测”一起隐藏。
7. **判断题**：陈述 + 正确/错误 + 为什么。
8. **简答题**：题干 + 答题骨架/关键词 + 参考答案。
9. **易混对比表**：0–6 组，按内容触发。
10. **考试型自测**：来自本课 notes job 的 `extras.examQuestions`，按定义/机制/比较/应用混合排列，答案折叠。
11. **考前 30 分钟**：数字、单位、一句话结论的速览表。

交互与视觉（对齐 HTML）：

- 顶部工具栏：`隐藏答案自测`、`只看 ★★★`、`打印 / 存 PDF`。
- 阅读进度条固定在页面顶部。
- 左侧粘性目录；滚动时高亮当前章节；移动端折叠为顶部目录。
- `隐藏答案自测` 用一个页面级 class 控制：所有 `.review-answer`、选择题正确项勾选、填空题答案、判断题“为什么”、简答题参考答案同时隐藏。
- `只看 ★★★` 过滤所有带 `data-priority` 的条目，并显示“已隐藏 N 个非三星条目”和“显示全部”。
- 打印时自动展开答案，隐藏工具栏、目录、进度条和按钮；保留题号与答案，适合 A4。
- 视觉沿用 App 现有主题色和字体，不复制 HTML 的具体配色；信息层次、分区编号和工具栏行为保持一致。

数据来源：

- 每个课次有一份 `review_pack` 结果，课程级页面按课次顺序聚合、去重、按优先级排序。
- 课程级聚合优先在本地完成，不额外调用模型；缺少某课次的 pack 时才生成。
- 复习包过期判断：笔记 job id 或卡片 fingerprint 变化时标记 `stale`，页面顶部提示重新生成，不静默使用旧题。

## 6. 数据与渲染

### 6.1 生成 schema

`desktop/prompt-contract.cjs` 的 `STUDY_NOTE` 升级为 v2：

- `VERSION` 从 3 升到 4。
- 新增 `STUDY_NOTE.v2` 或直接替换现有字段；阶段模块通过 `STUDY_NOTE` 引用，不复制规则句。
- `writerContract`、`coverageRepairContract`、`coverageMergeContract` 全部支持 `table/flow`。
- `limits` 更新：`minNotes:10, maxNotes:18, comparisons:[0,6], maxVisualBlocks:2, maxTableColumns:4, maxTableRows:6, maxFlowNodes:7, minFlowNodes:3, maxProseChars:800`。`comparisons` 只有上限，没有最少组数。

### 6.2 内容文档节点

`worker/card_presentation.document()` 在 `snap.richCardVersion >= 1` 时构建完整卡片文档：

```text
doc
├─ paragraph(core)
├─ heading(小节标题) + paragraph/bulletList/orderedList/table
├─ heading("关键术语") + bulletList(attrs.field="terms")
├─ heading("例子 / 实验") + paragraph(attrs.field="example")
├─ heading("常见混淆") + paragraph(attrs.field="confusion")
├─ noteCues(回忆线索)
├─ heading("自测") + noteDetails(每题)
├─ heading("知识联系") + bulletList
├─ heading("待确认") + bulletList（仅 doubts 非空时）
└─ noteDetails("课堂原句") + noteDetails("补充推导/资料核对")（按需）
```

**正文权威来源**：`block.text` 仍是正文的唯一权威序列化。现有 `applyCritic()`、`termGuard`、`doubtResolver.resolve()`、`mergeShortNotes()`、`cardLength.apply()` 都只修改 `text`；如果从 `sections` 重建正文，这些修正会被旧 `sections` 复活。因此：

- `card_presentation.document()` 从 `block.text` 解析正文节点；
- `block.sections` 只作为结构元数据，用来标记哪些小节是 `flow`、哪些是 `table`；
- 任何修改正文的本地步骤后，都要同步更新 `sections` 中对应小节的 `items`，或至少在 `document()` 时以 `text` 为准、仅用 `sections` 判断视觉块类型。

- `table` 直接使用现有 `table/tableRow/tableHeader/tableCell` 节点，编辑器已支持。
- `flow` 存为 `paragraph`，`attrs.field="flow"`，文本为 `节点1 → 节点2 → 节点3`；渲染器按 `→` 拆分并加箭头样式，编辑器显示纯文本。`flow` 标记来自 `sections` 中同 heading 的 `kind:'flow'`，不靠“段落里有没有箭头”猜测。
- `terms/example/confusion` 用 `attrs.field` 标记，渲染器加对应的 callout 样式；编辑器保留属性。
- `noteCues` 是新节点：`group:"block", content:"bulletList+"`，渲染为右侧线索栏；移动端堆叠到正文下方。
- `questions` 每题一个 `noteDetails`，`summary` 是问题，内容是答案；答案默认折叠。
- `expandedDetails` 只接收长推导、资料核对细节、OCR 原始细节和课堂原句；不再接收 terms/example/confusion/cues/questions。

### 6.3 Worker 持久化

- `worker/notes_store.save_cards()` 继续调用 `card_presentation.document()`；新格式由 `richCardVersion` 开关控制。
- `worker/unit_cards.save()` 同步支持新格式。
- `worker/note_document.normalize_content()` 保留新节点；`field` 属性原样传递。
- `worker/cloud_store.validate_result()` 的 notes 分支允许新 `kind`：`概念/结构/功能/机制/比较/实验/推导/例题`；`priority` 归一为 1/2/3，缺省 2；仍要求 `title`、`text`、`sourceIds`。`evidenceQuotes` 保持可选：没有逐字原句时允许 `evidenceStatus='source_location'`，不强制每卡都有原句。
- `worker/notes_store.py` / `unit_cards.py` 保存 `priority` 到卡片元数据或在 content 顶层 attrs；旧卡缺省 2。
- `card_presentation.fold()` 和 `compact_lesson()` / `_split_existing_document()` 在 `richCardVersion >= 1` 时禁用；旧卡保持旧行为。新版不再把正文或表格/流程切进 `noteDetails`。
- `worker/card_store.py` 的 XML/Markdown 导出已支持 `table`；新增 `flow` 段落按普通段落导出，箭头保留。

### 6.4 前端渲染

`frontend/StudyPack.tsx`：

- `sections` 已支持 `kind:'table'`；新增 `kind:'flow'` 的箭头链渲染。
- 复习摘要页改为全课级：保留本课导航、本课总结、横向对比、复习计划、覆盖与出处；**不再渲染每张卡的术语/例子/易混/线索/自测**，避免与详细笔记页重复。
- 常见混淆保留在复习摘要页；考试型自测移到考前复习页。`extras` 中的 `examQuestions` 由考前复习页读取最新已采用的 notes job，`confusions` 由摘要页读取。
- 横向对比允许 0 组；没有对比时不显示空板块。

`frontend/NoteContent.tsx`：

- 新增 `flow` 段落渲染：按 `→` 拆成 `.note-flow-node`，中间加 `.note-flow-arrow`。
- 新增 `noteCues` 节点渲染：`<aside className="note-cue">`，包含标题和列表。
- 对 `attrs.field` 为 `terms/example/confusion` 的节点加对应 class。
- 表格继续使用 `study-note-table`。

`frontend/App.tsx`：

- 知识卡正文若包含 `noteCues`，在宽屏用两栏网格（正文 + 线索栏）；窄屏堆叠。
- 其他节点顺序渲染。

`frontend/ReviewCards.tsx` / `worker/review_cards.py`：

- 原子复习项继续从每张卡的术语、线索、自测和正文拆出；新格式下优先读取 `terms/cues/questions`，旧卡保持现有 Markdown 解析。

`frontend/RevisionPages.tsx`（复习测试 → 考前复习）：

- 页面顶部增加范围选择：`本课程` / `本课次`；两种范围共用同一个 `ReviewPack` 渲染组件。
- 新增 `frontend/ReviewPack.tsx`：工具栏、进度条、粘性目录、优先级过滤、答案隐藏、打印布局、十一个分区。
- 现有 AI 试卷生成保留为页面下方独立板块；不再与六题型复习包混在一起。
- 复习包按课次缓存；课程级聚合在本地完成，显示每课覆盖情况。
- 不重复渲染详细笔记页已有的逐卡术语/自测。

`frontend/ReviewPack.tsx` 关键交互：

- `review-hide-answers` 页面级 class；答案元素统一使用 `.review-answer`。
- `review-only-top` 页面级 class；所有条目带 `data-priority`。
- `IntersectionObserver` 驱动目录高亮；`scroll` 更新进度条。
- `window.print()` 触发打印；`@media print` 展开答案、隐藏控件。
- 移动端目录折叠；表格横向滚动。

`frontend/Editor.tsx`：

- `NoteBlockMeta` 的全局属性增加 `field`（适用于 heading/paragraph/bulletList/orderedList）。
- 注册 `NoteCues` 节点。
- 表格编辑继续使用 `NoteTables`；flow 以纯文本编辑。

`frontend/theme.css` / `redesign.css`：

- 新增 `.note-flow`、`.note-flow-node`、`.note-flow-arrow`、`.note-cue`、`.note-callout-terms`、`.note-callout-example`、`.note-callout-confusion`。
- 移动端线索栏堆叠，表格横向滚动。

### 6.5 考前复习数据与生成

新增 `review_pack` 数据类型（存在 `cloud_jobs.result`，`action='review_pack'`，按课次缓存）：

```json
{
  "lessonId": "…",
  "priority": [{"topic": "…", "lesson": "…", "chapter": "…", "stars": 3, "types": ["名词解释", "简答"], "sourceIds": ["…"]}],
  "termsEnZh": [{"en": "…", "zh": "…", "stars": 3, "sourceIds": ["…"]}],
  "definitions": [{"term": "…", "definition": "…", "points": ["…"], "function": "…", "stars": 3, "sourceIds": ["…"]}],
  "mcq": [{"q": "…", "options": ["…", "…", "…", "…"], "answer": 0, "explanation": "…", "stars": 3, "sourceIds": ["…"]}],
  "fill": [{"q": "…____…", "answers": ["…"], "explanation": "…", "stars": 3, "sourceIds": ["…"]}],
  "judge": [{"q": "…", "answer": true, "why": "…", "stars": 3, "sourceIds": ["…"]}],
  "short": [{"q": "…", "points": ["…"], "answer": "…", "stars": 3, "sourceIds": ["…"]}],
  "comparisons": [{"title": "…", "columns": ["…"], "rows": [["…"]], "stars": 3, "sourceIds": ["…"]}],
  "cheatSheet": [{"label": "…", "value": "…", "stars": 3, "sourceIds": ["…"]}]
}
```

生成规则：

- 每条必须有 `sourceIds`，且只能来自该课次已采用笔记的课堂证据。
- `stars` 只能取 1/2/3；3 = 老师明确说考试/重点/反复讲，或核心机制；2 = 应掌握；1 = 认识即可。
- 题目只能考已采用笔记中的内容；不得引入课外知识。
- 选择题必须 4 个选项、唯一正确答案；错误选项要是常见混淆，不能明显凑数。
- 填空题每空一个答案；答案必须能在笔记正文逐字找到。
- 判断题必须给“为什么”，不能只给对错。
- 简答题给“答题骨架/关键词”，不要求逐字背诵。
- 名词英译汉和名词解释优先从 `terms` 字段和卡片标题提取，保持术语一致。
- 课次级生成一次；课程级聚合多份课次 pack，按 `lesson` 顺序拼接，按规范化题干去重，保留较高 `stars` 的条目。
- 聚合不调用模型；某课次缺少 pack 时，在该课次内生成后再聚合。

新增 `desktop/review-pack.cjs`，复用 `promptContract.REVIEW_PACK` 阶段；`desktop/cloud.cjs` 增加 `review_pack` 的预算、批次和结果校验。提示词规则只写在 `prompt-contract.cjs`。

### 6.6 导出

- HTML/Word 导出沿现有 `render_html` / `render_markdown`；`table` 已支持，`flow` 按普通段落输出。
- Markdown 导出保留 `A → B → C` 文本。
- 不新增导出路径。

## 7. 校验与守卫

### 7.1 本地归一化

`desktop/study-notes.cjs`：

- `normalizeSections()` 接受 `table/flow`：
  - `table`：`columns` 2–4 个字符串，`rows` 2–6 行，每行长度等于列数，空单元格丢弃整行。
  - `flow`：`items` 3–7 个非空字符串，去除自带箭头后保存。
- `serializeNote()`：
  - `table` 序列化为 Markdown 表格（用于预览和旧渲染路径）。
  - `flow` 序列化为 `A → B → C` 段落。
- `normalizeBlock()` 保留 `sections` 的新字段；`kind` 接受新类型；`priority` 归一为 1/2/3，缺省 2。
- `detailsFor()` 不再输出 terms/example/confusion/cues/questions；这些由 `card_presentation.document()` 直接写节点。
- `cardLength.apply()` 改为：
  - 不移动 `table/flow`；
  - 散文 >1000 字且没有视觉块时，才把末尾纯散文小节移入 `expandedDetails`；
  - 有视觉块时只记 warning，不切内容。
- `fallbackComparisons()` 删除；`comparisonRepairMessages()` 和补写重试删除。横向对比只有模型在 `extras` 中识别到可比较对象时才生成，0 组合法。
- `extrasComplete` 不再把 `comparisons.length < 4` 视为不完整；只检查总结、常见混淆、考试题、复习计划的数量。
- 删除 `for (const block of blocks) { ... '## 横向对比' ... }` 的逐卡追加：对比表已经在卡片正文或复习摘要页，不再写入 `expandedDetails`。

### 7.2 结构检查

`desktop/card-structure.cjs`：

- `SKELETONS` 增加 `比较`、`实验`。
- `check()` / `checkMany()` 增加可选 `sections` 参数：有结构化 `sections` 时直接按 `kind`、`columns/rows`、`items` 统计，不再解析 Markdown；只有旧数据没有 `sections` 时才走 `parseMarkdown`。
- 这样表格按“整张表”计数，而不是把每个 `|...|` 行当成一张表；flow 按 `sections` 的 `kind:'flow'` 识别，不靠段落里是否含箭头猜测。
- 检查：
  - `kind=比较` 且无 table → warning `missing-comparison-table`。
  - `flow` 节点 <3 或 >7 → error。
  - `table` 列数 <2 或行数 <2 → error；列数不一致 → error。
  - 单节散文 >220 字 → warning `dense-section`。
  - 小节 >5 → warning `too-many-sections`。
  - 视觉块 >2 → warning `too-many-visuals`。
- 不再因为标题含“与”而判泛词。

### 7.3 证据守卫

- `term-guard` 继续检查正文、表格单元格、流程节点中的术语/数值。
- `detail-guard` 继续过滤 terms/example/confusion/cues/questions；表格/流程不整行删除，只记录 warning，避免误删课堂原句。
- `study-note-coverage` 的覆盖单位不变。

### 7.4 Worker 校验

`worker/cloud_store.validate_result()`：

- notes 分支允许新 `kind`。
- 仍校验 `title`、`text`、`sourceIds`、`evidenceQuotes`。
- 不因为新增 `table/flow` 字段拒绝整单；非法表格/流程由桌面归一化丢弃。

### 7.5 考前复习包校验

`desktop/review-pack.cjs` 与 `worker/cloud_store.validate_result()`：

- `review_pack` 结果必须是对象，`priority/termsEnZh/definitions/mcq/fill/judge/short/comparisons/cheatSheet` 字段类型正确；空数组合法。
- `mcq`：4 个非空选项；`answer` 是 0–3 的整数；题干、解析非空。
- `fill`：至少 1 个空；`answers` 数量与空数一致。
- `judge`：`answer` 是布尔值；`why` 非空。
- `short`：`points` 1–6 条；`answer` 非空。
- `stars` 只能是 1/2/3；非法值归一为 2。
- 每条 `sourceIds` 必须非空且属于该课次已采用笔记的课堂证据。
- 题干去重：规范化空白和标点后相同则只保留一条，优先保留较高 `stars`。
- 课程级聚合只接受已采用的课次 pack；缺失课次不阻塞其他课次显示。

## 8. 版本与迁移

- 新增快照标记 `richCardVersion: 1`；`cloud.cjs` 在 notes 请求中写入。
- `card_presentation.document()` 仅在 `richCardVersion >= 1` 时构建新格式；旧任务沿用旧格式。
- 旧笔记不批量改写；打开时仍按旧 `noteDetails` 渲染。
- 用户重新生成某课时，新格式替换该课自动卡片；旧卡片按现有 `generated_blocks.retire()` 进入回收站。
- 不提升数据库 `user_version`；没有新增表，只有内容文档节点类型扩展。
- `review_pack` 存 `cloud_jobs.result`，`snapshot` 记录所依赖的 notes job id 和卡片 fingerprint；依赖变化时标记 stale。
- 如果未来需要把旧卡转新格式，另做一次性本地迁移，不在本设计范围内。

## 9. 测试计划

### Node

- `tests/prompt-contract.test.cjs`
  - `STUDY_NOTE` 包含 `table/flow`、新 `kind`、结构预算；不再包含“700 字硬切”规则。
  - `VERSION === 4`。
- `tests/study-notes.test.cjs`
  - `normalizeSections` 接受合法 table/flow，拒绝列数不一致、空行、节点过少。
  - `serializeNote` 输出 Markdown 表格和箭头段落。
  - `cardLength.apply` 不移动 table/flow。
  - `kind=比较` 缺表产生 warning。
  - 0 组对比表不产生 warning、不触发补写；`fallbackComparisons` 不再被调用。
  - `priority` 归一为 1/2/3；缺省 2。
- `tests/note-json.test.cjs`
  - 新文档节点可序列化/反序列化；`field` 属性保留。
- `tests/detail-guard.test.cjs`
  - 表格/流程不被整行删除；terms/example/confusion 仍过滤。
- `tests/study-note-coverage.test.cjs`
  - 新 schema 不改变覆盖单位。

- `tests/review-pack.test.cjs`（新增）
  - 六种题型归一化；非法选项/答案被丢弃。
  - `stars` 归一化；题干去重保留较高优先级。
  - 课程级聚合按课次顺序、去重、保留覆盖状态。

### Python

- `tests/test_review_pack.py`（新增）
  - `review_pack` 结果校验；空数组合法；非法 MCQ/fill/judge 被拒绝或清洗。
  - 每条 `sourceIds` 必须属于该课次已采用笔记。

- `tests/test_notes_workflow.py`
  - 采用后 `blocks.content` 包含 table、flow、terms/example/confusion 直接节点。
  - `expandedDetails` 不再包含 terms/example/confusion/cues/questions。
  - `richCardVersion>=1` 时 `fold()` 和 `compact_lesson()` 不把表格/流程移入 `noteDetails`。
  - 0 组对比表的 notes job 仍可完成并采用。
- `tests/test_note_finalizer.py`
  - 新内容文档通过 `normalize_content`，表格/flow 节点保留。
- `tests/test_cards.py`
  - 保存/读取/导出保留 table/flow/noteCues。
- `tests/test_cloud.py`
  - 新 `kind` 通过校验；非法 table/flow 不导致整单失败。
- `tests/test_export*`
  - Markdown/HTML/Word 导出包含表格和箭头文本。

### 桌面 E2E

- `tests/study-notes-desktop.cjs`
  - mock 一条包含 table + flow 的 notes 结果；采用后打开详情页。
  - 断言正文直接出现 `table` 和 `.note-flow`，不依赖展开折叠。
  - 断言 `.note-cue` 显示线索；自测默认折叠。
  - 断言旧格式卡片仍能正常渲染。
  - 断言复习摘要页不再逐卡重复术语/例子/易混；复习计划与覆盖与出处可见。
  - 断言复习摘要页显示常见混淆，考前复习页显示考试型自测；0 组对比表时摘要页不显示空板块。

- `tests/review-pack-desktop.cjs`（新增）
  - mock 一份课次 `review_pack`；打开“考前复习”页，默认本课次。
  - 切换“本课程”，断言多课次条目按顺序聚合、去重。
  - 点击“隐藏答案自测”，断言答案、选择题勾选、填空答案全部隐藏；再点恢复。
  - 点击“只看 ★★★”，断言非三星条目隐藏并显示计数；“显示全部”恢复。
  - 滚动时进度条变化、目录高亮。
  - 打印媒体下断言答案展开、工具栏/目录隐藏。

### 发布门禁

- `npm run test:release`
- `npm run build`

## 10. 实施顺序

1. `desktop/prompt-contract.cjs`：升级 `STUDY_NOTE` 到 v2，`VERSION=4`，新增 table/flow 规则、结构预算、0–6 组对比表规则。
2. `desktop/study-notes.cjs`：`normalizeSections`、`serializeNote`、`normalizeBlock`、`detailsFor`、`cardLength` 改新格式；删除 `fallbackComparisons`、对比表补写重试和逐卡 `## 横向对比` 追加；`extrasComplete` 去掉对比表数量要求。
3. `desktop/card-structure.cjs`、`desktop/card-length.cjs`、`desktop/detail-guard.cjs`：新校验与守卫；validator 优先读 `sections`。
4. `worker/card_presentation.py`：按 `richCardVersion` 构建完整卡片文档；禁用 `fold()` / `compact_lesson()` 的自动折叠。
5. `worker/note_document.py`、`worker/cloud_store.py`、`worker/notes_store.py`、`worker/unit_cards.py`：节点保留、新 kind 校验、`evidenceQuotes` 可选。
6. `frontend/NoteContent.tsx`、`App.tsx`、`Editor.tsx`：flow、noteCues、callout、两栏布局。
7. `frontend/StudyPack.tsx`、`ReviewCards.tsx`、`worker/review_cards.py`：复习摘要只保留全课级内容；复习卡片从新卡片生成。
8. `desktop/prompt-contract.cjs` 新增 `REVIEW_PACK` 阶段；`desktop/review-pack.cjs` 实现六题型生成、归一化、去重和课次级缓存。
9. `desktop/cloud.cjs`、`worker/cloud_store.py`：新增 `review_pack` action、预算、校验和过期判断。
10. `frontend/ReviewPack.tsx`、`RevisionPages.tsx`：考前复习页的课程级/课次级范围、工具栏、进度条、粘性目录、答案隐藏、★★★ 过滤、打印布局；现有 AI 试卷生成保留为页面下方板块。
11. 测试：Node/Python/E2E；`npm run test:release`、`npm run build`。
12. 选一节课生成考前复习包，人工检查六题型、答案隐藏、★★★ 过滤、打印；再生成课程级聚合并检查。
13. 重新生成一节课的详细笔记，检查表格/流程/侧栏/自测与复习页面分工；确认后再生成本批其余课。

## 11. 风险与缓解

| 风险 | 缓解 |
|---|---|
| 模型为了凑视觉块编造对比/流程 | 内容触发规则 + `kind=比较` 才强制表格 + 表格维度/行数校验；没有合适结构就不加 |
| 表格/流程导致卡片过长 | 结构预算；视觉块不计入散文 800 字；超过 2 个视觉块告警 |
| 输出 token 增加 | 调整 writer `max_tokens`；进度批次和费用预算同步；一次只生成一节课验证 |
| 编辑自定义 `noteCues` 节点丢失 | 在 Editor schema 注册节点；保存/读取测试 |
| 旧卡片渲染异常 | 新格式用 `richCardVersion` 开关；旧 `noteDetails` 路径保留 |
| 表格单元格被术语守卫误删 | 表格/流程不整行删除，只记录 warning |
| 标题规则误伤“A与B的比较” | 允许连接词，只禁止句末标点和泛词 |
| 考前复习包生成成本高 | 按课次生成并缓存；课程级只做本地聚合；笔记未变化不重复调用 |
| 复习包与笔记不同步 | 记录笔记 job id/fingerprint；变化时标记 stale 并提示重新生成 |
| 六题型答案质量不足 | 每条必须有 sourceIds；选择题 4 选项且答案唯一；填空答案必须逐字可查；简答给骨架 |
| 课程级聚合重复题 | 规范化题干去重，保留较高 stars 和更早课次顺序 |

## 12. 已定与留给建造者的决定

已定：

- 页面为“详细笔记 / 复习摘要 / 复习卡片 / 考前复习（原复习测试）/ 课程导图”，不新增第七个标签。
- 考前复习页同时支持课程级和课次级，共用同一套渲染组件。
- 考前复习页复刻 HTML 的六题型、工具栏、进度条、粘性目录、答案隐藏、★★★ 过滤和打印布局。
- 复习摘要页不重复逐卡术语/例子/易混/线索/自测；这些留在详细笔记页。
- 横向对比允许 0 组，删除最少组数和本地硬凑。
- `block.text` 是正文权威来源，`sections` 只做结构元数据。
- `richCardVersion>=1` 时禁用 `fold()` / `compact_lesson()` 自动折叠。
- `evidenceQuotes` 可选。

留给建造者：

- `noteCues` 节点的具体 content 结构（`bulletList+` 或 `paragraph+`）。
- flow 在编辑器中的呈现细节（纯文本 vs 可拖拽节点）；默认纯文本。
- 卡片两栏布局的断点（建议 1100px）。
- 是否为长推导保留 `expandedDetails` 的标题文案。
- writer 输出的 `max_tokens` 具体值（建议从 8192 提到 12288）。
- 考前复习页的“考试型自测”是放在页面顶部还是 AI 试卷生成器下方；默认放在生成器下方。
