const {test}=require('node:test'),assert=require('node:assert/strict');
const termTable=require('../desktop/term-table.cjs');
const snap={evidence:[
 {id:'L1',role:'lecture',kind:'text',text:'今天讲 a c P70 和这个泛素。'},
 {id:'R1',role:'courseware',kind:'slides',location:'第3页',text:'分子伴侣 HSP70、HSP60 参与蛋白折叠；SREBP 介导固醇调节。'},
 {id:'R2',role:'reference',kind:'pdf',location:'第12页',text:'HSP70 家族包括 HSC70。'}
]};
test('the glossary comes from courseware and reference pages, never from the transcript alone',()=>{
 const table=termTable.table(snap);
 const names=table.terms.map(item=>item.term);
 assert.ok(names.includes('HSP70'));
 assert.ok(names.includes('SREBP'));
 assert.ok(!names.includes('P70'),'transcript-only fragments are not glossary entries');
});
test('the same term on two pages is listed once with its first location',()=>{
 const table=termTable.table(snap);
 const hsp=table.terms.filter(item=>item.term.toLowerCase()==='hsp70');
 assert.equal(hsp.length,1);
 assert.equal(hsp[0].sourceId,'R1');
});
test('the writer prompt lists the glossary without widening the taught scope',()=>{
 const text=termTable.promptText(termTable.table(snap));
 assert.ok(text.includes('HSP70'));
 assert.ok(text.includes('不能据此补写'));
});
test('glossary terms are accepted by the guard even when the transcript only has a garbled form',()=>{
 const guard=require('../desktop/term-guard.cjs');
 const evidence=new Map([['L1','今天讲 a c P70。']]);
 const cards=[{key:'a',text:'HSP70 参与折叠。',sourceIds:['L1']}];
 guard.apply(cards,evidence,{glossary:termTable.supported(termTable.table(snap).terms)});
 assert.equal(cards[0].termChecks,undefined);
});
