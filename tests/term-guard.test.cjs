const {test}=require('node:test'),assert=require('node:assert/strict');
const guard=require('../desktop/term-guard.cjs');
test('names and long numbers that never occur in the classroom evidence are marked',()=>{
 const evidence=new Map([['L1','课堂讲了 a c P70 和 shP60，直径大概两个纳米，分子量约 120000。']]);
 const cards=[{key:'a',text:'HSP70 帮助折叠，HSP60 参与重折叠；分子量约 20000。',sourceIds:['L1']}];
 const report=guard.apply(cards,evidence);
 assert.equal(report.flagged,1);
 assert.deepEqual(cards[0].termChecks.unverified.sort(),['20000','HSP60','HSP70']);
 assert.ok(cards[0].text.includes('待确认：课堂转写中未出现'));
});
test('terms present anywhere in the card evidence are accepted, including case differences',()=>{
 const evidence=new Map([['L1','COPII 的组装依赖 Sar1，SNARE 介导融合。']]);
 const cards=[{key:'a',text:'COPⅡ 与 Sar1 参与，SNARE 负责融合。',sourceIds:['L1']}];
 guard.apply(cards,evidence);
 assert.equal(cards[0].termChecks,undefined,'COPⅡ is a full-width roman numeral and must not invent a warning');
});
test('short values spoken in Chinese are not flagged, and short capitals such as ATP are ignored',()=>{
 const evidence=new Map([['L1','直径大概两个纳米，消耗 ATP。']]);
 const cards=[{key:'a',text:'通道约 2 nm，消耗 ATP。',sourceIds:['L1']}];
 guard.apply(cards,evidence);
 assert.equal(cards[0].termChecks,undefined);
});
test('inline evidence ids copied into the body are removed',()=>{
 const evidence=new Map([['L1','课堂内容。']]);
 const cards=[{key:'a',text:'结论见课堂[c66815bc1222545c9b9fe8e300abd89d7]。',sourceIds:['L1']}];
 guard.apply(cards,evidence);
 assert.equal(cards[0].text,'结论见课堂。');
});
test('bare evidence ids and LaTeX thousands separators are not treated as terms',()=>{
 const evidence=new Map([['L1','分子量约 20\\,000。']]);
 const cards=[{key:'a',text:'分子量约 $20\\,000$，见 b424b3c9fa4570874841112662ab3f 与 000。',sourceIds:['L1']}];
 guard.apply(cards,evidence);
 assert.equal(cards[0].termChecks,undefined);
 assert.equal(cards[0].text.includes('b424b3c9fa4570874841112662ab3f'),false,'bare ids are removed from the body');
});
test('glossary names are accepted regardless of stored case',()=>{
 const evidence=new Map([['L1','课堂内容。']]);
 const cards=[{key:'a',text:'Pex5 识别 PTS1。',sourceIds:['L1']}];
 const report=guard.apply(cards,evidence,{glossary:new Set(['Pex5','PTS1'])});
 assert.equal(report.flagged,0);
 assert.equal(cards[0].termChecks,undefined);
});
test('a card without classroom evidence is left untouched',()=>{
 const cards=[{key:'a',text:'HSP70 帮助折叠。',sourceIds:[]}];
 const report=guard.apply(cards,new Map());
 assert.equal(report.flagged,0);
 assert.equal(cards[0].text,'HSP70 帮助折叠。');
});
