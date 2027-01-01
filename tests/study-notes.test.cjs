const test = require('node:test');
const assert = require('node:assert/strict');
const study = require('../desktop/study-notes.cjs');
const coverage = require('../desktop/study-note-coverage.cjs');

const sections = ['第一节 细胞器 / 线粒体', '第一节 细胞器 / 过氧化物酶体', '课堂补充（未对应教材节）', '第一节 细胞器 / 叶绿体'];
const lecture = Array.from({ length: 12 }, (_, index) => {
  const sectionTitle = sections[Math.floor(index / 3)];
  const topic = ['线粒体', '过氧化物酶体', '课堂补充', '叶绿体'][Math.floor(index / 3)];
  return {
    id: 'L' + (index + 1),
    role: 'lecture',
    sectionTitle,
    text: `${topic}第${index + 1}段：TOM20识别导肽，TOM40形成通道，蛋白进入基质后导肽被切除。这一段还说明了膜转运的方向、条件和实验对照，属于课堂知识。`,
  };
});

function payload(messages) {
  const content = String(messages && messages[1] && messages[1].content || '');
  const start = content.lastIndexOf('{"lesson"');
  const startNotes = content.lastIndexOf('{"notes"');
  const startCards = content.lastIndexOf('{"cards"');
  const at = Math.max(start, startNotes, startCards);
  if (at < 0) return {};
  try { return JSON.parse(content.slice(at)); } catch { return {}; }
}

function blockFor(note) {
  return {
    key: note.key,
    title: note.title,
    titleAnchor: note.title,
    kind: '概念',
    core: `${note.title}的核心结论是课堂证据中的分选过程，必须保留方向、条件和结果。`,
    sections: [
      { heading: '定义与条件', kind: 'bullets', items: ['TOM20识别N端导肽，TOM40形成外膜通道，TIM形成内膜通道，三者共同完成输入。', '前体蛋白必须保持非折叠状态，分子伴侣帮助其通过狭窄的膜通道。'] },
      { heading: '过程与结果', kind: 'steps', items: ['前体蛋白在细胞质基质中合成后结合分子伴侣，并被外膜受体识别。', '蛋白经内外膜接触位点的通道进入基质，导肽被基质蛋白酶切除。'] },
    ],
    terms: [{ term: 'TOM20', meaning: '线粒体外膜受体' }],
    example: { kind: '实验', text: '课堂用线粒体蛋白导入实验说明TOM40通道。' },
    confusion: '错误理解：所有信号都被切除 → 正确理解：过氧化物酶体PTS信号不切除 → 为什么：不同细胞器策略不同',
    cues: ['TOM20做什么？', 'TOM40在哪里？', '导肽何时切除？'],
    questions: [
      { q: 'TOM20识别什么？', a: '识别线粒体前体蛋白的N端导肽。' },
      { q: '如果蛋白已经折叠会怎样？', a: '膜通道狭窄，折叠蛋白难以通过。' },
    ],
    links: [{ to: 'n' + (Number(note.key.replace(/\D/g, '')) + 1), type: '先修', reason: '下一步机制' }],
    sourceIds: note.allowedSourceIds,
    doubts: [],
  };
}

function extrasFixture() {
  return {
    synthesis: ['第一条总结', '第二条总结', '第三条总结', '第四条总结', '第五条总结'],
    comparisons: [1, 2, 3, 4].map(index => ({
      title: '对比' + index,
      target: 'n' + index,
      left: 'n' + index,
      right: 'n' + (index + 1),
      columns: ['维度', '对象A', '对象B'],
      rows: [['信号', 'N端', 'C端'], ['切除', '是', '否']],
      sourceIds: ['L' + index],
    })),
    confusions: Array.from({ length: 7 }, (_, index) => ({ wrong: '错误' + index, right: '正确' + index, why: '原因' + index })),
    examQuestions: Array.from({ length: 8 }, (_, index) => ({
      type: '机制',
      question: '题目' + index,
      answer: '答案' + index,
      points: ['得分点'],
      sourceIds: ['L' + (index + 1)],
    })),
    reviewPlan: [
      { stage: '当天', minutes: 10, task: '遮住正文复述' },
      { stage: '24小时内', minutes: 20, task: '做自测题' },
      { stage: '第3天', minutes: 15, task: '重画框架' },
      { stage: '第7天', minutes: 15, task: '混合自测' },
      { stage: '第21天', minutes: 10, task: '讲清主线' },
    ],
  };
}

test('retry requests only missing keys, without replacing a successful sibling',async()=>{
  const base=mockCall({});
  let first, retried=false;
  const r=await study.run({quote:{snap:{evidence:lecture}},call:async(messages,limit,label)=>{
    if(label.startsWith('P5.2 写作')&&!first){
      first=payload(messages).notes;
      return {blocks:[blockFor(first[0])]};
    }
    if(label.startsWith('P5.2 重试 ')){
      retried=true;
      assert.equal(payload(messages).retry,true);
      assert.deepEqual(payload(messages).notes.map(n=>n.key),[first[1].key]);
      return {blocks:[{...blockFor(first[0]),title:'不应覆盖的重试'},blockFor(first[1])]};
    }
    return base(messages,limit,label);
  }});
  assert(retried);
  assert.equal(r.blocks.length,12);
  assert.equal(r.blocks[0].title,first[0].title);
  assert(!r.warnings.some(t=>t.includes('没有写出')));
});

