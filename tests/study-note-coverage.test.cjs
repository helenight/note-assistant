const test = require('node:test');
const assert = require('node:assert/strict');
const coverage = require('../desktop/study-note-coverage.cjs');

test('a broad existing citation cannot steal emphasis from a named mechanism',()=>{
  const lecture=[{id:'z',role:'lecture',text:'很多种结合蛋白。这里重点记住Arp2/3的成核机制。'}];
  const blocks=[
    {key:'b',title:'结合蛋白',sourceIds:['z'],text:'凝溶胶蛋白可以切断微丝。'},
    {key:'m',title:'成核蛋白',sourceIds:['a'],text:'## Arp2/3的作用\nArp2/3复合物启动成核。'},
    {key:'c',title:'伪足',sourceIds:['u'],text:'伪足前缘有Arp2/3。'}
  ];
  const assign=()=>coverage.focusAssignments(blocks,lecture,new Set(['z']));
  assert.deepEqual(assign(),[{sourceId:'z',keys:['m']}]);
  assert.deepEqual(blocks.map(b=>b.sourceIds),[['z'],['a','z'],['u']]);
  assert.deepEqual(assign(),[{sourceId:'z',keys:['m']}]);
  const study=require('../desktop/study-notes.cjs');
  study.pickEvidenceQuotes(blocks,{evidence:lecture},assign());
  assert.equal(blocks[0].evidenceQuotes.length,0);
  assert.match(blocks[1].evidenceQuotes[0].quote,/Arp2/);
});

test('a renamed repair requires matching prose and unique source coverage',()=>{
  const note={title:'单体结构与极性',sourceIds:['x','y','z']};
  const block={title:'微丝的结构',text:'## 单体结构\n一端有裂缝，单体结构不对称。',sourceIds:['x','y']};
  assert.equal(coverage.repairedNote(block,[note]),note);
  assert.equal(coverage.repairedNote({...block,sourceIds:['x','a','b']},[note]),null);
  assert.equal(coverage.repairedNote({...block,text:'## 单体结构\n另一种构象。'},[note]),null);
  assert.equal(coverage.repairedNote(block,[note,{...note}]),null);
});

test('a named subsection with matching prose can own a reminder, a heading alone cannot',()=>{
  const lecture=[{id:'z',text:'Arp2/3一定要记住。'}];
  const b={key:'a',title:'组装',text:'## Arp2/3复合体\n\nArp2/30形成分支。',sourceIds:[]};
  assert.deepEqual(coverage.recoverFocus([b],lecture),[]);
  b.text=b.text.replace('2/30','2/3');
  const main={...b,key:'main',title:'Arp2/3及其作用',sourceIds:[]};
  assert.deepEqual(coverage.recoverFocus([b,main],lecture),[{key:'main',sourceId:'z'}]);
  assert.deepEqual(coverage.recoverFocus([b],lecture),[{key:'a',sourceId:'z'}]);
});

test('a focus reminder survives cleanup and a mixed administrative omission', () => {
  const lines = [
    {id:'a',text:'请记住考试时间。'},
    {id:'b',text:'Arp2/3大家一定要记住。',cleanText:'Arp2/3。'},
  ];
  const units=coverage.coverageUnits(lines);
  const outline=coverage.normalizeOutline({omissions:[{sourceIds:['u1'],reason:'课程事务'}]},
    {units,lectureIds:new Set(['a','b'])});
  assert.deepEqual(outline.omissions,[{sourceIds:['a'],reason:'课程事务'}]);
  assert.deepEqual(outline.unassigned,['b']);
  assert.equal(outline.rejectedOmissions[0].code,'explicit-focus');
  const b={title:'Arp2/3的功能',text:'Arp2/3形成分支。',key:'n1',sourceIds:[]};
  assert.deepEqual(coverage.recoverFocus([b,{...b,key:'n2'}],lines,units),[]);
  assert.deepEqual(coverage.recoverFocus([b],lines,units),[{sourceId:'b',key:'n1'}]);
  assert.deepEqual(b.sourceIds,['b']);
  assert.deepEqual(coverage.recoverFocus([b],lines,units),[]);
  for(const s of ['这不是重点。','这部分不用掌握。','大家要记住考试时间。','这部分不会考。'])assert.equal(coverage.explicitFocus(s),false);
});

