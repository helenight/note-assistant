# 新版笔记写作规范与考前复习 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 `study_notes_v1` 的紧凑纯文字卡升级为 skill 式完整学习卡（正文含表格/箭头流程 + 术语/例子/易混/线索/自测），并把复习功能扩展为课程级/课次级六题型考前复习页。

**Architecture:** 写作规则集中在 `desktop/prompt-contract.cjs`；`desktop/study-notes.cjs` 负责归一化和序列化；`worker/card_presentation.py` 把 `block.text` 与结构化字段组装成可编辑内容文档；`frontend/NoteContent.tsx` 渲染表格、flow、线索栏和 callout；`desktop/review-pack.cjs` 生成课次复习包，课程级在本地聚合。

**Tech Stack:** Electron + React 19 + TypeScript + TipTap + Python 3 worker + SQLite + Node `node:test` + Python `unittest` + Playwright desktop E2E.

**Spec:** `docs/superpowers/specs/2026-11-09-rich-note-writing-spec-design.md`

## Global Constraints

- 笔记模型保持 `deepseek-v4.1-flash-1017`；不改 provider 配置。
- 不打印、不导出 `provider-key.enc`；密钥不进入备份、日志或聊天。
- 教材/课件必须由用户手动选择，不自动识别。
- 课件格式只支持 PDF/PPTX；录音只支持 M4A；不引入 SRT/VTT 工作流。
- 提示词规则只写在 `desktop/prompt-contract.cjs`；阶段模块只组装 payload，不复制规则句。
- 不静默覆盖用户笔记；自动卡片替换沿用 `generated_blocks.retire()` 和回收站。
- 删除用户卡片必须显式批准；迁移只做软删除。
- 不新增“重新生成/清理”按钮来绕过现有 UI；复习包生成使用考前复习页自己的生成入口。
- 生产数据库改动前先备份 `courses.sqlite3`。
- 旧笔记保持可读；新格式由 `richCardVersion` 开关控制。
- 不把表格/流程切进 `expandedDetails`。

## Review Focus

- **0 组对比表**：某节课没有可比较对象时，摘要页不能出现空板块，生成不能因 `comparisons.length < 4` 失败。测试落在 Task 2 和 Task 8。
- **旧卡片无 `sections`/`priority`**：旧笔记打开、校验、复习聚合都必须回退到 Markdown/默认优先级 2，不能崩溃或丢内容。测试落在 Task 3、Task 5、Task 8。
- **长表格/流程**：正文超过散文预算时，表格和 flow 必须留在正文，不能被 `cardLength` 或 `fold()` 搬进折叠区。测试落在 Task 3、Task 4。
- **畸形表格/流程**：列数不一致、空单元格、flow 少于 3 节点或多于 7 节点必须被丢弃或报错，不能渲染成坏 DOM。测试落在 Task 2、Task 3、Task 8。
- **课程级聚合缺课次/过期**：某课次没有 `review_pack` 或笔记已更新时，课程级页面仍显示其他课次并提示 stale，不能整页失败。测试落在 Task 8、Task 9、Task 10。

---

## File Structure

**Modify**
- `desktop/prompt-contract.cjs` — `STUDY_NOTE` v2 + `REVIEW_PACK` 阶段 + `VERSION=4`
- `desktop/study-notes.cjs` — 富卡片归一化、序列化、删除硬凑对比表
- `desktop/card-length.cjs` — 结构预算替代 700 字硬切
- `desktop/card-structure.cjs` — table/flow 校验
- `desktop/cloud.cjs` — `review_pack` action、预算、instructions
- `worker/card_presentation.py` — 完整卡片文档
- `worker/note_document.py` — `field` 属性与 flow 节点保留
- `worker/notes_store.py` / `worker/unit_cards.py` — 传递 `richCardVersion`、`priority`
- `worker/cloud_store.py` — 快照、`review_pack` 校验、新 kind
- `worker/card_store.py` — `priority` 列迁移与 decorate
- `worker/main.py` — `lesson()` 暴露 priority
- `worker/review_cards.py` — 从新卡片生成原子复习项
- `frontend/types.ts` — `StudySection`、`ReviewPack`、`priority`
- `frontend/NoteContent.tsx` — flow、noteCues、callout
- `frontend/App.tsx` — 两栏卡片布局、标签改名
- `frontend/Editor.tsx` — `field` 属性、`NoteCues` 节点
- `frontend/StudyPack.tsx` — 摘要页只保留全课级内容
- `frontend/RevisionPages.tsx` — 考前复习页
- `frontend/theme.css` / `frontend/redesign.css` — 新样式与打印
- `scripts/test-release.cjs` — 加入 review-pack E2E

**Create**
- `desktop/review-pack.cjs` — 六题型生成、归一化、聚合、stale 判断
- `frontend/ReviewPack.tsx` — 考前复习渲染组件
- `tests/review-pack.test.cjs`
- `tests/test_card_presentation.py`
- `tests/test_review_pack.py`
- `tests/review-pack-desktop.cjs`

---

### Task 1: Prompt contract v2 + REVIEW_PACK stage

**Files:**
- Modify: `desktop/prompt-contract.cjs`
- Test: `tests/prompt-contract.test.cjs`

**Interfaces:**
- Consumes: nothing new.
- Produces: `promptContract.VERSION === 4`; `promptContract.STUDY_NOTE` with `body`, `detail`, `comparison`, `kinds`, `limits`, `writerContract`, `coverageRepairContract`, `coverageMergeContract`; `promptContract.REVIEW_PACK` with `system`, `task`, `quality`, `contract`.

- [ ] **Step 1: Write the failing test**

```js
test('study note v2 permits table and flow with structural budgets', () => {
  const s = prompt.STUDY_NOTE;
  assert.equal(prompt.VERSION, 4);
  assert.ok(s.writerContract.includes('table'));
  assert.ok(s.writerContract.includes('flow'));
  assert.ok(s.body.includes('250'));
  assert.ok(s.body.includes('800'));
  assert.ok(s.limits.comparisons.includes(0));
  assert.ok(s.kinds['比较']);
  assert.ok(s.kinds['实验']);
});

test('review pack contract covers the six exam question types', () => {
  const r = prompt.REVIEW_PACK;
  for (const field of ['system', 'task', 'quality', 'contract']) assert.ok(r[field], field);
  for (const type of ['名词英译汉', '名词解释', '选择题', '填空题', '判断题', '简答题']) {
    assert.ok(r.quality.includes(type), type);
  }
  assert.ok(r.contract.includes('"priority"'));
  assert.ok(r.contract.includes('"cheatsheet"') || r.contract.includes('"cheatSheet"'));
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/prompt-contract.test.cjs`
Expected: FAIL because `VERSION` is 3, `STUDY_NOTE.writerContract` lacks `table`, and `REVIEW_PACK` is undefined.

