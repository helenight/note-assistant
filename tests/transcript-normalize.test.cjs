const {test}=require('node:test'),assert=require('node:assert/strict');
const cleanup=require('../desktop/transcript-normalize.cjs');

test('segments are grouped into bounded batches that keep their own IDs',()=>{
 const segments=[{id:'a',text:'甲'.repeat(700)},{id:'b',text:'乙'.repeat(700)},{id:'c',text:'丙'.repeat(100)},{id:'d',text:'   '}];
 const plan=cleanup.batches(segments,{chars:1200,items:10});
 assert.equal(plan.length,2);
 assert.deepEqual(plan.map(batch=>batch.items.map(item=>item.id)),[['a'],['b','c']]);
 assert.equal(plan[0].items[0].text.length,700);
});
test('a batch never exceeds the item count even when the text is short',()=>{
 const plan=cleanup.batches(Array.from({length:105},(_,i)=>({id:'s'+i,text:'短句。'})),{chars:1200,items:40});
 assert.deepEqual(plan.map(batch=>batch.items.length),[40,40,25]);
});
test('answers are matched by ID and unknown or missing lines fall back to the source',()=>{
 const batch={items:[{id:'a',text:'原来的一句话。'},{id:'b',text:'另一句话。'}]};
 const result=cleanup.apply({items:[{id:'a',text:'改写后的句子。'},{id:'zzz',text:'多余'}]},batch,{style:'proofread'});
 assert.deepEqual(result.items.map(item=>item.id),['a','b']);
 assert.equal(result.items[0].text,'改写后的句子。');
 assert.equal(result.items[1].text,'另一句话。');
 assert.equal(result.kept,1);
 assert.equal(result.rejected,1);
});
test('runaway growth, invented numbers and invented Latin words are rejected',()=>{
 const batch={items:[
  {id:'grow',text:'短句。'},
  {id:'num',text:'转写里没有的数字。'},
  {id:'latin',text:'出现一个缩写。'},
 ]};
 const result=cleanup.apply({items:[
  {id:'grow',text:'短句。'.repeat(20)},
  {id:'num',text:'转写里没有 2004 年的数字。'},
  {id:'latin',text:'出现一个缩写 mTORC1。'},
 ]},batch,{style:'normalize'});
 assert.equal(result.changed,0);
 assert.equal(result.kept,3);
 assert.equal(result.items.find(item=>item.id==='num').text,'转写里没有的数字。');
});
test('the glossary keeps only terms that occur in this material',()=>{
 const tables=[{terms:[{zh:'泛素',term:'ubiquitin'},{zh:'蛋白酶体',term:'proteasome'},{zh:'动作电位',term:'action potential'}]}];
 const picked=cleanup.pickGlossary(tables,'泛素被送到 26S Proteasome 降解。');
 assert.ok(picked.includes('泛素'));
 assert.ok(picked.includes('proteasome'));
 assert.ok(!picked.includes('动作电位'));
});
test('the normalizing prompt forbids inventing content and marks unreadable words',()=>{
 const [system,user]=cleanup.messages({items:[{id:'a',text:'原文。'}]},{style:'normalize',glossary:['泛素']});
 assert.match(system.content,/不得添加原文没有的判断句/);
 assert.match(system.content,/〔\?〕/);
 assert.match(system.content,/术语表：泛素/);
 assert.equal(JSON.parse(user.content)[0].id,'a');
});
