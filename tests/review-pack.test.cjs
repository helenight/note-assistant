const test = require('node:test');
const assert = require('node:assert/strict');
const review = require('../desktop/review-pack.cjs');

const evidence = [{id: 's1', text: '信号肽被 SRP 识别，核糖体停靠到内质网。'}];

test('normalizes six question types and normalizes an illegal star to 2', () => {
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
  assert.equal(pack.priority[0].stars, 2);
  assert.equal(pack.mcq[0].answer, 0);
  assert.equal(pack.fill[0].answers[0], 'SRP');
});

test('normalize caps every canonical array at the prompt contract limits', () => {
  const limits = require('../desktop/prompt-contract.cjs').REVIEW_PACK.limits;
  const many = (make) => Array.from({length: 30}, (_, index) => make(index + 1));
  const raw = {
    priority: many(n => ({topic: `考点${n}`, lesson: 'L1', chapter: '第1章', types: ['名词解释'], stars: 3, sourceIds: ['s1']})),
    termsEnZh: many(n => ({en: `term-${n}`, zh: `术语${n}`, stars: 3, sourceIds: ['s1']})),
    definitions: many(n => ({term: `术语${n}`, definition: `定义${n}`, points: [`关键词${n}`], function: `功能${n}`, stars: 3, sourceIds: ['s1']})),
    mcq: many(n => ({q: `题干${n}？`, options: ['A', 'B', 'C', 'D'], answer: 0, explanation: '解析', stars: 3, sourceIds: ['s1']})),
    fill: many(n => ({q: `填空${n}____。`, answers: [`答案${n}`], explanation: '解析', stars: 3, sourceIds: ['s1']})),
    judge: many(n => ({q: `陈述${n}。`, answer: true, why: `理由${n}`, stars: 3, sourceIds: ['s1']})),
    short: many(n => ({q: `简答${n}。`, points: [`要点${n}`], answer: `参考答案${n}`, stars: 3, sourceIds: ['s1']})),
    comparisons: many(n => ({title: `对比${n}`, columns: ['维度', 'A'], rows: [['值', 'A值'], ['值2', 'A值2']], stars: 3, sourceIds: ['s1']})),
    cheatSheet: many(n => ({label: `速记${n}`, value: `内容${n}`, stars: 3, sourceIds: ['s1']})),
  };
  const pack = review.normalize(raw, {lessonId: 'L1', evidence});
  for (const kind of Object.keys(limits)) {
    assert.equal(pack[kind].length, limits[kind], kind);
  }
  assert.equal(pack.priority[0].topic, '考点1', 'keeps the first deduped items');
  assert.equal(pack.cheatSheet.at(-1).label, `速记${limits.cheatSheet}`);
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

test('exports policyVersion 1', () => {
  assert.equal(review.policyVersion, 1);
});

test('normalize always returns all nine canonical arrays and meta', () => {
  const pack = review.normalize({}, {lessonId: 'L1', evidence});
  for (const kind of ['priority', 'termsEnZh', 'definitions', 'mcq', 'fill', 'judge', 'short', 'comparisons', 'cheatSheet']) {
    assert.ok(Array.isArray(pack[kind]), kind + ' should be an array');
  }
  assert.deepEqual(pack.meta, {lessonId: 'L1'});
});

test('drops items whose sourceIds contain an unknown id or are missing', () => {
  const pack = review.normalize({
    priority: [
      {topic: '有效', stars: 2, types: ['简答'], sourceIds: ['s1']},
      {topic: '含未知ID', stars: 2, types: ['简答'], sourceIds: ['s1', 'missing']},
      {topic: '无出处', stars: 2, types: ['简答']},
    ],
  }, {lessonId: 'L1', evidence});
  assert.deepEqual(pack.priority.map(item => item.topic), ['有效']);
});

test('drops malformed mcq, fill and judge items', () => {
  const pack = review.normalize({
    mcq: [
      {q: '三个选项？', options: ['A', 'B', 'C'], answer: 0, sourceIds: ['s1']},
      {q: '答案越界？', options: ['A', 'B', 'C', 'D'], answer: 4, sourceIds: ['s1']},
      {q: '有效选择题？', options: ['A', 'B', 'C', 'D'], answer: 3, sourceIds: ['s1']},
    ],
    fill: [
      {q: '两个空____和____。', answers: ['一个'], sourceIds: ['s1']},
      {q: '没有空。', answers: ['答案'], sourceIds: ['s1']},
      {q: '一个空____。', answers: ['答案'], sourceIds: ['s1']},
    ],
    judge: [
      {q: '非布尔答案。', answer: 'yes', why: '原因', sourceIds: ['s1']},
      {q: '缺少原因。', answer: true, sourceIds: ['s1']},
      {q: '有效判断题。', answer: true, why: '原因', sourceIds: ['s1']},
    ],
  }, {lessonId: 'L1', evidence});
  assert.equal(pack.mcq.length, 1);
  assert.equal(pack.mcq[0].q, '有效选择题？');
  assert.equal(pack.fill.length, 1);
  assert.equal(pack.fill[0].q, '一个空____。');
  assert.equal(pack.judge.length, 1);
  assert.equal(pack.judge[0].q, '有效判断题。');
});

test('illegal stars normalize to 2 and only integer 1/2/3 survive', () => {
  const pack = review.normalize({
    priority: [
      {topic: '九星', stars: 9, types: ['简答'], sourceIds: ['s1']},
      {topic: '零星', stars: 0, types: ['简答'], sourceIds: ['s1']},
      {topic: '缺省', types: ['简答'], sourceIds: ['s1']},
      {topic: '非数字', stars: '3', types: ['简答'], sourceIds: ['s1']},
      {topic: '四星', stars: 4, types: ['简答'], sourceIds: ['s1']},
      {topic: '小数', stars: 2.6, types: ['简答'], sourceIds: ['s1']},
      {topic: '一星', stars: 1, types: ['简答'], sourceIds: ['s1']},
      {topic: '二星', stars: 2, types: ['简答'], sourceIds: ['s1']},
      {topic: '三星', stars: 3, types: ['简答'], sourceIds: ['s1']},
    ],
  }, {lessonId: 'L1', evidence});
  assert.deepEqual(pack.priority.map(item => item.stars), [2, 2, 2, 2, 2, 2, 1, 2, 3]);
});

test('drops priority items without question types while keeping a valid sibling', () => {
  const pack = review.normalize({
    priority: [
      {topic: '没有题型', lesson: 'L1', chapter: '第6章', stars: 2, types: [], sourceIds: ['s1']},
      {topic: '缺少题型', lesson: 'L1', chapter: '第6章', stars: 2, sourceIds: ['s1']},
      {topic: '有题型', lesson: 'L1', chapter: '第6章', stars: 2, types: ['名词解释'], sourceIds: ['s1']},
    ],
  }, {lessonId: 'L1', evidence});
  assert.deepEqual(pack.priority.map(item => item.topic), ['有题型']);
  assert.deepEqual(pack.priority[0].types, ['名词解释']);
});

test('dedupes within a pack by normalized prompt text', () => {
  const pack = review.normalize({
    mcq: [
      {q: 'A 是什么？', options: ['1', '2', '3', '4'], answer: 0, stars: 2, sourceIds: ['s1']},
      {q: 'A是什么?', options: ['1', '2', '3', '4'], answer: 0, stars: 3, sourceIds: ['s1']},
    ],
  }, {lessonId: 'L1', evidence});
  assert.equal(pack.mcq.length, 1);
});

test('comparison cells preserve numeric zero', () => {
  const pack = review.normalize({
    comparisons: [{
      title: '数量对比',
      columns: ['维度', '值'],
      rows: [['数量', 0], ['单位', '个']],
      stars: 2,
      sourceIds: ['s1'],
    }],
  }, {lessonId: 'L1', evidence});
  assert.equal(pack.comparisons.length, 1);
  assert.equal(pack.comparisons[0].rows[0][1], '0');
});

test('long normalized fields are capped at the worker limits', () => {
  const long = 'x'.repeat(300);
  const pack = review.normalize({
    priority: [{topic: '考点', lesson: long, chapter: long, stars: 2, types: ['简答'], sourceIds: ['s1']}],
    termsEnZh: [{en: long, zh: long, stars: 2, sourceIds: ['s1']}],
    definitions: [{term: long, definition: long, points: ['点'], stars: 2, sourceIds: ['s1']}],
    comparisons: [{title: long, columns: ['维度', 'A', 'B'], rows: [['a', 'b', 'c'], ['d', 'e', 'f']], stars: 2, sourceIds: ['s1']}],
    cheatSheet: [{label: long, value: long, stars: 2, sourceIds: ['s1']}],
  }, {lessonId: 'L1', evidence});
  assert.equal(pack.priority[0].lesson.length, 200);
  assert.equal(pack.priority[0].chapter.length, 200);
  assert.equal(pack.termsEnZh[0].en.length, 200);
  assert.equal(pack.termsEnZh[0].zh.length, 200);
  assert.equal(pack.definitions[0].term.length, 200);
  assert.equal(pack.comparisons[0].title.length, 200);
  assert.equal(pack.cheatSheet[0].label.length, 200);
});

test('messages returns two messages containing the review payload', () => {
  const snap = {
    lessons: [{id: 'L1', title: '信号肽'}],
    blocks: [{id: 'n1', title: '信号肽', text: '信号肽引导核糖体到内质网'}],
    evidence,
  };
  const built = review.messages(snap, '基础规则');
  assert.equal(built.length, 2);
  assert.equal(built[0].role, 'system');
  assert.equal(built[1].role, 'user');
  assert.match(built[0].content, /基础规则/);
  assert.match(built[1].content, /L1/);
  assert.match(built[1].content, /n1/);
  assert.match(built[1].content, /s1/);
});

test('aggregate orders by lesson order and fills meta.lessonIds', () => {
  const empty = {priority: [], termsEnZh: [], definitions: [], mcq: [], fill: [], judge: [], short: [], comparisons: [], cheatSheet: []};
  const packs = [
    {...empty, meta: {lessonId: 'L2'}, cheatSheet: [{label: '二', value: '2', stars: 2, sourceIds: ['s1']}]},
    {...empty, meta: {lessonId: 'L1'}, cheatSheet: [{label: '一', value: '1', stars: 2, sourceIds: ['s1']}]},
    {...empty, meta: {lessonId: 'LX'}, cheatSheet: [{label: '未知', value: 'x', stars: 2, sourceIds: ['s1']}]},
  ];
  const merged = review.aggregate(packs, [{id: 'L1'}, {id: 'L2'}]);
  assert.deepEqual(merged.meta.lessonIds, ['L1', 'L2', 'LX']);
  assert.deepEqual(merged.cheatSheet.map(item => item.label), ['一', '二', '未知']);
  assert.equal(typeof merged.meta.generatedAt, 'string');
  assert.ok(!Number.isNaN(Date.parse(merged.meta.generatedAt)));
  for (const kind of ['priority', 'termsEnZh', 'definitions', 'mcq', 'fill', 'judge', 'short', 'comparisons', 'cheatSheet']) {
    assert.ok(Array.isArray(merged[kind]), kind + ' should be an array');
  }
});

test('aggregate does not re-validate sourceIds against lesson evidence', () => {
  const pack = {
    priority: [], termsEnZh: [], definitions: [], mcq: [], fill: [], judge: [], short: [], comparisons: [],
    cheatSheet: [{label: '保留', value: '值', stars: 2, sourceIds: ['not-in-evidence']}],
    meta: {lessonId: 'L1'},
  };
  const merged = review.aggregate([pack], [{id: 'L1'}]);
  assert.equal(merged.cheatSheet.length, 1);
});

test('aggregate keeps the earlier lesson item when stars tie', () => {
  const make = (lessonId, q) => ({
    priority: [], termsEnZh: [], definitions: [],
    mcq: [{q, options: ['A', 'B', 'C', 'D'], answer: 0, explanation: '', stars: 2, sourceIds: ['s1']}],
    fill: [], judge: [], short: [], comparisons: [], cheatSheet: [],
    meta: {lessonId},
  });
  const merged = review.aggregate([make('L2', '同题？'), make('L1', '同题?')], [{id: 'L1'}, {id: 'L2'}]);
  assert.equal(merged.mcq.length, 1);
  assert.equal(merged.mcq[0].q, '同题?');
});

test('messages sends only the evidence, block and lesson fields the prompt reads', () => {
  const built = review.messages({
    lessons: [{id: 'L1', title: '第一课', chapter: '第一章', extra: 'drop'}],
    blocks: [{id: 'b1', title: '标题', text: '正文', sourceIds: ['s1'], chapter: '第一章', version: 3, extra: 'drop'}],
    evidence: [{
      id: 's1', text: '课堂证据', location: '转写 / 第1段', lesson: '第一课', chapter: '第一章', lessonId: 'L1',
      uncertainties: [], recordingMarkers: [], usage: {}, roleVersion: 1, contentAuthority: 'lecture',
      displayRole: '课堂转写', scopeMode: 'whole', audioId: 'a'.repeat(32), pageEvidence: {}, extra: 'drop',
    }],
  }, '');
  const payload = JSON.parse(built[1].content.split('\n').at(-1));
  assert.deepEqual(Object.keys(payload.evidence[0]).sort(), ['id', 'text']);
  assert.deepEqual(Object.keys(payload.blocks[0]).sort(), ['chapter', 'id', 'sourceIds', 'text', 'title']);
  assert.deepEqual(Object.keys(payload.lessons[0]).sort(), ['chapter', 'id', 'title']);
  assert.equal(payload.evidence[0].text, '课堂证据');
});

test('large review metadata does not inflate the prompt payload past the 300k guard', () => {
  const evidence = Array.from({length: 497}, (_, index) => ({
    id: 'e' + String(index).padStart(4, '0'),
    text: '课堂证据第' + index + '段：信号肽被SRP识别，核糖体停靠到内质网并继续翻译。',
    location: '课堂转写 / 第' + (index + 1) + '段',
    lesson: '细胞内蛋白分选',
    chapter: '第三章',
    lessonId: 'lesson-1',
    version: 3,
    uncertainties: Array.from({length: 3}, () => ({
      before: '错误的原句'.repeat(8), suggestedAfter: '修改后的句子'.repeat(8), reason: '说明理由'.repeat(20),
    })),
    recordingMarkers: Array.from({length: 3}, (_, marker) => ({start: marker * 10, end: marker * 10 + 5, hint: '课堂提示'.repeat(10)})),
    usage: {scope: true, order: true, terms: true, figures: true, tables: true},
    roleVersion: 2,
    contentAuthority: 'lecture',
    displayRole: '课堂转写',
    scopeMode: 'whole',
    audioId: 'a'.repeat(32),
    pageEvidence: {model: 'fixture', note: '页面证据'.repeat(10)},
  }));
  const blocks = Array.from({length: 17}, (_, index) => ({
    id: 'b' + index, title: '卡片' + index, text: '卡片正文。'.repeat(120),
    sourceIds: evidence.slice(index * 25, index * 25 + 25).map(item => item.id), chapter: '第三章', version: 2,
  }));
  const snap = {lessons: [{id: 'lesson-1', title: '细胞内蛋白分选', chapter: '第三章'}], blocks, evidence};
  const rawBytes = Buffer.byteLength(JSON.stringify(snap), 'utf8');
  const built = review.messages(snap, '');
  const bytes = Buffer.byteLength(JSON.stringify(built), 'utf8');
  assert.ok(rawBytes > 300000, 'the raw worker snapshot is over the guard');
  assert.ok(bytes < 300000, 'trimmed prompt payload is under the 300k guard: ' + bytes);
  const payload = JSON.parse(built[1].content.split('\n').at(-1));
  assert.equal(payload.evidence.length, 497);
  for (const entry of payload.evidence) {
    assert.equal(Object.prototype.hasOwnProperty.call(entry, 'uncertainties'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(entry, 'recordingMarkers'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(entry, 'usage'), false);
  }
});
