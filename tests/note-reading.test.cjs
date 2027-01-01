const test = require('node:test');
const assert = require('node:assert/strict');
const reading = require('../desktop/note-reading.cjs');

test('semantic candidates refer back to the primary card and preserve ordered steps and answer cues',()=>{
  const blocks=[
    {key:'a',title:'踏车行为',text:'## 定义\n一种叫做踏车行为的现象。'},
    {key:'b',title:'组装',text:'## 组装\n1. **结论：**末端持续变化并出现长度不变的踏车行为，实验条件非常重要。',questions:[{q:'什么情况？',a:'长度不变'}]}
  ];
  const targets=reading.targets(blocks,[],[{primary:'a',secondary:'b',topics:['踏车行为']}]);
  assert.equal(targets.length,1);
  assert.equal(targets[0].primary,'a');
  assert.ok(targets[0].before.startsWith('末端持续'));
  const submit=text=>reading.finish(blocks,{condense:[{id:'p1',text}]},[],targets);
  assert.equal(submit('末端持续变化出现踏车行为，实验条件非常重要。').applied,0);
  assert.equal(submit('末端变化且长度不变，出现踏车行为，实验条件很重要。').applied,1);
  assert.match(blocks[1].text,/1\. \*\*结论：\*\*末端/);
});

test('only nominated prose may be shortened, on one side per pair',()=>{
  const line='这种结构在快速伸长的过程中，末端的亚基持续进行交换。';
  const text='这种结构快速伸长时，末端的亚基持续进行交换。';
  const blocks=['a','b'].map(key=>({key,title:key,text:'## 原理\n'+line}));
  const targets=reading.targets(blocks,reading.sharedPassages(blocks),[]);
  assert.equal(targets.length,2);
  const review={condense:[{id:'p3',text},{id:'p1',text:line+'参见其他卡片。'},{id:'p1',text},{id:'p2',text}],
    edits:[{key:'b',before:line,after:text}]};
  const result=reading.finish(blocks,review,[],targets);
  assert.equal(result.applied,1);
  assert.equal(result.rejected,3);
  assert.equal(blocks[1].text,'## 原理\n'+line);
  assert.equal(blocks[0].text,'## 原理\n'+text);
});
const guard = require('../desktop/detail-guard.cjs');

test('parallel labels keep the English gloss in bold without swallowing prose',()=>{
  for (const name of ['成束蛋白（bundling protein）','丝束蛋白（fimbrin）','绒毛蛋白（villin）',
    'α-辅肌动蛋白（α-actinin）','中间丝（intermediate filament，IF）','细胞皮层 (cell cortex)']) {
    for (const separator of ['：', '： ', ': ']) {
      const out=reading.formatBody('- '+name+separator+'说明');
      assert.equal(out,'- **'+name+separator[0]+'**'+separator.slice(1)+'说明');
      assert.equal(reading.formatBody(out),out);
    }
  }
  for(const line of ['- 这种结构在不同条件下可以出现以下几种变化：结果','- 观察后，得到结论：无变化',
    '- 10:30 开始','- https://example.org','- **原文：**内容','- 当（待确认：原图）出现时','- 注：   '])
    assert.equal(reading.formatBody(line),line);
});

test('split dense prose without losing content, formulas or table structure',()=>{
  const long='结构特征与功能。'.repeat(27);
  const table='| '+long+' | 数值 |';
  const text=reading.formatBody('## 组成\n（1）方向：甲到乙\n'+long+'\n'+table);
  assert.match(text,/- \*\*方向：\*\*甲到乙/);
  assert.ok(text.endsWith(table));
  assert.equal(reading.paragraphs(long).join(''),long);
  assert.ok(reading.paragraphs(long).every(x=>x.length<=100));
  assert.equal(reading.formatBody('$$\n'+long+'\n$$'),'$$\n'+long+'\n$$');
});

test('source-backed long headwords need no English gloss to qualify',()=>{
  const term='末端脱氧核苷酸转移酶介导的缺口末端标记';
  const b={key:'a',sourceIds:['s'],text:'- '+term+'：检测断端',terms:[{term}]};
  reading.organize([b],new Map([['s',term]]));
  assert.equal(b.text,'- **'+term+'：**检测断端');
});