function mockCall(state) {
  return async (messages, maxTokens, label) => {
    if (label === 'P5.2 规划原子笔记') {
      const units = coverage.coverageUnits(lecture);
      return {
        throughLine: '蛋白靠信号序列被分选',
        bigQuestion: '细胞如何把蛋白送到正确位置？',
        questionChain: ['信号是什么？', '如何跨膜？', '如何融合？'],
        notes: units.flatMap((unit, unitIndex) => Array.from({ length: 3 }, (_, offset) => {
          const key = 'n' + (unitIndex * 3 + offset + 1);
          return {
            key,
            title: '课堂主题' + (unitIndex * 3 + offset + 1),
            objective: '理解本段课堂内容',
            kind: '概念',
            textbookSection: unit.textbook ? unit.label : '',
            sourceIds: [unit.ids[offset] || unit.ids[0]],
          };
        })),
        omissions: [],
      };
    }
    if (label === 'P5.2 建立知识框架') {
      return {
        nodes: Array.from({ length: 12 }, (_, index) => ({
          key: 'n' + (index + 1),
          points: ['要点' + (index + 1)],
          relations: index < 11 ? [{ to: 'n' + (index + 2), type: '先修', reason: '下一步' }] : [],
        })),
        comparisons: [{ topic: '对比', left: 'n1', right: 'n2', dimensions: ['维度'] }],
      };
    }
    if (label.startsWith('P5.2 写作') || label.startsWith('P5.2 重试')) {
      const data = payload(messages);
      return { blocks: (data.notes || []).map(blockFor) };
    }
    if (label === 'P5.2 独立核查') {
      return { issues: [], edits: [], drops: [], coverage: [], linkFixes: [] };
    }
    if (label === 'P5.2 整理复习包') return extrasFixture();
    if (label === 'P5.2 补写未归属单元') return { blocks: [] };
    if (label === '修正知识卡标题') return { titles: [] };
    return {};
  };
}

test('a truncated audit cannot edit a card, hide a failed batch, or block other batches',async()=>{
  const base=mockCall({});
  let calls=0,verification=[],writerTopics=[];
  const evidence=lecture.map((s,i)=>i===0?{...s,text:s.text+'大家一定要记住导肽识别。',cleanText:s.text}:s);
  const result=await study.run({quote:{snap:{evidence}},call:async(messages,limit,label)=>{
    if(label.startsWith('P5.2 写作')&&!writerTopics.length)writerTopics=payload(messages).otherTopics;
    if(label==='P5.2 独立核查'){
      calls++;
      const p=payload(messages);
      assert.equal(p.cards.length,6);
      assert.equal(p.evidence.length,6);
      assert.equal(p.units,undefined);
      assert.equal(p.otherTopics.length,6);
      assert.ok(!messages[1].content.includes('"coverage"'));
      if(calls===1)return {outputIncomplete:true,edits:[],issues:[],drops:[{key:'n1'}]};
      return {edits:[],issues:[{key:'n7',quote:'形成外膜通道',reason:'方向疑点'}],drops:[{key:'n1'}]};
    }
    if(label.startsWith('核对教材')){
      verification=JSON.parse(messages[1].content);
      return {items:[]};
    }
    return base(messages,limit,label);
  }});
  assert.equal(calls,2);
  assert.equal(writerTopics.length,10);
  assert.ok(!writerTopics.some(t=>t.key==='n1'||t.key==='n2'));
  assert.equal(verification[0].claim,'形成外膜通道');
  assert.equal(result.blocks.length,12);
  assert.equal(result.blocks[0].priority,3);
  assert.equal(result.blocks[0].emphasis,'重点');
  assert.equal(result.quality.outputIncomplete,true);
  assert.deepEqual(result.quality.critic.failed,[['n1','n2','n3','n4','n5','n6']]);
  assert.ok(result.warnings.some(w=>w.includes('独立核查')));
  assert.ok(result.blocks.every(b=>!b.text.includes('独立核查')));
});

test('formal note route resolves doubts before review and respects offline setting',async()=>{
  const base=mockCall({});let searches=0,checks=0;
  const result=await study.run({quote:{snap:{evidence:lecture,professionalVerificationEnabled:false},search:async()=>{searches++;return []}},
    call:async(messages,limit,label)=>{
      if(label.startsWith('核对教材')){
        checks++;
        return {items:[{id:0,decision:'unknown',query:'mitochondrial protein'}]};
      }
      if(label==='P5.2 整理复习包')assert.ok(!messages[1].content.includes('证据不足的原句'));
      const raw=await base(messages,limit,label);
      const b=raw.blocks?.find(x=>x.key==='n1');
      if(b){b.sections[0].items.push('证据不足的原句。');b.doubts.push({quote:'证据不足的原句'});}
      return raw;
    }});
  assert.equal(checks,1);assert.equal(searches,0);
  assert.equal(result.quality.evidenceReport.remaining,1);
  assert.ok(result.blocks[0].text.includes('证据不足的原句'));
});

