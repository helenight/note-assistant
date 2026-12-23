const test = require('node:test');
const assert = require('node:assert/strict');
const coverage = require('../desktop/study-note-coverage.cjs');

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