- [ ] **Step 3: Implement the contract changes**

In `desktop/prompt-contract.cjs`:
- Set `const VERSION = 4`.
- Replace the `STUDY_NOTE` body/detail/comparison/limits/kinds strings with the values in spec §5.
- `STUDY_NOTE.limits` must include `minNotes: 10`, `maxNotes: 18`, `comparisons: [0, 6]`, `maxVisualBlocks: 2`, `maxTableColumns: 4`, `maxTableRows: 6`, `minFlowNodes: 3`, `maxFlowNodes: 7`, `maxProseChars: 800`.
- Add `STUDY_NOTE.sectionKinds = Object.freeze(['paragraph', 'bullets', 'steps', 'table', 'flow'])`.
- Add `STUDY_NOTE.kinds['比较'] = '概念'` and `STUDY_NOTE.kinds['实验'] = '例题'`.
- Add frozen `REVIEW_PACK` with `system`, `task`, `quality`, `contract`; contract returns the nine arrays in spec §6.5 and requires `sourceIds` on every item.
- Export `REVIEW_PACK`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/prompt-contract.test.cjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add desktop/prompt-contract.cjs tests/prompt-contract.test.cjs
git commit -m "feat: add rich note and review pack prompt contracts"
```

---

### Task 2: Rich card normalization and serialization

**Files:**
- Modify: `desktop/study-notes.cjs`
- Test: `tests/study-notes.test.cjs`

**Interfaces:**
- Consumes: `promptContract.STUDY_NOTE` from Task 1.
- Produces:
  - `normalizeSections(raw)` → `Array<{heading:string, kind:'paragraph'|'bullets'|'steps'|'table'|'flow', items:string[], columns?:string[], rows?:string[][]}>`
  - `serializeNote(block)` → `string` with Markdown tables and `A → B → C` flow lines
  - `normalizeBlock(raw, note, quote)` → block with `priority:1|2|3` and normalized `sections`
  - `detailsFor(block, {quotes, byKey})` → only long derivations, source quotes, links, doubts; no terms/example/confusion/cues/questions
  - `normalizeExtras(raw, blocks, framework, fallbackIds)` → accepts 0 comparisons

- [ ] **Step 1: Write the failing test**

Append to `tests/study-notes.test.cjs`:

```js
test('table and flow sections are normalized with structural limits', () => {
  const sections = study.normalizeSections({sections: [
    {heading: '比较', kind: 'table', columns: ['维度', 'A', 'B'], rows: [['场所', '细胞质', '细胞核'], ['方向', '出', '入']]},
    {heading: '过程', kind: 'flow', items: ['信号肽', 'SRP 识别', '核糖体停靠', '移位子']},
    {heading: '坏表', kind: 'table', columns: ['维度', 'A'], rows: [['只有一列']]},
  ]});
  assert.equal(sections.length, 2);
  assert.deepEqual(sections[0].rows, [['场所', '细胞质', '细胞核'], ['方向', '出', '入']]);
  assert.deepEqual(sections[1].items, ['信号肽', 'SRP 识别', '核糖体停靠', '移位子']);
});

test('flow arrows are stripped so the renderer does not double them', () => {
  const [section] = study.normalizeSections({sections: [
    {heading: '途径', kind: 'flow', items: ['A→B', 'B -> C', 'C ⇒ D']},
  ]});
  assert.deepEqual(section.items, ['A', 'B', 'C', 'D']);
});

test('serializeNote emits a table and an arrow line', () => {
  const text = study.serializeNote({core: '核心。', sections: [
    {heading: '比较', kind: 'table', columns: ['维度', 'A', 'B'], rows: [['场所', '质', '核']]},
    {heading: '过程', kind: 'flow', items: ['A', 'B', 'C']},
  ]});
  assert.ok(text.includes('| 维度 | A | B |'));
  assert.ok(text.includes('A → B → C'));
});

test('detailsFor no longer repeats terms, examples, confusion, cues or questions', () => {
  const details = study.detailsFor({terms: [{term: 'TOM20', meaning: '受体'}], example: {text: '实验'}, confusion: '易混', cues: ['线索'], questions: [{q: '问', a: '答'}]}, {quotes: []});
  assert.equal(details, '');
});