test('study_notes_v1 produces atomic notes with coverage, recall, links and extras', async () => {
  const state = {};
  const quote = {
    model: 'deepseek-v4.1-flash-1017',
    snap: { course: '细胞生物学', name: '细胞内蛋白分选', evidence: lecture },
    glossary: new Set(['TOM20', 'TOM40']),
  };
  const result = await study.run({ quote, call: mockCall(state), common: '只依据给定资料。' });
  assert.equal(result.blocks.length, 12);
  assert.equal(result.quality.workflow, 'study_notes_v1');
  assert.equal(result.quality.coverage.rate, 1);
  assert.deepEqual(result.quality.coverage.unassigned, []);
  assert.equal(result.quality.extras.synthesis, 5);
  assert.equal(result.quality.extras.comparisons, 4);
  assert.equal(result.quality.extras.confusions, 7);
  assert.equal(result.quality.extras.examQuestions, 8);
  assert.equal(result.quality.extras.reviewPlan, 5);
  assert.ok(result.blocks.every(block => (block.cues || []).length >= 3));
  assert.ok(result.blocks.every(block => (block.questions || []).length >= 1));
  assert.ok(result.blocks.some(block => (block.relatedKeys || []).length > 0));
  assert.ok(result.blocks.every(block => block.evidenceQuotes.every(quote => quote.quote.length >= 12)));
  assert.ok(result.summary.some(item => item.title === '覆盖与出处'));
  assert.ok(result.summary.some(item => item.title === '考试型自测'));
  assert.ok(result.summary.some(item => item.title === '横向对比'));
  assert.ok(result.blocks.every(block => block.expandedDetails.includes('课堂原句')));
  assert.ok(result.blocks.every(block => !block.expandedDetails.includes('回忆提示')));
  assert.ok(result.blocks.every(block => !block.expandedDetails.includes('自测')));
  assert.equal(result.quality.outputIncomplete, false);
  assert.equal(result.quality.writerCalls, 6);
  assert.equal(result.quality.coverage.coveredSegments, 12);
});

test('a coverage repair card receives the same details, quotes and title checks', async () => {
  const state = {};
  const quote = {
    model: 'deepseek-v4.1-flash-1017',
    snap: { evidence: lecture },
    glossary: new Set(['TOM20', 'TOM40']),
  };
  const missing = lecture.slice(9);
  const result = await study.run({
    quote,
    common: '',
    call: async (messages, maxTokens, label) => {
      if (label === 'P5.2 规划原子笔记') {
        return {
          notes: lecture.slice(0, 9).map((source, index) => ({
            key: 'n' + (index + 1), title: '主题' + (index + 1), objective: '目标', kind: '概念', sourceIds: [source.id],
          })),
          omissions: [],
        };
      }
      if (label === 'P5.2 补写未归属单元') {
        return {
          blocks: [{
            key: 'r1', title: '叶绿体转运', titleAnchor: '叶绿体转运', kind: '概念',
            core: '叶绿体转运的核心结论是TOM20识别导肽，TOM40形成通道。',
            sections: [{ heading: '过程', kind: 'steps', items: ['TOM20识别N端导肽。', 'TOM40形成通道并完成输入。'] }],
            cues: ['TOM20做什么？', 'TOM40在哪里？', '导肽何时切除？'],
            questions: [{ q: 'TOM20识别什么？', a: '识别N端导肽。' }],
            sourceIds: missing.map(source => source.id),
          }],
        };
      }
      return mockCall(state)(messages, maxTokens, label);
    },
  });
  const repaired = result.blocks.find(block => block.key === 'r1');
  assert.ok(repaired, 'repair card is kept');
  assert.equal(result.quality.coverage.rate, 1);
  assert.ok(repaired.evidenceQuotes.length > 0);
  assert.ok(repaired.expandedDetails.includes('课堂原句'));
  assert.ok(!repaired.expandedDetails.includes('回忆提示'));
  assert.ok(!repaired.expandedDetails.includes('自测'));
  assert.ok(repaired.text.length <= 700);
});

test('named examples need explanations even when cited or next to a cited segment', async () => {
  const extra = {id:'new',role:'lecture',sectionTitle:lecture[0].sectionTitle,
    text:'这种结构叫做生长锥，growth cone。它位于突起的末端。'};
  const snap = {evidence:[lecture[0],extra,...lecture.slice(1)]};
  const run = async (cited, answer) => {
    const base = mockCall({});
    let request, reviewed = false;
    const result = await study.run({quote:{snap},call:async (messages,limit,label) => {
      if (label.includes('补写未归属')) {
        request=JSON.parse(messages[1].content.split('\n').at(-1));
        return {updates:[{key:'n1',sourceIds:['new'],sections:[
          {kind:'paragraph',heading:'生长锥',items:[answer]}]}]};
      }
      if (label.includes('独立核查') && payload(messages).cards?.some(c=>c.text.includes(answer))) reviewed=true;
      const value=await base(messages,limit,label);
      if(label.includes('规划原子')) value.notes[0].sourceIds.push('new');
      if(label.includes('写作') && value.blocks[0].key==='n1'){
        value.blocks[0].sourceIds = cited ? ['L1','new'] : ['L1'];
        value.blocks[0].terms.push({term:'生长锥',meaning:'growth cone'});
      }
      return value;
    }});
    return {result,request,reviewed};
  };
  for(const cited of [false,true]){
    const {request,result,reviewed}=await run(cited,'生长锥位于突起的末端。');
    assert.ok(request?.cards.some(c=>c.key==='n1'));
    assert.deepEqual(request.units.flatMap(u=>u.sourceIds),['new']);
    assert.ok(!request.units[0].text.includes('TOM20'));
    assert.deepEqual(request.units[0].points,['生长锥']);
    assert.ok(reviewed);
    assert.equal(result.blocks.length,12);
    assert.match(result.blocks[0].text,/生长锥位于突起的末端/);
    assert.equal(result.blocks[0].sourceIds.filter(id=>id==='new').length,1);
    assert.deepEqual(result.quality.coverage.missingPoints,[]);
    assert.equal(result.quality.calls.coverage,1);
    const bad=(await run(cited,'本段继续讲蛋白转运。')).result;
    assert.ok(!bad.blocks[0].text.includes('本段继续'));
    assert.ok(bad.warnings.some(w=>w.includes('生长锥')));
    assert.ok(bad.quality.outputIncomplete);
    if(!cited) assert.deepEqual(bad.quality.coverage.unassigned,['new']);
  }
});