test('a standalone closing reminder needs a unique planned topic and a matching explanation', () => {
  const lecture = [{id:'a',text:'肌肉收缩由钙离子调节。'}, {id:'b',text:'肌肉收缩的完整过程是重点内容。'}];
  const units = [{ids:['a']},{ids:['b']}];
  const block = {key:'a1',title:'钙离子对肌肉收缩的调控',text:lecture[0].text,sourceIds:['a']};
  const outline = {notes:[{key:'a1',sourceIds:['a','b']}]};
  assert.deepEqual(coverage.recoverFocus([block],lecture,units), []);
  assert.deepEqual(coverage.recoverFocus([{...block,text:'仅举例说明。'}],lecture,units,outline), []);
  assert.deepEqual(coverage.recoverFocus([block],lecture,units,outline), [{sourceId:'b',key:'a1'}]);
  assert.deepEqual(block.sourceIds,['a','b']);
});

const lecture = [
  { id: 'L1', text: '线粒体前体蛋白在细胞质基质中合成，N端导肽引导其进入线粒体基质。', sectionTitle: '第一节 细胞器 / 线粒体' },
  { id: 'L2', text: 'TOM20和TOM22识别导肽，TOM40形成外膜通道，TIM形成内膜通道。', sectionTitle: '第一节 细胞器 / 线粒体' },
  { id: 'L3', text: '过氧化物酶体蛋白带有PTS1或PTS2信号，Pex5和Pex7负责识别。', sectionTitle: '第一节 细胞器 / 过氧化物酶体' },
  { id: 'L4', text: 'PTS信号进入基质后不被切除，这一点与线粒体导肽不同。', sectionTitle: '第一节 细胞器 / 过氧化物酶体' },
  { id: 'L5', text: '过氧化物酶体与溶酶体在膜来源、酶种类和功能上都有区别，这是课堂补充的比较。' + '两种细胞器的结构和功能差异需要逐项比较。'.repeat(12), sectionTitle: '课堂补充（未对应教材节）' },
  { id: 'L6', text: '今天点名，下课前交作业，考试范围看群通知。', sectionTitle: '课堂补充（未对应教材节）' },
  { id: 'L7', text: '叶绿体蛋白由TOC和TIC复合体导入基质，转运肽随后被切除。', sectionTitle: '第一节 细胞器 / 叶绿体' },
];

test('coverageUnits keeps textbook sections and the explicit supplement label', () => {
  const units = coverage.coverageUnits(lecture);
  assert.equal(units.length, 4);
  assert.equal(units[0].label, '线粒体');
  assert.equal(units[0].textbook, true);
  assert.equal(units[1].label, '过氧化物酶体');
  assert.equal(units[2].label, coverage.SUPPLEMENT);
  assert.equal(units[2].textbook, false);
  assert.deepEqual(units[2].ids, ['L5', 'L6']);
});

test('an overlong outline combines related subjects instead of swallowing the final topic', () => {
  const notes = ['蛋白输入机制','蛋白输出机制','植物细胞壁'].map((title,i)=>({
    key:'n'+i,title,sourceIds:['L'+(i+1)],objective:'目标'+i,
  }));
  const result = coverage.normalizeOutline({notes}, {
    units:coverage.coverageUnits(lecture),lectureIds:new Set(lecture.map(i=>i.id)),maxNotes:2,
  });
  assert.equal(result.notes[1].title, '植物细胞壁');
  assert.match(result.notes[0].objective,/蛋白输出机制/);
  assert.deepEqual(result.notes[0].sourceIds,['L1','L2']);
});

test('normalizeOutline expands unit ids and reports unassigned segments', () => {
  const units = coverage.coverageUnits(lecture);
  const result = coverage.normalizeOutline({
    notes: [
      { key: 'n1', title: '线粒体蛋白导入', kind: '机制', sourceIds: ['u1'] },
      { key: 'n2', title: '过氧化物酶体信号', kind: '机制', sourceIds: ['u2'] },
      { key: 'n3', title: '叶绿体蛋白导入', kind: '机制', sourceIds: ['L7'] },
    ],
    omissions: [{ sourceIds: ['L6'], reason: '课程事务' }],
  }, { units, lectureIds: new Set(lecture.map(item => item.id)), minNotes: 3, lectureChars: 5000 });
  assert.deepEqual(result.notes[0].sourceIds, ['L1', 'L2']);
  assert.deepEqual(result.notes[1].sourceIds, ['L3', 'L4']);
  assert.deepEqual(result.unassigned, ['L5']);
  assert.equal(result.incomplete, false);
});