test('extras accepts zero comparisons instead of forcing four', () => {
  const extras = study.normalizeExtras({comparisons: []}, [], {nodes: []}, []);
  assert.deepEqual(extras.comparisons, []);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/study-notes.test.cjs`
Expected: FAIL because `normalizeSections` drops table/flow, `serializeNote` has no table output, `detailsFor` still emits details, and `normalizeExtras` may behave differently.

- [ ] **Step 3: Implement normalization and serialization**

In `desktop/study-notes.cjs`:
- Export `normalizeSections`, `normalizeBlock`, `serializeNote`, `detailsFor`.
- `normalizeSections`:
  - Accept `kind` from `STUDY.sectionKinds`.
  - `table`: `columns` 2–4 non-empty strings; `rows` 2–6 arrays; each row length equals columns; drop rows with empty cells; drop section if invalid.
  - `flow`: flatten items, strip `→`, `⇒`, `->`, `—>`; require 3–7 non-empty nodes; drop otherwise.
  - `bullets`/`steps`: 2–5 items as today; `paragraph`: 1–3 items.
- `serializeNote`: table → Markdown table; flow → single paragraph `A → B → C`; others as today.
- `normalizeBlock`: accept new kinds via `STUDY.kinds`; `priority = [1,2,3].includes(Number(raw.priority)) ? Number(raw.priority) : 2`; keep `sections`.
- `detailsFor`: remove terms/example/confusion/cues/questions blocks; keep `termWarnings`, `课堂原句`, `知识联系`.
- Delete `fallbackComparisons` and the `## 横向对比` per-card append in `run`.
- Remove the comparison-repair retry block and `comparisons < 4` from `extrasComplete`.
- In `writerMessages` remove `comparisonHints` payload and `detail`/`comparison` quality text that says tables go in expandedDetails.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/study-notes.test.cjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add desktop/study-notes.cjs tests/study-notes.test.cjs
git commit -m "feat: normalize table and flow sections in study notes"
```

---

### Task 3: Structural budget and structure checks

**Files:**
- Modify: `desktop/card-length.cjs`
- Modify: `desktop/card-structure.cjs`
- Test: `tests/card-length.test.cjs`
- Test: `tests/card-structure.test.cjs`

**Interfaces:**
- Consumes: `block.sections` from Task 2.
- Produces:
  - `cardLength.DEFAULT_LIMIT === 1000`
  - `cardLength.proseLength(text)` → visible characters excluding Markdown table rows
  - `cardLength.apply(blocks, {limit})` → never moves table/flow sections
  - `cardStructure.check(input, {kind, title, sections})` → issues with codes `missing-comparison-table`, `invalid-table`, `invalid-flow`, `dense-section`, `too-many-visuals`
  - `cardStructure.checkMany(blocks)` passes `block.sections`

- [ ] **Step 1: Write the failing tests**

Append to `tests/card-length.test.cjs`:

```js
test('cards with a table or flow are not auto-folded', () => {
  const card = {text: '核心。\n\n## 比较\n| 维度 | A | B |\n| --- | --- | --- |\n| 场所 | 质 | 核 |', sections: [{heading: '比较', kind: 'table'}]};
  const report = lengths.apply([card]);
  assert.equal(report, 0);
  assert.equal(card.expandedDetails, undefined);
});

test('prose-only over 1000 characters is still foldable', () => {
  const card = {text: '核心。\n\n## 机制\n' + '步骤内容。'.repeat(300)};
  assert.equal(lengths.apply([card]), 1);
  assert.ok(lengths.proseLength(card.text) <= 1000);
});
```

Append to `tests/card-structure.test.cjs`:

```js
test('comparison cards require a valid table', () => {
  const issues = structure.check('核心。\n\n## 比较\n只有文字。', {kind: '比较', title: 'A与B的比较'});
  assert.ok(issues.some(issue => issue.code === 'missing-comparison-table'));
});

test('flow must have 3 to 7 nodes', () => {
  const issues = structure.check('核心。\n\n## 过程\nA → B', {kind: '机制', title: '信号转导', sections: [{heading: '过程', kind: 'flow', items: ['A', 'B']}]});
  assert.ok(issues.some(issue => issue.code === 'invalid-flow'));
});

test('structured sections win over Markdown parsing', () => {
  const issues = structure.check('核心。\n\n## 比较\n| a |\n| --- |\n| b |', {kind: '比较', title: 'A与B', sections: [{heading: '比较', kind: 'table', columns: ['维度', 'A', 'B'], rows: [['场所', '质', '核']]}]});
  assert.ok(!issues.some(issue => issue.code === 'missing-comparison-table'));
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test tests/card-length.test.cjs tests/card-structure.test.cjs`
Expected: FAIL because `proseLength` is missing, `DEFAULT_LIMIT` is 700, and structure checks ignore `sections`.

- [ ] **Step 3: Implement the budget and checks**

In `desktop/card-length.cjs`:
- Set `DEFAULT_LIMIT = 1000`.
- Add `proseLength(text)` that drops lines matching `^\s*\|.*\|\s*$`.
- `apply(blocks, {limit})` returns 0 without changing a block when `block.sections` contains `table` or `flow`.
- Keep `splitCard` for legacy text; call it only when no visual section.

In `desktop/card-structure.cjs`:
- Add `比较` and `实验` skeletons.
- `check(input, {kind, title, sections})`: if `sections` is an array, use it for section count, table and flow checks; otherwise parse Markdown.
- Add `missing-comparison-table` whenever `kind === '比较'` and no table.
- Add `invalid-table` when columns < 2, rows < 2, row length mismatch, or empty cell.
- Add `invalid-flow` when flow nodes < 3 or > 7.
- Add `dense-section` when a prose section exceeds 220 visible characters (excluding table/flow).
- Add `too-many-visuals` when table + flow count > 2.
- `checkMany(blocks)` passes `sections: block.sections`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test tests/card-length.test.cjs tests/card-structure.test.cjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add desktop/card-length.cjs desktop/card-structure.cjs tests/card-length.test.cjs tests/card-structure.test.cjs
git commit -m "feat: replace hard character cap with structural budgets"
```

---

### Task 4: Worker rich card document builder

**Files:**
- Modify: `worker/card_presentation.py`
- Modify: `worker/note_document.py`
- Test: `tests/test_card_presentation.py` (create)

**Interfaces:**
- Consumes: block dict with `text`, `sections`, `terms`, `example`, `confusion`, `cues`, `questions`, `links`, `doubts`, `evidenceQuotes`, `expandedDetails`.
- Produces:
  - `card_presentation.document(s, block, lesson_id, enabled=False, existing=None, layout=True, rich=False)` → content doc
  - `card_presentation.rich_document(s, block, lesson_id, existing=None)` → content doc with `table`, flow paragraphs (`attrs.field='flow'`), `noteCues`, callout nodes
  - `note_document.normalize_content(node)` preserves `attrs.field`

- [ ] **Step 1: Write the failing test**

Create `tests/test_card_presentation.py` with a real `Store` fixture:

```python
import tempfile
import unittest
from pathlib import Path
from worker.main import Store


class CardPresentationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parents[1] / '.test-artifacts')
        self.store = Store(Path(self.temp.name) / 'library')

    def tearDown(self):
        self.store.db.close()
        self.temp.cleanup()

    def block(self):
        return {
            'title': '信号肽引导核糖体到内质网', 'text': '核心结论。\n\n## 步骤\nA → B → C',
            'sections': [
                {'heading': '比较', 'kind': 'table', 'columns': ['维度', 'A', 'B'], 'rows': [['场所', '质', '核']]},
                {'heading': '步骤', 'kind': 'flow', 'items': ['A', 'B', 'C']},
            ],
            'terms': [{'term': 'SRP', 'meaning': '信号识别颗粒'}],
            'example': {'kind': '实验', 'text': '无细胞系统实验'},
            'confusion': '错误理解 → 正确理解 → 为什么',
            'cues': ['SRP 识别什么？'], 'questions': [{'q': 'SRP 做什么？', 'a': '识别信号肽'}],
            'links': [], 'doubts': [], 'evidenceQuotes': [], 'expandedDetails': '',
        }

    def test_rich_document_contains_table_flow_and_direct_study_fields(self):
        doc = self.store.card_presentation.rich_document(self.store, self.block(), 'lesson')
        types = [node['type'] for node in doc['content']]
        self.assertIn('table', types)
        self.assertTrue(any(node.get('attrs', {}).get('field') == 'flow' for node in doc['content']))
        self.assertIn('noteCues', types)
        fields = [node.get('attrs', {}).get('field') for node in doc['content']]
        for field in ('terms', 'example', 'confusion'):
            self.assertIn(field, fields)

    def test_rich_document_does_not_fold_a_table_into_details(self):
        block = self.block()
        block['text'] = '核心。\n\n' + '\n\n'.join('## 小节\n' + ('内容。' * 200) for _ in range(4))
        doc = self.store.card_presentation.rich_document(self.store, block, 'lesson')
        self.assertTrue(any(node['type'] == 'table' for node in doc['content']))
        self.assertFalse(any(node['type'] == 'noteDetails' and '展开完整解释' in node.get('attrs', {}).get('title', '') for node in doc['content']))
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node scripts/python.cjs -m unittest discover -s tests -p test_card_presentation.py -v`
Expected: FAIL because `rich_document` does not exist.

- [ ] **Step 3: Implement the rich builder**

In `worker/card_presentation.py`:
- Add `def rich_document(s, block, lesson_id, existing=None):`
  - Start from `s.cloud_store.note_document.document(block['text'])` or `existing`.
  - Do not call `fold()`.
  - For each section with `kind == 'flow'`, replace the matching heading's following paragraph with `attrs={'field':'flow'}` (text `A → B → C`).
  - Append terms as `heading('关键术语')` + `bulletList` with `attrs={'field':'terms'}`.
  - Append example as `heading('例子 / 实验')` + `paragraph` with `attrs={'field':'example'}`.
  - Append confusion as `heading('常见混淆')` + `paragraph` with `attrs={'field':'confusion'}`.
  - Append `noteCues` node with `content=[bulletList]`.
  - Append `heading('自测')` + one `noteDetails` per question.
  - Append links and doubts if present.
  - Append `expandedDetails` only when it contains long derivation / source material.
- Extend `document(..., rich=False)`: when `rich` is true, call `rich_document`.
- Keep legacy path unchanged.

In `worker/note_document.py`:
- Ensure `normalize_content` preserves `attrs` (including `field`) and does not strip `noteCues` or flow paragraphs.

- [ ] **Step 4: Run test to verify it passes**

Run: `node scripts/python.cjs -m unittest discover -s tests -p test_card_presentation.py -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add worker/card_presentation.py worker/note_document.py tests/test_card_presentation.py
git commit -m "feat: build rich note card documents"
```

---

### Task 5: Worker persistence, priority, and validation

**Files:**
- Modify: `worker/notes_store.py`
- Modify: `worker/unit_cards.py`
- Modify: `worker/cloud_store.py`
- Modify: `worker/card_store.py`
- Modify: `worker/main.py`
- Test: `tests/test_cloud.py`
- Test: `tests/test_cards.py`

**Interfaces:**
- Consumes: `rich_document` from Task 4.
- Produces:
  - `cloud_store.snapshot` sets `richCardVersion=1` for notes.
  - `card_metadata.priority INTEGER NOT NULL DEFAULT 2`.
  - `card_store.decorate` exposes `block['priority']`.
  - `validate_result` accepts kinds `概念/结构/功能/机制/比较/实验/推导/例题` and normalizes `priority`.
  - `evidenceQuotes` remains optional.

- [ ] **Step 1: Write the failing tests**

Append to `tests/test_cloud.py`:

```python
def test_review_note_kinds_accept_comparison_and_experiment(self):
    result = {'blocks': [{'title': '比较', 'kind': '比较', 'text': '正文', 'sourceIds': ['s1'], 'priority': 4}], 'summary': []}
    out = cloud_store.validate_result({'action': 'notes', 'evidence': [{'id': 's1'}]}, result)
    self.assertEqual(out['blocks'][0]['kind'], '比较')
    self.assertEqual(out['blocks'][0]['priority'], 2)
```

Append to `tests/test_cards.py`:

```python
def test_card_priority_defaults_to_two_and_round_trips(self):
    course = self.store.create_course('优先级')
    lesson = self.store.create_lesson(course['id'], '课次')
    block_id = 'b' * 32
    content = json.dumps({'type': 'doc', 'content': [{'type': 'paragraph', 'content': [{'type': 'text', 'text': '正文'}]}]})
    with self.store.db:
        self.store.db.execute(
            "INSERT INTO blocks(id,lesson_id,title,kind,content,sources,position,version,source_stale,updated) VALUES(?,?,?,?,?,?,?,?,?,?)",
            (block_id, lesson['id'], '标题', '概念', content, '[]', 0, 1, 0, '2026-11-09'))
        self.store.db.execute(
            "INSERT INTO card_metadata(block_id,section,topic_key,textbook_section,priority) VALUES(?,?,?,?,?)",
            (block_id, '课堂知识', 'topic-1', '', 3))
    block = {'id': block_id, 'title': '标题', 'kind': '概念', 'content': content}
    self.store.card_store.decorate(self.store, block)
    self.assertEqual(block['priority'], 3)
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node scripts/python.cjs -m unittest discover -s tests -p "test_cloud.py" -v`
Run: `node scripts/python.cjs -m unittest discover -s tests -p "test_cards.py" -v`
Expected: FAIL because new kinds are rejected and `priority` is missing.

- [ ] **Step 3: Implement persistence and validation**

- `worker/card_store.py`: add `priority INTEGER NOT NULL DEFAULT 2` to `card_metadata`; migrate existing DBs via `PRAGMA table_info` check; `decorate` adds `block['priority'] = row['priority'] if row else 2`.
- `worker/main.py` `lesson()`: after `card_store.decorate`, ensure `block.setdefault('priority', 2)`.
- `worker/notes_store.py` / `worker/unit_cards.py`: pass `rich=bool(snap.get('richCardVersion'))` to `card_presentation.document`; save `priority` into `card_metadata`.
- `worker/cloud_store.py`: for notes snapshots set `result['richCardVersion'] = 1`; `validate_result` allow new kinds; normalize `priority` with `int` fallback 2; do not require `evidenceQuotes`.
- Keep `evidenceStatus='source_location'` when no quotes.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node scripts/python.cjs -m unittest discover -s tests -p "test_cloud.py" -v`
Run: `node scripts/python.cjs -m unittest discover -s tests -p "test_cards.py" -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add worker/notes_store.py worker/unit_cards.py worker/cloud_store.py worker/card_store.py worker/main.py tests/test_cloud.py tests/test_cards.py
git commit -m "feat: persist rich cards and card priority"
```

---

### Task 6: Frontend rich card rendering

**Files:**
- Modify: `frontend/types.ts`
- Modify: `frontend/NoteContent.tsx`
- Modify: `frontend/App.tsx`
- Modify: `frontend/Editor.tsx`
- Modify: `frontend/theme.css`
- Modify: `frontend/redesign.css`

**Interfaces:**
- Consumes: content nodes from Task 4.
- Produces:
  - `RichContent` renders `attrs.field='flow'` paragraphs as `.note-flow` with `.note-flow-node` and `.note-flow-arrow`.
  - `RichContent` renders `noteCues` as `<aside className="note-cue">`.
  - `RichContent` adds `note-callout-terms/example/confusion` classes for `attrs.field`.
  - `BlockEditor` preserves `field` and `noteCues`.

- [ ] **Step 1: Write the failing verification**

Run: `npm run build`
Expected: PASS today; use the E2E in Task 10 for behavior. This task adds no unit test; its gate is the build plus Task 10's desktop assertions.

- [ ] **Step 2: Implement types and rendering**

`frontend/types.ts`:
- Add `field?: string` to `RichNode.attrs` if the type does not already allow arbitrary attrs.
- Add `priority?: 1|2|3` to `Block` (optional so old fixtures and legacy API payloads still type-check).
- Add `ReviewPack` types from spec §6.5.

`frontend/NoteContent.tsx`:
- In `RichContent`, before the generic paragraph branch:
  - if `node.type === 'noteCues'` render `<aside className="note-cue"><h3>回忆线索</h3>{children}</aside>`.
  - if `node.type === 'paragraph' && node.attrs?.field === 'flow'`, split the rendered text on `→` and render spans/arrows.
  - for `paragraph/bulletList/orderedList` with `attrs.field`, add `note-callout-<field>` class.

`frontend/App.tsx`:
- When a block content contains a `noteCues` node, render main content and cue aside in a `.note-card-grid`; otherwise render normally.
- Add a small priority badge `★★★/★★/★` next to the card title.

`frontend/Editor.tsx`:
- Add `field` to `NoteBlockMeta` global attributes for `heading`, `paragraph`, `bulletList`, `orderedList`.
- Add `NoteCues` TipTap node mirroring `NoteDetails`:
  - name `noteCues`, group `block`, content `bulletList+`.
  - render `<aside data-note-cues class="note-cue">`.
- Add it to the editor extension list.

`frontend/theme.css` / `redesign.css`:
- `.note-flow`, `.note-flow-node`, `.note-flow-arrow`, `.note-cue`, `.note-callout-terms`, `.note-callout-example`, `.note-callout-confusion`, `.note-card-grid`.
- Mobile: cue stacks below; flow wraps.

- [ ] **Step 3: Verify the build**

Run: `npm run build`
Expected: PASS with no TypeScript errors.

- [ ] **Step 4: Commit**

```bash
git add frontend/types.ts frontend/NoteContent.tsx frontend/App.tsx frontend/Editor.tsx frontend/theme.css frontend/redesign.css
git commit -m "feat: render flow, cues and callouts in note cards"
```

---

### Task 7: Summary page becomes course-level only

**Files:**
- Modify: `frontend/StudyPack.tsx`
- Modify: `frontend/RevisionPages.tsx`

**Interfaces:**
- Consumes: notes job `result.summary` with `本课导航`, `本课总结`, `横向对比`, `常见混淆`, `考试型自测`, `复习计划`, `覆盖与出处`.
- Produces: `StudyPack` renders only navigation, synthesis, comparisons, review plan, coverage; no per-card terms/example/confusion/cues/questions.

- [ ] **Step 1: Write the failing assertion**

Add to `tests/study-notes-desktop.cjs` (or its own test) a check that the summary page does not render `.study-note` cards and does render `复习计划` and `覆盖与出处`. The test will be completed in Task 12; this task can use a temporary manual check.

- [ ] **Step 2: Implement**

`frontend/StudyPack.tsx`:
- Remove the `核心笔记` section and `StudyCard` usage from the summary page.
- Remove per-card `terms/example/confusion/cues/questions` rendering from the summary page.
- Add `复习计划` section parsing `summary.find(title === '复习计划')`.
- Add `覆盖与出处` section parsing `summary.find(title === '覆盖与出处')`.
- Keep `本课导航`, `本课总结`, `横向对比`, `常见混淆`.
- When `comparisons.length === 0`, render no empty comparison section.
- `考试型自测` moves to the review page (Task 10); do not render it here.

`frontend/RevisionPages.tsx`:
- `Summary` continues to pass the latest adopted notes job.

- [ ] **Step 3: Verify build and manual page**

Run: `npm run build`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add frontend/StudyPack.tsx frontend/RevisionPages.tsx
git commit -m "feat: keep summary page at course level"
```

---

### Task 8: Review pack generator

**Files:**
- Create: `desktop/review-pack.cjs`
- Test: `tests/review-pack.test.cjs`

**Interfaces:**
- Consumes: `promptContract.REVIEW_PACK` from Task 1; `snap.evidence`, `snap.blocks`, `snap.lessons`.
- Produces:
  - `policyVersion = 1`
  - `messages(snap, common)` → provider messages
  - `normalize(raw, {lessonId, evidence})` → `ReviewPack`
  - `aggregate(packs, lessons)` → `ReviewPack` for a course
  - `isStale(pack, notesJobId, fingerprint)` → `boolean`

- [ ] **Step 1: Write the failing test**

Create `tests/review-pack.test.cjs`:

```js
const test = require('node:test');
const assert = require('node:assert/strict');
const review = require('../desktop/review-pack.cjs');

const evidence = [{id: 's1', text: '信号肽被 SRP 识别，核糖体停靠到内质网。'}];

test('normalizes six question types and clamps stars', () => {
  const pack = review.normalize({
    priority: [{topic: '信号肽', lesson: 'L1', chapter: '第6章', stars: 9, types: ['名词解释'], sourceIds: ['s1']}],
    termsEnZh: [{en: 'signal peptide', zh: '信号肽', stars: 3, sourceIds: ['s1']}],
    definitions: [{term: '信号肽', definition: 'N端序列', points: ['疏水核心'], function: '引导到 ER', stars: 3, sourceIds: ['s1']}],
    mcq: [{q: 'SRP 识别什么？', options: ['A', 'B', 'C', 'D'], answer: 0, explanation: '识别信号肽', stars: 3, sourceIds: ['s1']}],
    fill: [{q: '信号肽被____识别。', answers: ['SRP'], explanation: 'SRP 是信号识别颗粒', stars: 3, sourceIds: ['s1']}],
    judge: [{q: 'SRP 是内质网膜受体。', answer: false, why: 'SRP 受体是 DP', stars: 3, sourceIds: ['s1']}],
    short: [{q: '简述信号肽引导过程。', points: ['SRP 识别', '核糖体停靠'], answer: 'SRP 识别信号肽并暂停翻译，核糖体停靠到内质网，翻译在移位子处继续。', stars: 3, sourceIds: ['s1']}],
    comparisons: [], cheatSheet: [{label: 'SRP', value: '信号识别颗粒', stars: 3, sourceIds: ['s1']}],
  }, {lessonId: 'L1', evidence});
  assert.equal(pack.priority[0].stars, 3);
  assert.equal(pack.mcq[0].answer, 0);
  assert.equal(pack.fill[0].answers[0], 'SRP');
});

test('course aggregation dedupes by normalized prompt and keeps the higher stars', () => {
  const a = {lessonId: 'L1', priority: [], termsEnZh: [], definitions: [], mcq: [{q: 'A 是什么？', options: ['1','2','3','4'], answer: 0, explanation: '', stars: 2, sourceIds: ['s1']}], fill: [], judge: [], short: [], comparisons: [], cheatSheet: []};
  const b = {lessonId: 'L2', priority: [], termsEnZh: [], definitions: [], mcq: [{q: 'A是什么?', options: ['1','2','3','4'], answer: 0, explanation: '', stars: 3, sourceIds: ['s1']}], fill: [], judge: [], short: [], comparisons: [], cheatSheet: []};
  const merged = review.aggregate([a, b], [{id: 'L1'}, {id: 'L2'}]);
  assert.equal(merged.mcq.length, 1);
  assert.equal(merged.mcq[0].stars, 3);
});

test('stale detection compares notes job id and fingerprint', () => {
  const pack = {meta: {notesJobId: 'j1', notesFingerprint: 'f1'}};
  assert.equal(review.isStale(pack, 'j1', 'f1'), false);
  assert.equal(review.isStale(pack, 'j2', 'f1'), true);
  assert.equal(review.isStale(pack, 'j1', 'f2'), true);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/review-pack.test.cjs`
Expected: FAIL because `desktop/review-pack.cjs` does not exist.

- [ ] **Step 3: Implement the module**

`desktop/review-pack.cjs`:
- `messages(snap, common)` uses `promptContract.stage({base: common, system: REVIEW_PACK.system, quality: REVIEW_PACK.quality, task: REVIEW_PACK.task, contract: REVIEW_PACK.contract, payload: {lessons: snap.lessons, blocks: snap.blocks, evidence: snap.evidence}})`.
- `normalize`:
  - Validate each array; drop items without `sourceIds` that are not in `evidence`.
  - Clamp `stars` to 1/2/3; default 2.
  - MCQ: exactly 4 non-empty options, integer answer 0–3.
  - Fill: answers count equals blank count (`____` occurrences); if mismatch, drop.
  - Judge: `answer` boolean and `why` non-empty.
  - Short: 1–6 points.
  - Table: columns 2–4, rows 2–6, consistent width.
  - Dedupe by normalized prompt/term/label within the pack.
- `aggregate(packs, lessons)`:
  - Order by `lessons` id.
  - Concatenate arrays, dedupe normalized text, keep higher stars.
  - Set `meta` with `lessonIds`, `generatedAt`.
- `isStale(pack, notesJobId, fingerprint)` compares `pack.meta`.
- Export `policyVersion`, `messages`, `normalize`, `aggregate`, `isStale`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/review-pack.test.cjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add desktop/review-pack.cjs tests/review-pack.test.cjs
git commit -m "feat: add six-type review pack generator"
```

---

### Task 9: Review pack cloud action and worker validation

**Files:**
- Modify: `desktop/cloud.cjs`
- Modify: `worker/cloud_store.py`
- Test: `tests/cloud-provider.test.cjs`
- Test: `tests/test_review_pack.py` (create)
- Test: `tests/test_cloud.py`

**Interfaces:**
- Consumes: `reviewPack.messages` / `reviewPack.normalize` from Task 8.
- Produces:
  - `cloud.launch({action:'review_pack', lessonId?, courseId?, lessonIds?})`
  - `snap.action === 'review_pack'` with `evidence`, `blocks`, `lessons`, `richCardVersion`
  - `validate_result` for `review_pack` returns normalized pack or raises on bad shape.

- [ ] **Step 1: Write the failing tests**

Append to `tests/cloud-provider.test.cjs`:

```js
test('review pack action builds one batch and reserves one model call', async () => {
  const h = harness('review_pack', async () => response({
    usage: {prompt_tokens: 100, completion_tokens: 50},
    choices: [{finish_reason: 'stop', message: {content: '{}'}}],
  }), audio, {
    blocks: [{id: 'b1', title: '标题', text: '正文', sourceIds: ['source-1'], chapter: '第一章'}],
  });
  const quote = await h.cloud.prepare({action: 'review_pack'});
  assert.equal(quote.action, 'review_pack');
  assert.equal(quote.batchCount, 1);
  assert.ok(quote.reserved > 0);
});
```

Create `tests/test_review_pack.py`:

```python
import unittest
from worker import cloud_store


class ReviewPackValidationTests(unittest.TestCase):
    def snap(self):
        return {'action': 'review_pack', 'evidence': [{'id': 's1'}], 'blocks': [{'id': 'b1', 'sourceIds': ['s1']}], 'lessons': [{'id': 'L1'}]}

    def test_valid_review_pack_passes(self):
        result = {'priority': [], 'termsEnZh': [], 'definitions': [], 'mcq': [], 'fill': [], 'judge': [], 'short': [], 'comparisons': [], 'cheatSheet': []}
        out = cloud_store.validate_result(self.snap(), result)
        self.assertEqual(out['mcq'], [])

    def test_mcq_with_five_options_is_rejected(self):
        result = {'priority': [], 'termsEnZh': [], 'definitions': [], 'mcq': [{'q': 'x', 'options': ['1','2','3','4','5'], 'answer': 0, 'explanation': '', 'stars': 3, 'sourceIds': ['s1']}], 'fill': [], 'judge': [], 'short': [], 'comparisons': [], 'cheatSheet': []}
        with self.assertRaises(ValueError):
            cloud_store.validate_result(self.snap(), result)
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test tests/cloud-provider.test.cjs`
Run: `node scripts/python.cjs -m unittest discover -s tests -p test_review_pack.py -v`
Expected: FAIL because the action and validator branch do not exist.

- [ ] **Step 3: Implement the action**

`desktop/cloud.cjs`:
- Add `instructions.review_pack = promptContract.REVIEW_PACK.task`.
- Add `else if (action === 'review_pack') { maxTokens = 16384; messages = reviewPack.messages(snap, common); inputTokens = Buffer.byteLength(JSON.stringify(messages), 'utf8') + 512; }`.
- `requestBatches`/`reserved`: one call.
- Warning text: “复习包只使用已采用笔记中的课堂证据；课程级只汇总已生成的课次包。”
- Import `review-pack.cjs` at top.

`worker/cloud_store.py`:
- `snapshot`: treat `review_pack` like `notes` for materials/blocks; target lesson or course; include `richCardVersion=1`, `lessons`.
- `validate_result`: add `review_pack` branch with the shape checks from Task 8.
- `cloud_store.snapshot` action selection: `if action == 'review_pack'` reads `p['lessonId']` or `p['courseId']`/`p['lessonIds']`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test tests/cloud-provider.test.cjs`
Run: `node scripts/python.cjs -m unittest discover -s tests -p test_review_pack.py -v`
Run: `node scripts/python.cjs -m unittest discover -s tests -p test_cloud.py -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add desktop/cloud.cjs worker/cloud_store.py tests/cloud-provider.test.cjs tests/test_review_pack.py tests/test_cloud.py
git commit -m "feat: generate review packs through the cloud job pipeline"
```

---

### Task 10: ReviewPack frontend page

**Files:**
- Create: `frontend/ReviewPack.tsx`
- Modify: `frontend/RevisionPages.tsx`
- Modify: `frontend/App.tsx`
- Modify: `frontend/types.ts`
- Modify: `frontend/theme.css`
- Modify: `frontend/redesign.css`
- Test: `tests/review-pack-desktop.cjs` (create)

**Interfaces:**
- Consumes: `CloudJob.result` as `ReviewPack` from Task 9.
- Produces:
  - `ReviewPackPage({course, lessonId, revision, onLaunch, onError})`
  - scope `'course' | 'lesson'`
  - toolbar `隐藏答案自测`, `只看 ★★★`, `打印 / 存 PDF`
  - sections in spec §5.10
  - CSS classes `.review-pack-page`, `.review-hide-answers`, `.review-only-top`, `.review-answer`, `.review-toc`, `.review-progress`

- [ ] **Step 1: Write the failing E2E**

Create `tests/review-pack-desktop.cjs` following the existing desktop E2E harness:
- Launch the app with a fixture course/lesson and a mocked `review_pack` job.
- Assert the page renders `考前优先级`, `名词英译汉`, `名词解释`, `选择题`, `填空题`, `判断题`, `简答题`, `易混对比表`, `考试型自测`, `考前 30 分钟`.
- Click `隐藏答案自测`, assert `.review-answer` count visible is 0.
- Click `只看 ★★★`, assert `[data-priority="2"]` hidden and focus count text.
- Resize to mobile and assert no horizontal overflow.
- Use print media emulation and assert answers visible, toolbar hidden.

- [ ] **Step 2: Run test to verify it fails**

Run: `node tests/review-pack-desktop.cjs`
Expected: FAIL because the page does not exist.

- [ ] **Step 3: Implement the page**

`frontend/ReviewPack.tsx`:
- Fetch `cloud.list` without a target once, then filter `action === 'review_pack'` by the current course’s lesson IDs; pick the latest adopted pack per lesson. Also pick the latest adopted `notes` job for `考试型自测`.
- Scope toggle; lesson scope filters `target === lessonId`; course scope aggregates the latest pack for every lesson in the course.
- Render `考试型自测` from the notes job `result.summary` item titled `考试型自测`; answers in `.review-answer` details.
- If a lesson pack is missing, show a per-lesson “未生成” row and a button using `onLaunch({action:'review_pack', lessonId})`; do not block other lessons.
- If stale, show a warning with a regenerate action.
- Render the eleven sections in order; use `data-priority={item.stars}` on every item.
- MCQ: options with `.review-option`, correct option `.correct`.
- Answer elements: `.review-answer`.
- Toolbar state on the page root: `review-hide-answers`, `review-only-top`.
- Progress bar from `scroll`; TOC from `IntersectionObserver`.
- `window.print()`.

`frontend/RevisionPages.tsx`:
- Replace `ReviewQuiz` export with a wrapper `ReviewPage` that renders `<ReviewPackPage>` and keeps the existing AI quiz generator below.
- Keep the old quiz generator logic in a `QuizGenerator` component.

`frontend/App.tsx`:
- Tab label `复习测试` → `考前复习`; view id stays `'tests'`.

`frontend/theme.css` / `redesign.css`:
- Page layout, toolbar, progress, TOC, section cards, print media rules from spec.

- [ ] **Step 4: Run test to verify it passes**

Run: `node tests/review-pack-desktop.cjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/ReviewPack.tsx frontend/RevisionPages.tsx frontend/App.tsx frontend/types.ts frontend/theme.css frontend/redesign.css tests/review-pack-desktop.cjs
git commit -m "feat: add course and lesson review pack page"
```

---

### Task 11: Review cards use rich card fields

**Files:**
- Modify: `worker/review_cards.py`
- Modify: `frontend/ReviewCards.tsx`
- Test: `tests/atomic-review-desktop.cjs`
- Test: `tests/test_cards.py`

**Interfaces:**
- Consumes: cards with `priority`, `terms`, `cues`, `questions`.
- Produces: atomic items tagged with `importance` from card priority; terms/cues/questions used before Markdown fallback.

- [ ] **Step 1: Write the failing test**

Add to `tests/test_cards.py`:

```python
def test_atomic_items_prefer_structured_questions_and_priority(self):
    from worker import review_cards
    content = json.dumps({'type': 'doc', 'content': [
        {'type': 'heading', 'content': [{'type': 'text', 'text': '步骤'}]},
        {'type': 'paragraph', 'content': [{'type': 'text', 'text': 'SRP 识别信号肽，核糖体停靠到内质网，翻译继续进行。'}]},
    ]})
    block = {
        'id': 'b' * 32, 'title': '信号肽引导', 'kind': '机制', 'priority': 3, 'sources': '[]',
        'content': content,
        'questions': [{'q': 'SRP 做什么？', 'a': '识别信号肽'}],
        'cues': ['SRP 识别什么？'],
        'terms': [{'term': 'SRP', 'meaning': '信号识别颗粒'}],
    }
    items = review_cards._candidates_for_block(self.store, block)
    self.assertEqual(items[0]['importance'], 'core')
    self.assertTrue(any(item['prompt'] == 'SRP 做什么？' for item in items))
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node scripts/python.cjs -m unittest discover -s tests -p "test_cards.py" -v`
Expected: FAIL because atomic generation still parses only Markdown.

- [ ] **Step 3: Implement**

`worker/review_cards.py`:
- When building items, read `block['priority']` → `importance` (`3→core`, `2→supporting`, `1→background`).
- Prefer `block['questions']` for `qa`, `block['cues']` for `cloze`, `block['terms']` for term questions; fall back to existing Markdown extraction.
- Keep the existing 15–25 item target.

`frontend/ReviewCards.tsx`:
- Show a `★★★` badge for `importance === 'core'`.
- No other layout change.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node scripts/python.cjs -m unittest discover -s tests -p "test_cards.py" -v`
Run: `node tests/atomic-review-desktop.cjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add worker/review_cards.py frontend/ReviewCards.tsx tests/test_cards.py tests/atomic-review-desktop.cjs
git commit -m "feat: generate atomic review items from rich cards"
```

---

### Task 12: Release gate, build, and sample verification

**Files:**
- Modify: `scripts/test-release.cjs`
- Modify: `tests/study-notes-desktop.cjs`
- Test: all suites

**Interfaces:**
- Consumes: all previous tasks.
- Produces: release gate runs `tests/review-pack-desktop.cjs`; `npm run test:release` and `npm run build` pass.

- [ ] **Step 1: Add the new E2E to the release gate**

In `scripts/test-release.cjs`, add:

```js
run('Review pack desktop flow',[path.join('tests','review-pack-desktop.cjs')]);
```

- [ ] **Step 2: Extend the study-notes desktop assertions**

In `tests/study-notes-desktop.cjs`:
- Assert the detail page renders a `table` and `.note-flow` without expanding a `noteDetails`.
- Assert `.note-cue` is visible and self-test answers are inside `details`.
- Assert the summary page has no `.study-note` cards and shows `复习计划` and `覆盖与出处`.

- [ ] **Step 3: Run the full gate**

Run: `npm run test:release`
Expected: PASS (Python + all Node unit tests + desktop smoke + study notes + focus + proofread + review pack).

Run: `npm run build`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add scripts/test-release.cjs tests/study-notes-desktop.cjs
git commit -m "test: gate rich notes and review pack flows"
```

- [ ] **Step 5: Verify with one real lesson and one course**

1. Back up the database:
   `copy "%APPDATA%\学习笔记助手\library\courses.sqlite3" ".test-artifacts\courses-before-rich-notes.sqlite3"`
2. Open the app and regenerate one lesson through the existing “生成详细笔记与摘要” button.
3. Open the lesson’s 详细笔记 page: confirm a table and an arrow flow are visible in the body, terms/example/confusion are visible, cues are in the side column, self-test answers are folded.
4. Open 复习摘要: confirm no per-card terms/examples/confusions, and 复习计划/覆盖与出处 are visible.
5. Generate a lesson review pack on 考前复习: confirm six question types, hide-answers, only-★★★, progress, TOC, print.
6. Switch to 本课程: confirm multiple lessons aggregate, missing lessons show “未生成”, stale packs show a warning.
7. Only after this passes, regenerate the remaining lessons.

---

## Self-Review

**1. Spec coverage**
- Rich card schema, table/flow, structural budgets: Task 1–3.
- Direct terms/example/confusion/cues/questions: Task 4, Task 6.
- Summary page redistribution: Task 7.
- Review pack six types, course/lesson scopes, toolbar/print: Task 8–10.
- Priority, stale detection, 0 comparisons: Task 2, Task 5, Task 8.
- Review cards: Task 11.
- Tests/release: Task 12.

**2. Step scan**
- Each task has a failing test, a run step, an implementation step with exact interfaces, a pass step, and a commit.
- The only tasks without a new unit test are Task 6 and Task 7; their gate is `npm run build` plus Task 10/12 E2E assertions. This is deliberate because the frontend has no component test harness; the E2E owns the behavior.

**3. Type consistency**
- `normalizeSections` returns `columns/rows` only for table and `items` only for flow; Task 3 and Task 8 both consume those names.
- `rich_document` is `card_presentation.rich_document(s, block, lesson_id, existing=None)` and `document(..., rich=False)`; Task 5 calls it with the same name.
- `ReviewPack` arrays use the exact names `priority`, `termsEnZh`, `definitions`, `mcq`, `fill`, `judge`, `short`, `comparisons`, `cheatSheet` across Task 8, Task 9 and Task 10.

**4. Review Focus**
- 0 comparisons: Task 2 test `extras accepts zero comparisons`; Task 7 no empty section; Task 8 aggregate test.
- Old cards: Task 3 Markdown fallback test; Task 5 default priority; Task 8 normalization with missing sections.
- Long table/flow: Task 3 `cards with a table or flow are not auto-folded`; Task 4 `rich_document_does_not_fold_a_table_into_details`.
- Malformed table/flow: Task 2 normalization tests; Task 3 invalid-table/invalid-flow; Task 8 MCQ/table validation.
- Missing/stale course pack: Task 8 `isStale` test; Task 9 validation; Task 10 E2E missing/stale rows.

**5. Proportion**
- The plan is longer than the spec because it maps every subsystem and stage, but code blocks are limited to tests and signatures; no implementation bodies.