test('a question removed by the detail guard still leaves one grounded self-test', async () => {
  const quote = {
    model: 'deepseek-v4.1-flash-1017',
    snap: { evidence: lecture },
    glossary: new Set(['TOM20', 'TOM40']),
  };
  const call = async (messages, maxTokens, label) => {
    if (label.startsWith('P5.2 写作') || label.startsWith('P5.2 重试')) {
      const data = payload(messages);
      return { blocks: (data.notes || []).map((note, index) => ({ ...blockFor(note), questions: index === 0 ? [{ q: 'HSP999如何工作？', a: '课堂未讲。' }] : blockFor(note).questions })) };
    }
    return mockCall({})(messages, maxTokens, label);
  };
  const result = await study.run({ quote, call, common: '' });
  assert.equal(result.blocks[0].questions.length, 1);
  assert.match(result.blocks[0].questions[0].q, /请用自己的话解释/);
});

test('a card without writer questions receives one grounded recall question', async () => {
  const quote = {
    model: 'deepseek-v4.1-flash-1017',
    snap: { evidence: lecture },
    glossary: new Set(['TOM20', 'TOM40']),
  };
  const call = async (messages, maxTokens, label) => {
    if (label.startsWith('P5.2 写作') || label.startsWith('P5.2 重试')) {
      const data = payload(messages);
      return { blocks: (data.notes || []).map((note, index) => ({ ...blockFor(note), questions: index === 0 ? [] : blockFor(note).questions })) };
    }
    return mockCall({})(messages, maxTokens, label);
  };
  const result = await study.run({ quote, call, common: '' });
  assert.equal(result.blocks[0].questions.length, 1);
  assert.ok(result.blocks[0].questions[0].q);
  assert.equal(result.quality.cues.missingQuestions, 0);
  assert.equal(result.quality.outputIncomplete, false);
});

test('an extras reply without comparison tables is accepted instead of retried', async () => {
  let extrasCalls = 0;
  const quote = {
    model: 'deepseek-v4.1-flash-1017',
    snap: { evidence: lecture },
    glossary: new Set(['TOM20', 'TOM40']),
  };
  const call = async (messages, maxTokens, label) => {
    if (label === 'P5.2 整理复习包') {
      extrasCalls += 1;
      return { ...extrasFixture(), comparisons: [] };
    }
    return mockCall({})(messages, maxTokens, label);
  };
  const result = await study.run({ quote, call, common: '' });
  assert.equal(extrasCalls, 1);
  assert.equal(result.quality.extras.comparisons, 0);
  assert.equal(result.quality.calls.extras, 1);
  assert.equal(result.quality.outputIncomplete, false);
  assert.ok(result.blocks.every(block => !block.expandedDetails.includes('横向对比')));
});

test('critic edits cannot delete the core conclusion or a section body', () => {
  const core = '信号肽引导核糖体到内质网膜，这是本卡的核心结论。';
  const blocks = [{ key: 'n1', title: '信号肽', core, text: core + '\n\n## 过程\n\n1. SRP结合信号肽。\n2. 核糖体结合易位子。' }];
  const result = study.applyCritic(blocks, {
    edits: [
      { key: 'n1', before: core, after: '' },
      { key: 'n1', before: '1. SRP结合信号肽。', after: '。' },
    ],
  });
  assert.equal(result.applied, 0);
  assert.equal(result.rejected, 2);
  assert.ok(result.blocks[0].text.startsWith(core));
  assert.ok(result.blocks[0].text.includes('SRP结合信号肽'));
});

test('a coverage gap is reported instead of silently dropped', async () => {
  const state = {};
  const quote = {
    model: 'deepseek-v4.1-flash-1017',
    snap: { evidence: lecture },
    glossary: new Set(),
  };
  const result = await study.run({
    quote,
    common: '',
    call: async (messages, maxTokens, label) => {
      if (label === 'P5.2 规划原子笔记') {
        return {
          notes: lecture.slice(0, 9).map((source, index) => ({
            key: 'n' + (index + 1),
            title: '主题' + (index + 1),
            objective: '目标',
            kind: '概念',
            sourceIds: [source.id],
          })),
          omissions: [],
        };
      }
      return mockCall(state)(messages, maxTokens, label);
    },
  });
  assert.equal(result.quality.coverage.rate, 9 / 12);
  assert.equal(result.quality.coverage.unassigned.length, 3);
  assert.equal(result.quality.outputIncomplete, true);
  assert.ok(result.warnings.some(text => text.includes('未归属')));
});

