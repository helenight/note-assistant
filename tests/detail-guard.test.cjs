const test = require('node:test');
const assert = require('node:assert/strict');
const guard = require('../desktop/detail-guard.cjs');

test('Chinese connectors do not create terms or mask unsupported internal hyphens', () => {
  const question = {q:'哪种单体受到调控？',a:'ATP-肌动蛋白单体。'};
  const unknown = {q:'未收录的是哪一种？',a:'HLA-B27-分子。'};
  const filtered = guard.filterQuestions([question, unknown], ['ATP结合的肌动蛋白单体，HLA-B2。']);
  assert.deepEqual(filtered.questions, [question]);
  assert.deepEqual(filtered.removed, [unknown]);
  assert.deepEqual(require('../desktop/term-guard.cjs').latinTerms('IL-2-受体、ATP-肌动蛋白与HLA-B27'), ['IL-2','HLA-B27']);
});

const evidence = '线粒体前体蛋白由TOM20识别，TOM40形成通道，进入基质后导肽被切除。SNARE介导膜融合，两膜距离小于3 nm。';

test('unsupported terms, cues, questions and example sentences are removed', () => {
  const block = {
    terms: [
      { term: 'TOM20', meaning: '线粒体外膜受体' },
      { term: 'BADTERM', meaning: '课堂没有出现的名称' },
    ],
    example: { kind: '实验', text: '课堂讲到TOM40通道。BADTERM实验未在课堂出现。' },
    confusion: '错误理解 → 正确理解 → 为什么',
    cues: ['TOM20做什么？', 'BADTERM有什么用？'],
    questions: [
      { q: 'TOM40的作用是什么？', a: '形成外膜通道。' },
      { q: 'BADTERM怎样工作？', a: '课外内容。' },
    ],
    links: [
      { to: 'n2', type: '先修', reason: '导肽识别' },
      { to: 'n3', type: '对比', reason: 'BADTERM与SNARE的区别' },
    ],
  };
  const result = guard.filterDetails(block, evidence);
  assert.deepEqual(result.block.terms.map(item => item.term), ['TOM20']);
  assert.equal(result.block.example.text, '课堂讲到TOM40通道。');
  assert.deepEqual(result.block.cues, ['TOM20做什么？']);
  assert.equal(result.block.questions.length, 1);
  assert.equal(result.block.links[1].reason, '');
  assert.equal(result.removed.terms.length, 1);
  assert.equal(result.removed.cues.length, 1);
  assert.equal(result.removed.questions.length, 1);
});

test('supported details survive unchanged', () => {
  const block = {
    terms: [{ term: 'SNARE', meaning: '介导膜融合的蛋白' }],
    example: { kind: '实验', text: '两膜距离小于3 nm时融合。' },
    confusion: '不是所有融合都不需要SNARE。',
    cues: ['SNARE的作用？'],
    questions: [{ q: 'SNARE做什么？', a: '介导膜融合。' }],
    links: [{ to: 'n2', type: '先修', reason: '膜融合' }],
  };
  const result = guard.filterDetails(block, evidence);
  assert.equal(result.block.terms.length, 1);
  assert.equal(result.block.cues.length, 1);
  assert.equal(result.block.questions.length, 1);
  assert.equal(result.removed.terms.length, 0);
  assert.equal(result.removed.cues.length, 0);
});

test('no evidence leaves details untouched rather than deleting them', () => {
  const block = { cues: ['随便一条线索'], questions: [{ q: '问题', a: '答案' }] };
  const result = guard.filterDetails(block, []);
  assert.equal(result.skipped, true);
  assert.deepEqual(block.cues, ['随便一条线索']);
});
