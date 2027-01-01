const test = require('node:test');
const assert = require('node:assert/strict');
const points = require('../desktop/study-checkpoints.cjs');
const study = require('../desktop/study-notes.cjs');

test('nested merge metadata is scoped to a single section and filtered to pending sources',()=>{
  const b={key:'b',sourceIds:['a'],text:'## 类型\n\n原有内容。',sections:[{heading:'类型'}]};
  const options={allowed:new Set(['s']),lectureIds:new Set(['s']),unitIds:new Map(),gaps:[{term:'生长锥',sourceIds:['s']}]};
  const s={heading:'类型',kind:'paragraph',items:['生长锥位于突起的末端。','另一项不相关的讲解。'],sourceIds:['s','outside'],
    questions:[{q:'生长锥在哪里？',a:'生长锥位于突起的末端。'}]};
  const apply=update=>study.applyCoverageMerge([b],{updates:[{key:'b',...update}]},options).length;
  assert.equal(apply({sections:[s,s]}),0);
  assert.equal(apply({sections:[s],sourceIds:['bad']}),0);
  assert.equal(apply({sections:[s]}),1);
  assert.deepEqual(b.sourceIds,['a','s']);
  assert.deepEqual(b.questions,s.questions);
  assert.match(b.text,/## 生长锥\n\n生长锥位于/);
  assert.doesNotMatch(b.text,/另一项/);
  assert.equal(apply({sections:[s]}),0);
});

test('shared lecture assigns one primary card, restricted to cards with evidence',()=>{
  const subjects=['踏车行为','ATP','成核'].map(term=>({term,sourceIds:['s1','s2']}));
  const notes=[
    {key:'a',sourceIds:['s1','s2'],title:'ATPase与微丝',objective:'踏车行为'},
    {key:'b',sourceIds:['s1'],title:'踏车行为'},
    {key:'c',sourceIds:['s3'],title:'成核及ATP'},
  ];
  const owners=points.owners(subjects,notes,new Map([['b',['ATP 的作用']]]));
  assert.deepEqual([...owners.values()],['b','b','a']);
  const input=study.writerMessages({points:subjects,owners},notes,'',{},new Map());
  const {notes:payload}=JSON.parse(input[1].content.split('\n').at(-1));
  assert.deepEqual(payload.map(n=>n.points),[['成核'],['踏车行为','ATP'],[]]);
  assert.deepEqual(payload[0].coveredElsewhere.map(t=>t.primary),['b','b']);
  assert.deepEqual(points.missing(subjects,[]),subjects);
});

test('only spoken slide terms, repeated acronyms and explicit names are checked', () => {
  const slides = [{role:'courseware',uses:['terms'],text:'• 第一种色素（first）\n• 第二种色素（second）'},
    {role:'courseware',uses:['figures'],text:'• 第三种色素（third）'}];
  const names = points.collect([
    {id:'a',text:'第一种色素和第三种色素。'},
    {id:'b',text:'This mechanism is called an elastic Brownian ratchet. WAVE is shown.'},
    {id:'c',text:'WAVE and XYZ.'},
    {id:'d',originalText:'一种叫做生长锥，growth cone。',text:'整理后的讲稿。'},
  ],slides);
  assert.deepEqual(names.map(p=>p.term),['第一种色素','elastic Brownian ratchet','生长锥','WAVE']);
  assert.deepEqual(names.at(-1).sourceIds,['b','c']);
  assert.equal(points.explains('## WAVE 相关说明\n\nWAVE（signal）','WAVE'),false);
  assert.equal(points.explains('生长锥，growth cone。','生长锥'),false);
  assert.equal(points.explains('生长锥、微绒毛、片状伪足。','生长锥'),false);
  assert.equal(points.explains('| 维度 | 生长锥 | 片状伪足 |\n| --- | --- | --- |','生长锥'),false);
  assert.equal(points.explains('WAVELENGTH indicates the length of a wavelet.','WAVE'),false);
  assert.equal(points.explains('WAVE 可参与调节网络形成。','WAVE'),true);
});

test('reject a recap of several main cards but allow an explanation of a new point', () => {
  const existing = ['微丝的极性','临界浓度与踏车','片状伪足与细胞迁移'].map((title,key)=>({key,title}));
  const block = {sourceIds:['s'],sections:['微丝的极性','临界浓度','细胞迁移方向'].map(heading=>({heading})),
    text:'再次总结微丝的极性与细胞迁移。'};
  const gaps=[{term:'生长锥',sourceIds:['s']}];
  assert.equal(points.repeatsTopics(block,existing,gaps),true);
  assert.equal(points.repeatsTopics({...block,text:'生长锥位于突起的末端。'},existing,gaps),false);
});

test('put the missing explanation first, save overflow and do not duplicate questions', () => {
  const b={key:'b',sourceIds:['a'],sections:[],text:'原有内容。',questions:[{q:'原题？',a:'原答案。'}]};
  const paragraph=(heading,text)=>({kind:'paragraph',heading,items:[text]});
  b.sections=Array.from({length:4},(_,i)=>paragraph('小节'+i,'原有内容。'));
  const extra='生长锥位于突起的末端。';
  const options={allowed:new Set(['s']),lectureIds:new Set(['s']),unitIds:new Map(),gaps:[{term:'生长锥',sourceIds:['s']}]};
  const raw={updates:[{key:'b',sourceIds:['s'],questions:[{q:'生长锥位于哪里？',a:extra}],
    sections:[paragraph('补充','次要内容。'),paragraph('结构',extra)]}]};
  assert.equal(study.applyCoverageMerge([b],raw,options).length,1);
  assert.match(b.text,/生长锥位于突起/);
  assert.match(b.expandedDetails,/次要内容/);
  assert.equal(study.applyCoverageMerge([b],raw,options).length,0);
  assert.deepEqual(b.questions.map(q=>q.q),['原题？','生长锥位于哪里？']);
});

test('a full card accepts a new point inside an existing section only once', () => {
  const b={key:'b',sourceIds:['a'],sections:[],text:'原句。\n\n## 形态\n\n保留原文。\n\n## 功能\n\n保留结尾。'};
  b.sections=['形态','功能','组成','位置','分布'].map(heading=>({heading}));
  const options={allowed:new Set(['s']),lectureIds:new Set(['s']),unitIds:new Map(),gaps:[{term:'生长锥',sourceIds:['s']}]};
  const raw={updates:[{key:'b',sourceIds:['s'],sections:[{heading:'形态',kind:'paragraph',items:['生长锥位于突起的末端。']}]}]};
  assert.equal(study.applyCoverageMerge([b],raw,options).length,1);
  assert.equal(study.applyCoverageMerge([b],raw,options).length,0);
  assert.equal(b.sections.length,5);
  assert.equal(b.text,'原句。\n\n## 形态\n\n保留原文。\n\n生长锥位于突起的末端。\n\n## 功能\n\n保留结尾。');
});