test('evidence quotes fall back to a verbatim window when a sentence is too long', () => {
  const text = '线粒体' + '甲'.repeat(300);
  const block = { key: 'n1', title: '线粒体', terms: [], sourceIds: ['L1'] };
  study.pickEvidenceQuotes([block], { evidence: [{ id: 'L1', role: 'lecture', text, location: '00:10' }] });
  assert.equal(block.evidenceQuotes.length, 1);
  assert.ok(text.includes(block.evidenceQuotes[0].quote));
  assert.ok(block.evidenceQuotes[0].quote.length >= 12);
  assert.ok(block.evidenceQuotes[0].quote.length <= 160);
  assert.equal(block.evidenceStatus, 'verbatim');
});

test('a source shorter than twelve characters still reports its location', () => {
  const block = { key: 'n1', title: '短句', terms: [], sourceIds: ['L1'] };
  study.pickEvidenceQuotes([block], { evidence: [{ id: 'L1', role: 'lecture', text: '好的。', location: '00:02' }] });
  assert.equal(block.evidenceQuotes.length, 0);
  assert.equal(block.evidenceStatus, 'source_location');
});

test('evidence quotes use the raw transcript rather than the cleaned writing copy', () => {
  const raw = '原始课堂里老师说线粒体外膜由TOM20识别导肽，TOM40形成通道，这段原话需要逐字保留。';
  const clean = '线粒体外膜由TOM20识别导肽，TOM40形成通道。';
  const block = { key: 'n1', title: '线粒体蛋白导入', terms: [], sourceIds: ['L1'] };
  study.pickEvidenceQuotes([block], { evidence: [{ id: 'L1', role: 'lecture', text: raw, cleanText: clean, location: '00:10' }] });
  assert.equal(block.evidenceQuotes.length, 1);
  assert.ok(raw.includes(block.evidenceQuotes[0].quote));
  assert.ok(!clean.includes(block.evidenceQuotes[0].quote));
});

test('extras comparisons accept card titles and object rows', () => {
  const blocks = [
    { key: 'n1', title: '线粒体', sourceIds: ['L1'], questions: [] },
    { key: 'n2', title: '叶绿体', sourceIds: ['L2'], questions: [] },
  ];
  const extras = study.normalizeExtras({
    comparisons: [{
      title: '线粒体与叶绿体',
      target: '线粒体',
      left: '线粒体',
      right: '叶绿体',
      columns: ['维度', '线粒体', '叶绿体'],
      rows: [{ 维度: '膜', 线粒体: '双层', 叶绿体: '双层' }],
      sourceIds: ['L1'],
    }],
  }, blocks, { nodes: [] }, new Set(['L1', 'L2']));
  assert.equal(extras.comparisons.length, 1);
  assert.equal(extras.comparisons[0].target, 'n1');
  assert.equal(extras.comparisons[0].left, 'n1');
  assert.equal(extras.comparisons[0].right, 'n2');
  assert.deepEqual(extras.comparisons[0].rows, [['膜', '双层', '双层']]);
  assert.equal(extras.comparisonsRejected, 0);
});

test('extras comparisons drop a leading row number instead of the whole table', () => {
  const blocks = [{ key: 'n1', title: '线粒体', sourceIds: ['L1'], questions: [] }];
  const extras = study.normalizeExtras({
    comparisons: [{
      target: 'n1',
      columns: ['维度', '对象A', '对象B'],
      rows: [['1', '膜', '双层', '双层']],
      sourceIds: ['L1'],
    }],
  }, blocks, { nodes: [] }, new Set(['L1']));
  assert.equal(extras.comparisons.length, 1);
  assert.deepEqual(extras.comparisons[0].rows, [['膜', '双层', '双层']]);
});

test('a full outline merges orphan units into an existing card instead of dropping them', async () => {
  const extraSegments = Array.from({ length: 3 }, (_, index) => ({
    id: 'L' + (13 + index), role: 'lecture', sectionTitle: '第一节 细胞器 / 核糖体',
    text: '核糖体由大小亚基组成，翻译时结合mRNA并完成蛋白质合成。',
  }));
  const longLecture = [...lecture, ...extraSegments];
  const quote = {
    model: 'deepseek-v4.1-flash-1017',
    snap: { evidence: longLecture },
    glossary: new Set(['TOM20', 'TOM40']),
  };
  const result = await study.run({
    quote,
    common: '',
    call: async (messages, maxTokens, label) => {
      if (label === 'P5.2 规划原子笔记') {
        return {
          notes: Array.from({ length: 18 }, (_, index) => ({
            key: 'n' + (index + 1),
            title: '主题' + (index + 1),
            objective: '目标',
            kind: '概念',
            sourceIds: [lecture[index % lecture.length].id],
          })),
          omissions: [],
        };
      }
      if (label === 'P5.2 合并未归属单元') {
        return {
          updates: [{
            key: 'n1',
            sections: [{ heading: '核糖体', kind: 'bullets', items: ['核糖体由大小亚基组成，翻译时结合mRNA。'] }],
            sourceIds: extraSegments.map(source => source.id),
          }],
        };
      }
      return mockCall({})(messages, maxTokens, label);
    },
  });
  assert.equal(result.quality.coverage.rate, 1);
  assert.deepEqual(result.quality.coverage.unassigned, []);
  assert.equal(result.quality.coverage.repair.merged, 1);
  const target = result.blocks.find(block => block.key === 'n1');
  assert.ok(target.text.includes('核糖体由大小亚基组成'));
  assert.ok(target.text.includes('## 核糖体'), 'merged section heading is appended to authoritative text');
  assert.ok((target.sections || []).some(section => section.heading === '核糖体'), 'merged section is kept as structural metadata');
  assert.ok(target.sourceIds.includes('L13'));
});

