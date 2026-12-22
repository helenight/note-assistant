const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const prompt=require('../desktop/prompt-contract.cjs');

const root=path.join(__dirname,'..');

test('the canonical base and the scoped notes base are distinct rules, not a replacement hack',()=>{
  const base=prompt.common();
  const scoped=prompt.common({scoped:true});
  assert.equal(prompt.scopedCommon(base),scoped);
  assert.ok(base.includes('原资料中的符号、公式、单位、上下角标必须完整保留'));
  assert.ok(!scoped.includes('原资料中的符号、公式、单位、上下角标必须完整保留'));
  assert.ok(scoped.includes('课堂未讲'));
  assert.ok(scoped.includes('原义与完整'));
  assert.ok(scoped.includes('不使用外部知识或搜索'));
});

test('custom legacy common strings still receive the scoped rule without a second prompt variant',()=>{
  const custom='原资料中的符号、公式、单位、上下角标必须完整保留；数学用LaTeX。';
  const scoped=prompt.scopedCommon(custom);
  assert.ok(!scoped.includes('原资料中的符号、公式、单位、上下角标必须完整保留'));
  assert.ok(scoped.includes('课堂未讲'));
});

test('the proofreader keeps the default prohibition and an explicit verification exception',()=>{
  const system=prompt.organizeSystem();
  assert.ok(system.includes('禁止外部知识'));
  assert.ok(system.includes('核验策略'));
  assert.ok(system.includes('不得自行扩展'));
});

test('writer quality has no legacy schema metadata fields',()=>{
  const quality=prompt.WRITER_QUALITY;
  for(const field of ['relatedKeys','sourceIds','lectureSourceIds','section','evidenceQuotes'])assert.ok(!quality.includes(field),field);
  assert.ok(quality.includes('不可猜测参数'));
});

test('title rules are one policy with route-specific modes',()=>{
  assert.ok(prompt.TITLE.scopeRule.includes('2至24字'));
  assert.ok(prompt.TITLE.scopeRule.includes('titleAnchor'));
  assert.ok(prompt.TITLE.writerRule.includes('titleAnchor'));
  assert.ok(prompt.TITLE.schemaRule.includes('2至24字'));
  assert.ok(prompt.TITLE.textbookRule.includes('教材小节'));
  assert.ok(!prompt.TITLE.writerRule.includes('relatedKeys'));
});

test('stage composition puts rules in one place and data last',()=>{
  const messages=prompt.stage({base:'基础',system:'阶段',quality:'质量',task:'任务',contract:'契约',payload:{key:'k'}});
  assert.equal(messages.length,2);
  assert.deepEqual(messages.map(message=>message.role),['system','user']);
  assert.ok(messages[0].content.indexOf('基础')<messages[0].content.indexOf('阶段'));
  assert.ok(messages[0].content.includes(prompt.PRECEDENCE));
  assert.ok(messages[1].content.indexOf('质量')<messages[1].content.indexOf('任务'));
  assert.ok(messages[1].content.indexOf('任务')<messages[1].content.indexOf('契约'));
  assert.ok(messages[1].content.trim().endsWith('"key":"k"}'));
});

test('entry points use the shared contract and do not reintroduce prompt string surgery',()=>{
  const cloud=fs.readFileSync(path.join(root,'desktop/cloud.cjs'),'utf8');
  const study=fs.readFileSync(path.join(root,'desktop/study-notes.cjs'),'utf8');
  assert.ok(cloud.includes("require('./prompt-contract.cjs')"));
  assert.ok(cloud.includes('promptContract.common()'));
  assert.ok(cloud.includes('promptContract.organizeSystem()'));
  assert.ok(!cloud.includes('message.content.replace(/禁止外部知识'));
  assert.ok(study.includes("require('./prompt-contract.cjs')"));
  assert.ok(study.includes('promptContract.STUDY_NOTE'));
});

test('study note v2 rules live in one frozen contract object',()=>{
  const study=prompt.STUDY_NOTE;
  assert.equal(prompt.VERSION,4);
  assert.equal(study.version,2);
  assert.ok(prompt.TITLE.studyRule.includes('2至24字'));
  assert.ok(!prompt.TITLE.studyRule.includes('教材小节固定'));
  for(const field of ['evidence','provenance','coverage','atomic','body','detail','link','question','comparison','synthesis','confusion','exam','review','noTeachingStatus','outlineContract','frameworkContract','writerContract','criticContract','extrasContract']){
    assert.ok(typeof study[field]==='string'&&study[field].trim(),field);
  }
  assert.equal(study.kinds['过程'],'机制');
  assert.equal(study.kinds['比较'],'比较');
  assert.equal(study.kinds['实验'],'实验');
  assert.equal(study.limits.minNotes,10);
  assert.equal(study.limits.maxNotes,18);
  assert.equal(study.limits.maxLinksPerNote,3);
  assert.ok(study.omissionReasons.includes('考试说明'));
});

test('study_notes_v1 reads its rules from the contract instead of copying stage prose',()=>{
  const source=fs.readFileSync(path.join(root,'desktop/study-notes.cjs'),'utf8');
  assert.ok(source.includes("require('./prompt-contract.cjs')"));
  assert.ok(source.includes('promptContract.STUDY_NOTE'));
  for(const sentence of ['只依据本次 payload 中给出的已确认课堂转写','每张笔记至少引用一个课堂转写 sourceId','一张笔记只讲一个可独立复习的对象','全课 4 组对比表']){
    assert.ok(!source.includes(sentence),sentence);
  }
});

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

test('review pack contract caps every array and asks for a selective pack', () => {
  const r = prompt.REVIEW_PACK;
  assert.ok(Object.isFrozen(r.limits));
  assert.deepEqual(r.limits, {
    priority: 20, termsEnZh: 20, definitions: 12, mcq: 10, fill: 10,
    judge: 8, short: 6, comparisons: 4, cheatSheet: 12,
  });
  assert.ok(r.quality.includes('宁少勿滥'));
  assert.ok(r.quality.includes('★★★'));
  assert.ok(r.quality.includes('不要为凑数生成'));
  for (const [kind, limit] of Object.entries(r.limits)) {
    assert.ok(r.contract.includes(`${kind} ${limit}`), `${kind} ${limit}`);
  }
  assert.ok(r.contract.includes('comparisons 0 至 4 组'));
  assert.ok(!r.contract.includes('comparisons 0 至 6 组'));
});

test('focus highlighting rules live in the contract and never create cards',()=>{
  const focus=prompt.FOCUS;
  for(const field of ['instruction','mapSystem','mapTask','mapContract','mapRule','limits'])assert.ok(focus[field],field);
  assert.equal(focus.limits.maxHighlights,24);
  assert.equal(focus.limits.maxPerItem,3);
  assert.ok(focus.mapContract.includes('focusIndex'));
  assert.ok(focus.mapContract.includes('blockId'));
  assert.ok(focus.mapRule.includes('不新增卡片'));
  const source=fs.readFileSync(path.join(root,'desktop/focus.cjs'),'utf8');
  assert.ok(source.includes('promptContract.FOCUS'));
  assert.ok(!source.includes('全课最多 8 条，宁少不错'));
  const cloud=fs.readFileSync(path.join(root,'desktop/cloud.cjs'),'utf8');
  assert.ok(cloud.includes('promptContract.FOCUS.instruction'));
});