test('a long knowledge segment cannot be omitted as chat', () => {
  const units = coverage.coverageUnits(lecture);
  const result = coverage.normalizeOutline({
    notes: [
      { key: 'n1', title: '线粒体蛋白导入', kind: '机制', sourceIds: ['u1'] },
      { key: 'n2', title: '过氧化物酶体信号', kind: '机制', sourceIds: ['u2'] },
      { key: 'n3', title: '叶绿体蛋白导入', kind: '机制', sourceIds: ['L7'] },
    ],
    omissions: [{ sourceIds: ['L5'], reason: '闲聊' }],
  }, { units, lectureIds: new Set(lecture.map(item => item.id)), minNotes: 3, lectureChars: 5000 });
  assert.equal(result.omissions.length, 0);
  assert.equal(result.rejectedOmissions[0].code, 'knowledge-omission');
  assert.ok(result.unassigned.includes('L5'));
});

test('normalizeSourceIds expands a unit and keeps a lecture fallback', () => {
  const units = coverage.coverageUnits(lecture);
  const result = coverage.normalizeSourceIds({ sourceIds: ['u1'] }, {
    allowedSourceIds: new Set(lecture.map(item => item.id)),
    unitIds: coverage.unitMap(units),
    lectureIds: new Set(lecture.map(item => item.id)),
  });
  assert.deepEqual(result.sourceIds, ['L1', 'L2']);
  assert.equal(result.lacksLecture, false);
  const missing = coverage.normalizeSourceIds({ sourceIds: ['missing'] }, {
    allowedSourceIds: new Set(lecture.map(item => item.id)),
    unitIds: coverage.unitMap(units),
    lectureIds: new Set(lecture.map(item => item.id)),
    fallbackIds: ['L3'],
  });
  assert.deepEqual(missing.sourceIds, ['L3']);
  assert.equal(missing.lacksLecture, false);
});

test('attachUnassigned reuses an existing note instead of duplicating its unit', () => {
  const units = coverage.coverageUnits(lecture);
  const blocks = [
    { key: 'n1', title: '线粒体蛋白导入', core: 'TOM20识别导肽并由TOM40形成通道。', sourceIds: ['L1'] },
    { key: 'n2', title: '过氧化物酶体信号', core: 'PTS1和PTS2由Pex5和Pex7识别。', sourceIds: ['L3', 'L4'] },
    { key: 'n3', title: '叶绿体蛋白导入', core: 'TOC和TIC复合体导入叶绿体蛋白。', sourceIds: ['L7'] },
  ];
  const audit = coverage.coverageAudit(blocks, units, [{ sourceIds: ['L6'], reason: '课程事务' }], new Set(lecture.map(item => item.id)));
  const attached = coverage.attachUnassigned(blocks, units, audit.unassigned);
  assert.equal(attached.attached.length, 1);
  assert.equal(attached.attached[0].block, 'n1');
  assert.ok(blocks[0].sourceIds.includes('L2'));
  assert.deepEqual(attached.unassigned, ['L5']);
});

test('mergeShortNotes merges a fragment without losing sources', () => {
  const blocks = [
    { key: 'n1', title: '线粒体蛋白导入', text: '核心结论。' + '机制说明。'.repeat(30), sourceIds: ['L1'], textbookSection: '线粒体' },
    { key: 'n2', title: '片段', text: '很短。', sourceIds: ['L2'], textbookSection: '线粒体', cues: ['线索'] },
  ];
  const result = coverage.mergeShortNotes(blocks, { minChars: 150 });
  assert.equal(result.blocks.length, 1);
  assert.deepEqual(result.blocks[0].sourceIds, ['L1', 'L2']);
  assert.ok(result.blocks[0].text.includes('## 片段'));
  assert.deepEqual(result.blocks[0].cues, ['线索']);
});

test('a cited segment is never also counted as an omission', () => {
  const audit = coverage.coverageAudit([{key:'n1',sourceIds:['L1']}], [],
    [{sourceIds:['L1','L2'],reason:'重复内容'}], new Set(['L1','L2']));
  assert.equal(audit.coveredSegments + audit.omittedSegments, audit.totalSegments);
  assert.deepEqual(audit.omissions[0].sourceIds, ['L2']);
});

test('coverageAudit reports covered, omitted and unassigned units', () => {
  const units = coverage.coverageUnits(lecture);
  const blocks = [
    { key: 'n1', sourceIds: ['L1', 'L2'] },
    { key: 'n2', sourceIds: ['L3', 'L4'] },
    { key: 'n3', sourceIds: ['L7'] },
  ];
  const audit = coverage.coverageAudit(blocks, units, [{ sourceIds: ['L6'], reason: '课程事务' }], new Set(lecture.map(item => item.id)));
  assert.equal(audit.totalSegments, 7);
  assert.equal(audit.coveredSegments, 5);
  assert.equal(audit.omittedSegments, 1);
  assert.deepEqual(audit.unassigned, ['L5']);
  assert.equal(audit.units[2].status, 'unassigned');
});