test('merge updates cannot borrow a source outside the orphan units', async () => {
  const extraSegments = Array.from({ length: 3 }, (_, index) => ({
    id: 'L' + (13 + index), role: 'lecture', sectionTitle: '第一节 细胞器 / 核糖体',
    text: '核糖体由大小亚基组成，翻译时结合mRNA并完成蛋白质合成。',
  }));
  const longLecture = [...lecture, ...extraSegments];
  const quote = {
    model: 'deepseek-v4.1-flash-1017',
    snap: { evidence: longLecture },
    glossary: new Set(),
  };
  const result = await study.run({
    quote,
    common: '',
    call: async (messages, maxTokens, label) => {
      if (label === 'P5.2 规划原子笔记') {
        return {
          notes: Array.from({ length: 18 }, (_, index) => ({
            key: 'n' + (index + 1), title: '主题' + (index + 1), objective: '目标', kind: '概念',
            sourceIds: [lecture[index % lecture.length].id],
          })),
          omissions: [],
        };
      }
      if (label === 'P5.2 合并未归属单元') {
        return { updates: [{ key: 'n2', sections: [{ heading: '越界', kind: 'bullets', items: ['不应写入。'] }], sourceIds: ['L1'] }] };
      }
      return mockCall({})(messages, maxTokens, label);
    },
  });
  assert.equal(result.quality.coverage.unassigned.length, 3);
  assert.equal(result.quality.coverage.repair.saturated, true);
  assert.ok(result.blocks.every(block => !block.text.includes('不应写入')));
});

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

test('long flows keep the writer’s steps even when inline arrows make more than seven nodes', () => {
  const items = ['起始状态', '结合→解离', '水解→弱结合', '释放→摆动', '复位→循环'];
  const [section] = study.normalizeSections({sections:[{heading:'运动循环',kind:'flow',items}]});
  assert.equal(section?.kind,'steps');
  assert.deepEqual(section.items,items);
  const text = study.serializeSections([section]);
  assert.ok(text.includes('## 运动循环'));
  assert.ok(text.includes('5. 复位→循环'));
  for (const source of [items.join('→'),items.join('→').split('→')]) {
    const [fallback] = study.normalizeSections({sections:[{heading:'过程',kind:'flow',items:source}]});
    assert.equal(fallback.kind,'steps');
    assert.ok(fallback.items.length<=5);
    assert.equal(fallback.items.join('→').replace(/\s/g,''),items.join('→'));
  }
});