test('index retains untranslated terms and checks English against selected pages',()=>{
  const blocks=['a','b'].map(key=>({key,sourceIds:['x'],core:'简介',text:'简介\n\n## 定义\n种核与微丝、蛋白复合体',
    terms:[{term:'微丝',meaning:key==='b'?'microfilament':'invented'}, {term:'种核',meaning:''},
      {term:'结构',meaning:''},{term:'蛋白复合体',meaning:''}]}));
  const results=reading.organize(blocks,new Map([['x','种核与微丝，蛋白复合物']]),new Map([['b',[{uses:['terms'],text:'微丝 microfilament'}]]]));
  assert.equal(results.terms,6);
  guard.filterDetails(blocks[0],['种核与微丝']);
  assert.deepEqual(blocks[0].terms,[{term:'微丝',meaning:'microfilament'},{term:'种核',meaning:''},{term:'蛋白复合体',meaning:''}]);
});

test('cross-card overlap has a primary topic and cannot delete similar statements',()=>{
  const blocks=[
    {key:'a',title:'微丝组装',text:'## 延长\n末端可以形成ATP帽，条件改变时会消失。'},
    {key:'b',title:'ATP帽与末端动态',text:'## ATP帽\nATP帽有形成条件。'},
  ];
  const saved=structuredClone(blocks);
  const overlaps=reading.overlaps(blocks);
  assert.deepEqual(overlaps,[{primary:'b',secondary:'a',topics:['atp帽']}]);
  const messages=require('../desktop/study-notes.cjs').readingMessages(blocks,overlaps);
  assert.deepEqual(JSON.parse(messages[1].content).overlaps,overlaps);
  assert.deepEqual(saved,blocks);
});

test('reading pass protects unique numbers, core and ambiguous spans',()=>{
  const b={key:'a',core:'要点',text:'要点\n\n## 结构\n长约10米。重复。重复。',confusion:'原辨析'};
  const edits=[['长约10米。','长约12米。'],['重复。','错误。'],['要点','改写'],['长约10米。','长度约10米。']].map(([before,after])=>({key:b.key,before,after}));
  const report=reading.finish([b],{edits,distinctions:[]});
  assert.equal(b.text,'要点\n\n## 结构\n长度约10米。重复。重复。');
  assert.equal(report.applied,1);assert.equal(b.confusion,'');
});

test('editor receives concrete shared prose and rejects unchanged or unsafe edits',()=>{
  const phrase='有单体加入的同时也有单体脱落';
  const blocks=['a','b'].map(key=>({key,title:key,text:'## 定义\n'+phrase+'。正极不一定发生净延长。WAVE 调控分支。'}));
  const shared=reading.sharedPassages(blocks);
  assert.deepEqual(shared[0].keys,['a','b']);
  assert.ok(shared[0].phrase.includes(phrase));
  const edits=[[phrase,phrase],['正极不一定发生净延长','负极不一定发生净延长'],['WAVE 调控分支','蛋白分子调控分支'],
    [phrase,'单体可以同时加入和脱落']].map(([before,after])=>({key:'b',before,after}));
  const report=reading.finish(blocks,{edits},[{term:'WAVE'}]);
  assert.equal(report.applied,1);
  assert.equal(report.unchanged,1);
  assert.equal(report.rejected,2);
  assert.ok(blocks[0].text.includes(phrase));
  assert.ok(blocks[1].text.includes('单体可以同时加入和脱落。正极不一定发生净延长。WAVE'));
});

test('repeat English gloss folds only with a matching bilingual index on both cards',()=>{
  const pair='微丝（microfilament，MF）';
  const term={term:'微丝',meaning:'microfilament, MF'};
  const blocks=[{text:pair,terms:[term]}, {core:pair,text:pair+'\n\n## '+pair+'\n- **'+pair+'：**长度约 $7$。\n'+pair+'为极性结构。\n|'+pair+'|',terms:[term]},
    {text:pair,terms:[]},{text:'微丝（MF）',terms:[term]},{text:pair,terms:[{term:'微丝',meaning:'microfilament'}]}];
  const old=structuredClone(blocks);
  assert.equal(reading.compactGlosses(blocks),1);
  old[1].text=old[1].text.replace(pair+'为','微丝为');
  assert.deepEqual(blocks,old);
  assert.equal(reading.compactGlosses(blocks),0);
});
