const test = require('node:test');
const assert = require('node:assert/strict');
const study = require('../desktop/study-notes.cjs');
const pack = require('../desktop/review-pack.cjs');
const coverage = require('../desktop/study-note-coverage.cjs');
const payload = messages => JSON.parse(messages[1].content.split('\n').at(-1));
const lecture = [
  { id:'L1', role:'lecture', text:'细胞松弛素促进微丝解聚，注意微丝的组装。' },
  { id:'L2', role:'lecture', text:'大家判断一下，两个突变体分别对应哪个图？' },
  { id:'L3', role:'lecture', text:'小细胞说明分裂提前，原蛋白是负调控因子。' },
];
const page = {id:'R1', contentAuthority:'courseware', role:'reference',
  usage:{terms:true, figures:true}, location:'上册 / 第 21 页',
  text:'细胞松弛素与微丝结合，阻止末端组装；对微丝解聚没有明显影响。'};
const note = {key:'n1',title:'影响微丝组装的药物',sourceIds:['L1']};
const snap = {evidence:lecture, referenceEvidence:[page]};
const check = {sourceId:'L1', pageId:'R1', kind:'conflict', location:'虚构页码',
  lectureQuote:'细胞松弛素促进微丝解聚', pageQuote:'对微丝解聚没有明显影响', reason:'净效应和解聚速率不能混同'};

test('writer retrieves bounded, scoped excerpts without promoting them to classroom evidence', () => {
  const mixed = {...snap,referenceEvidence:[page, {...page,id:'ignore',usage:{}},
    {...page,id:'generic',contentAuthority:'reference'}, {...page,id:'unrelated',text:'神经递质的回收'}]};
  const data = payload(study.writerMessages({snap:mixed},[note],''));
  assert.deepEqual(data.notes[0].references.map(x=>x.id),['R1']);
  assert.deepEqual(data.evidence.map(x=>x.id),['L1']);
  assert.deepEqual(data.notes[0].allowedSourceIds,['L1']);
  assert.equal(payload(study.writerMessages({snap:{evidence:lecture}},[note],'')).notes[0].references,undefined);
});

test('long pages use the panel description containing several anchors', () => {
  const long = {...page, text:'微丝的组装' + 'Unrelated figure legend. '.repeat(100) + page.text};
  const [found] = study.pageMatches({...snap,referenceEvidence:[long]},[note]).get('n1');
  assert.ok(found.text.includes('对微丝解聚没有明显影响'));
  assert.ok(long.text.includes(found.text));
  assert.ok(found.text.length <= 850);
});

test('only paired direct quotes can ground a visible check', () => {
  const refs = study.pageMatches(snap,[note]).get('n1');
  const block = study.normalizeBlock({sourceIds:['L1','R1'], checks:[
    {...check,pageId:'bad'}, {...check,pageQuote:'伪造材料原句'}, {...check,sourceId:'L2',lectureQuote:'两个突变体'},
    {...check,kind:'table'}, check,
  ]},note,{snap,refs,unitIds:new Map(),lectureIds:new Set(['L1','L2'])});
  assert.deepEqual(block.sourceIds,['L1']);
  assert.deepEqual(block.checks,[{...check,location:page.location}]);
  const extra = study.extrasMessages({},[block],{},'');
  assert.equal(payload(extra).cards[0].conflicts,undefined,'do not reintroduce disputed source quotes as exam material');
  assert.match(extra[1].content,/实验对照/);
  assert.match(pack.messages(snap,'')[1].content,/推理题/);
});

test('a rewritten cleanup is never the literal witness for a page comparison', () => {
  const copy = {...snap, evidence:[{...lecture[0],cleanText:'细胞松弛素影响微丝组装。'}]};
  const data = payload(study.writerMessages({snap:copy},[note],''));
  assert.equal(data.evidence[0].text,lecture[0].text);
  const block = study.normalizeBlock({sourceIds:['L1'],checks:[check]},note,{
    snap:copy,refs:data.notes[0].references,unitIds:new Map(),lectureIds:new Set(['L1']),
  });
  assert.equal(block.checks.length,1);
});

test('framework uses each segment once and keeps the inference, not a repeated unit prefix', () => {
  const units = coverage.coverageUnits(lecture);
  const outline = {notes:[{...note,sourceIds:['L1','L2','L3']}]};
  assert.equal(payload(study.outlineMessages(snap,'',units)).units[0].reasoning,true);
  const excerpt = payload(study.frameworkMessages({snap,units},outline,'')).notes[0].excerpt;
  assert.equal(excerpt,lecture.map(x=>x.text).join('\n'));
  const critic = payload(study.criticMessages({snap,units},outline.notes,outline,''));
  assert.equal(critic.evidence[1].reasoning,true);
});