test('a fourth paragraph is retained within the five-item section limit', () => {
  const items=['定义。','分类。','分布。','适用条件与例外。'];
  const [section]=study.normalizeSections({sections:[{heading:'组成',kind:'paragraph',items}]});
  assert.deepEqual(section.items,items);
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

test('table cells with numeric zero are preserved', () => {
  const sections = study.normalizeSections({sections: [
    {heading: '数量', kind: 'table', columns: ['维度', 'A', 'B'], rows: [['数量', 1, 0], ['方向', '出', '入']]},
  ]});
  assert.equal(sections.length, 1);
  assert.deepEqual(sections[0].rows, [['数量', '1', '0'], ['方向', '出', '入']]);
});

test('flow nodes with numeric zero are preserved', () => {
  const [section] = study.normalizeSections({sections: [
    {heading: '过程', kind: 'flow', items: ['起点', 0, '终点']},
  ]});
  assert.deepEqual(section.items, ['起点', '0', '终点']);
});

test('extras comparison rows preserve numeric zero cells', () => {
  const blocks = [{key: 'n1', title: '线粒体', sourceIds: ['L1'], questions: []}];
  const extras = study.normalizeExtras({
    comparisons: [{
      target: 'n1',
      columns: ['维度', 'A', 'B'],
      rows: [['数量', 1, 0], ['方向', '出', '入']],
      sourceIds: ['L1'],
    }],
  }, blocks, {nodes: []}, new Set(['L1']));
  assert.deepEqual(extras.comparisons[0].rows, [['数量', '1', '0'], ['方向', '出', '入']]);
});

test('coverage merge appends to authoritative text without resurrecting a removed table', () => {
  const block = {
    key: 'n1', title: '线粒体蛋白输入', core: '核心结论。',
    sections: [
      {heading: '定义', kind: 'paragraph', items: ['课堂定义。']},
      {heading: '比较', kind: 'table', columns: ['维度', 'A', 'B'], rows: [['场所', '质', '核']]},
    ],
    sourceIds: ['L1'],
  };
  block.text = study.serializeNote(block);
  const critic = study.applyCritic([block], {
    edits: [{
      key: 'n1',
      before: '| 维度 | A | B |\n| --- | --- | --- |\n| 场所 | 质 | 核 |',
      after: '比较内容已由核查删除。',
    }],
  });
  const [edited] = critic.blocks;
  assert.ok(!edited.text.includes('| 维度 |'), 'critic edit removes the table from text');
  const merged = study.applyCoverageMerge([edited], {
    updates: [{
      key: 'n1',
      sections: [{heading: '补充', kind: 'bullets', items: ['核糖体由大小亚基组成。']}],
      sourceIds: ['L2'],
    }],
  }, {allowed: new Set(['L2']), unitIds: new Map(), lectureIds: new Set(['L2'])});
  assert.equal(merged.length, 1);
  assert.ok(!edited.text.includes('| 维度 |'), 'saved text has no table rows');
  assert.ok(!edited.text.includes('| --- |'), 'saved text has no table separator');
  assert.ok(edited.text.includes('比较内容已由核查删除。'), 'critic sentence survives the merge');
  assert.ok(edited.text.includes('课堂定义。'), 'existing text is preserved verbatim');
  assert.ok(edited.text.includes('## 补充'));
  assert.ok(edited.text.includes('核糖体由大小亚基组成。'));
  assert.ok(edited.sections.some(section => section.heading === '补充'));
  assert.ok(edited.sourceIds.includes('L2'));

  const duplicate = study.applyCoverageMerge([edited], {
    updates: [{
      key: 'n1',
      sections: [{heading: '补充', kind: 'bullets', items: ['重复内容。']}],
      sourceIds: ['L2'],
    }],
  }, {allowed: new Set(['L2']), unitIds: new Map(), lectureIds: new Set(['L2'])});
  assert.equal(duplicate.length, 0, 'an existing heading is skipped');
  assert.ok(!edited.text.includes('重复内容。'));
});

test('comparison sourceIds fall back to the compared cards and drop only when none exist', () => {
  const blocks = [
    {key: 'n1', title: '线粒体', sourceIds: ['L1']},
    {key: 'n2', title: '叶绿体', sourceIds: ['L2']},
  ];
  const extras = study.normalizeExtras({
    comparisons: [
      {target: 'n1', left: 'n1', right: 'n2', columns: ['维度', 'A', 'B'], rows: [['结构', 'a', 'b'], ['功能', 'c', 'd']]},
      {target: 'n1', left: 'n1', right: 'n2', columns: ['维度', 'A', 'B'], rows: [['结构', 'a', 'b'], ['功能', 'c', 'd']], sourceIds: ['unknown']},
    ],
  }, blocks, {nodes: []}, new Set(['L1', 'L2']));
  assert.equal(extras.comparisons.length, 2);
  assert.deepEqual(extras.comparisons[0].sourceIds.slice().sort(), ['L1', 'L2']);
  assert.deepEqual(extras.comparisons[1].sourceIds.slice().sort(), ['L1', 'L2']);
  assert.equal(extras.comparisonsRejected, 0);

  const noSources = study.normalizeExtras({
    comparisons: [{
      target: 'n1', left: 'n1', right: 'n2',
      columns: ['维度', 'A', 'B'], rows: [['结构', 'a', 'b']],
    }],
  }, [{key: 'n1', title: '甲', sourceIds: []}, {key: 'n2', title: '乙', sourceIds: []}], {nodes: []}, new Set());
  assert.equal(noSources.comparisons.length, 0, 'no card source means the comparison is dropped');
  assert.equal(noSources.comparisonsRejected, 1);
});

test('links store the target title instead of only the key', () => {
  const block = study.normalizeBlock({
    title: '线粒体', kind: '概念', core: '核心结论。',
    sections: [{heading: '定义', kind: 'paragraph', items: ['课堂定义。']}],
    links: [{to: 'n2', type: '对比', reason: '与叶绿体比较'}],
    questions: [{q: '问？', a: '答。'}],
    sourceIds: ['L1'],
  }, {key: 'n1', title: '线粒体', kind: '概念', objective: '', sourceIds: ['L1'], textbookSection: ''}, {
    snap: {evidence: [{id: 'L1', role: 'lecture', text: '课堂资料。'}]},
    byKey: new Map([['n2', '叶绿体']]),
  });
  assert.equal(block.links[0].to, 'n2');
  assert.equal(block.links[0].title, '叶绿体');
});

test('summary confusions use the labels the summary page parses', () => {
  const summary = study.buildSummary([], {
    synthesis: [], comparisons: [], examQuestions: [], reviewPlan: [],
    confusions: [{wrong: '信号肽被切除', right: '信号肽不被切除', why: '两类信号策略不同'}],
  }, {coveredSegments: 1, totalSegments: 1, rate: 1, unassigned: []}, {
    throughLine: '', bigQuestion: '', questionChain: [], omissions: [],
  }, []);
  const row = summary.find(item => item.title === '常见混淆');
  assert.equal(row.text, '1. 错误理解：信号肽被切除 → 正确理解：信号肽不被切除 → 为什么：两类信号策略不同');
});

test('core, sections and terms are capped at the contract limits', () => {
  const block = study.normalizeBlock({
    title: '长标题', kind: '概念', core: '核'.repeat(200),
    sections: Array.from({length: 7}, (_, index) => ({heading: '小节' + index, kind: 'paragraph', items: ['内容。']})),
    terms: Array.from({length: 9}, (_, index) => ({term: '术语' + index, meaning: '含义'})),
    questions: [{q: '问？', a: '答。'}], cues: [], sourceIds: ['L1'],
  }, {key: 'n1', title: '主题', kind: '概念', objective: '目标', sourceIds: ['L1'], textbookSection: ''}, {
    snap: {evidence: [{id: 'L1', role: 'lecture', text: '课堂资料。'}]},
    byKey: new Map(),
  });
  assert.equal(block.sections.length, 5);
  assert.equal(block.terms.length, 6);
  assert.equal(Array.from(block.text.split('\n\n')[0]).length, 120);
});

test('a long core is clamped once and critic edits still apply', () => {
  const longCore = '核'.repeat(150);
  const block = study.normalizeBlock({
    title: '长结论卡', kind: '概念', core: longCore,
    sections: [{heading: '定义', kind: 'paragraph', items: ['课堂定义内容。']}],
    terms: [], cues: ['线索？'], questions: [{q: '问？', a: '答。'}], sourceIds: ['L1'],
  }, {key: 'n1', title: '长结论卡', kind: '概念', objective: '目标', sourceIds: ['L1'], textbookSection: ''}, {
    snap: {evidence: [{id: 'L1', role: 'lecture', text: '课堂资料。'}]},
    byKey: new Map(),
  });
  assert.equal(Array.from(block.core).length, 120, 'normalized core itself is clamped');
  const critic = study.applyCritic([block], {
    edits: [{key: 'n1', before: '课堂定义内容。', after: '课堂定义内容已修正。'}],
  });
  assert.equal(critic.applied, 1);
  assert.equal(critic.rejected, 0);
  const [edited] = critic.blocks;
  assert.equal(edited.text.split(block.core).length - 1, 1, 'the body contains the core exactly once');
  assert.ok(edited.text.includes('课堂定义内容已修正。'));
});

test('a second update to the same full card keeps the closing review and its sources', () => {
  const block = blockFor({key:'n1', title:'结构', allowedSourceIds:['L1']});
  block.sections.push({heading:'对照', kind:'paragraph', items:['对照实验。']});
  block.text = study.serializeNote(block);
  const updates = [
    {key:'n1', sourceIds:['L2'], sections:['结构','功能'].map(heading=>({heading,kind:'paragraph',items:['知识点。']}))},
    {key:'n1', sourceIds:['L3'], sections:[{heading:'课程回顾',kind:'bullets',items:['信号转导与细胞活动的关系。']}]},
  ];
  const options = {allowed:new Set(['L2','L3']), unitIds:new Map(), lectureIds:new Set(['L1','L2','L3'])};
  study.applyCoverageMerge([block], {updates}, options);
  assert.equal(block.sections.length, 5);
  assert.ok(block.expandedDetails?.includes('信号转导与细胞活动的关系。'));
  assert.deepEqual(block.sourceIds,['L1','L2','L3']);
  assert.deepEqual(study.applyCoverageMerge([block], {updates}, options), []);
});

test('coverage merge respects the five-section and six-term caps', () => {
  const block = {
    key: 'n1', title: '合并卡', core: '核心结论。',
    sections: Array.from({length: 4}, (_, index) => ({heading: '原有' + index, kind: 'paragraph', items: ['内容' + index + '。']})),
    terms: Array.from({length: 5}, (_, index) => ({term: '原术语' + index, meaning: '含义'})),
    sourceIds: ['L1'],
  };
  block.text = study.serializeNote(block);
  const merged = study.applyCoverageMerge([block], {
    updates: [{
      key: 'n1',
      sections: [
        {heading: '新增1', kind: 'bullets', items: ['新内容1。']},
        {heading: '新增2', kind: 'bullets', items: ['新内容2。']},
      ],
      terms: [{term: '新术语1', meaning: '含义'}, {term: '新术语2', meaning: '含义'}],
      sourceIds: ['L2'],
    }],
  }, {allowed: new Set(['L2']), unitIds: new Map(), lectureIds: new Set(['L2'])});
  assert.equal(merged.length, 1);
  assert.equal(block.sections.length, 5, 'coverage merge cannot exceed five sections');
  assert.equal((block.text.match(/^## /gm) || []).length, 5, 'serialized body has five sections');
  assert.ok(block.text.includes('新增1'));
  assert.ok(!block.text.includes('新增2'), 'only the section that fits is appended');
  assert.equal(block.terms.length, 6, 'coverage merge cannot exceed six terms');
  assert.equal(block.terms[5].term, '新术语1');
});

test('short-note merge caps terms, cues and questions at contract limits', () => {
  const target = {
    key: 'n2', title: '目标卡', text: '目标正文。'.repeat(60), textbookSection: '第一节', sourceIds: ['L2'],
    terms: Array.from({length: 5}, (_, index) => ({term: '目标术语' + index, meaning: '含义'})),
    cues: Array.from({length: 5}, (_, index) => '目标线索' + index), questions: [{q: '目标问1？', a: '答'}, {q: '目标问2？', a: '答'}],
    links: [], doubts: [],
  };
  const short = {
    key: 'n1', title: '短卡', text: '短卡正文。', textbookSection: '第一节', sourceIds: ['L1'],
    terms: Array.from({length: 3}, (_, index) => ({term: '短卡术语' + index, meaning: '含义'})),
    cues: Array.from({length: 3}, (_, index) => '短卡线索' + index), questions: [{q: '短卡问1？', a: '答'}, {q: '短卡问2？', a: '答'}],
    links: [], doubts: [],
  };
  const merged = coverage.mergeShortNotes([short, target], {minChars: 150, maxNotes: 18});
  assert.equal(merged.blocks.length, 1);
  const block = merged.blocks[0];
  assert.equal(block.terms.length, 6, 'short-note merge caps terms at six');
  assert.equal(block.cues.length, 6, 'short-note merge caps cues at six');
  assert.equal(block.questions.length, 3, 'short-note merge caps questions at three');
});
