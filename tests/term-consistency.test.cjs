const {test}=require('node:test');
const assert=require('node:assert/strict');
const {reviewTerminology}=require('../desktop/term-review.cjs');
function review(texts,reference,seed=[],terms=[]){
 const snap={referenceEvidence:[{id:'p',text:reference}],referenceUsedIds:['p'],
   lessonTerms:terms.map(text=>({text,weight:5,defined:true,aliases:[],sourceIds:['p']})),
   materialSegments:texts.map((text,id)=>({text,id}))};
 const rows=texts.map((text,segmentId)=>({segmentId,edits:segmentId?[]:seed.map(([before,after])=>{
   const start=Array.from(text.slice(0,text.indexOf(before))).length;
   return {start,end:start+Array.from(before).length,before,after,kind:'术语',reason:'核对',confidence:'较确定',sourceIds:['p']};
 })}));
 reviewTerminology(snap,new Map(rows.map(r=>[r.segmentId,r])));
 return rows.map(r=>r.edits);
}
test('restore the slide term in spoken assembly examples without changing arithmetic totals',()=>{
 const [row,ordinary]=review(['机动蛋白单体结合上去，作为一个总和 启动这个V4的快速组合','微丝长度的总和。'],
   '微丝组装：形成具有2-3个亚基的低聚物 (种核); 限速步骤',[],['种核']);
 assert.deepEqual(row.map(e=>[e.before,e.after,e.confidence]),[['总和','种核','需确认']]);
 assert.deepEqual(ordinary,[]);
});
test('seed suggestions never bundle numerical rewrites or change correct words in mixed sentences',()=>{
 const source='低聚物（种核），微丝组装';
 const original='3，3个亚基组成的这种总和';
 const [row]=review(['😀'+original],source,[[original,original.slice(2)]],['种核']);
 assert.deepEqual(row.map(e=>[e.before,e.after,e.confidence]),[['总和','种核','需确认']]);
 assert.match(row[0].reason,/原有整句建议/);
 const [combined]=review([original],source,[[original,original.slice(2).replace('总和','种核')]],['种核']);
 assert.deepEqual(combined.map(e=>[e.before,e.after]),[['总和','种核']]);
 assert.match(combined[0].reason,/原有整句建议/);
 for(const [text,before,after] of [['微丝提供一个种核','种核','总和'],['微丝长度的总和','总和','种核']]){
   assert.deepEqual(review([text],source,[[before,after]],['种核'])[0],[]);
 }
 const mixed='微丝提供一个总和，长度的总和';
 const [both]=review([mixed],source,[[mixed,mixed.replaceAll('总和','种核')]],['种核']);
 assert.deepEqual(both.map(e=>[e.start,e.before,e.after]),[[6,'总和','种核']]);
});
test('proof repair protects established phrases even against a cited model substitution',()=>{
 for(const [text,before,after] of [['这意味着变化','意味','胰尾'],['生理盐水','盐水','延髓'],['前提条件','前提','前体'],['十二指肠','指肠','直肠'],['上升值','升值','生殖']]){
  const [row]=review([text],after,[[before,after]],[after]);
  assert.deepEqual(row.map(e=>e.after),[],text);
 }
 assert.equal(review(['调节呼吸的盐水'],'延髓',[['盐水','延髓']],['延髓'])[0][0].after,'延髓');
});
test('proof repair keeps units and literal growth verbs intact, including wider model quotes',()=>{
 for(const [text,before,after] of [['摄氏度就不加','摄氏','摄食'],['直接长到你的皮上吗','长到','肠道'],['直接长到你的皮上','直接长到你的皮上','直接肠道你的皮上']]){
   assert.deepEqual(review([text],'摄食和肠道',[[before,after]],['摄食','肠道'])[0],[]);
 }
 assert.equal(review(['小肠属于长到'],'肠道',[['长到','肠道']],['肠道'])[0][0].after,'肠道');
});
test('compound suggestion uses the corrected term and repeats at matching contexts only',()=>{
 const [a,b,c]=review(['特定的积蓄','😀识别特定的积蓄和特定的积蓄','个人积蓄'],
 '识别特定基序或蛋白质上的修饰位点',[['特定的积蓄','特定的基序']]);
 assert.equal(a[0].confidence,'需确认');
 assert.deepEqual(b.map(e=>[e.start,e.before,e.after,e.confidence]),[[6,'积蓄','基序','需确认'],[12,'积蓄','基序','需确认']]);
 assert.deepEqual(c,[]);
});
test('avoid matching a copula joined to the next noun',()=>{
 const [row]=review(['另一类是蛋白类的信号转导蛋白'],'视蛋白参与信号转导',[],['视蛋白']);
 assert.deepEqual(row,[]);
});
test('do not drop validated pairs of abbreviations or miss later occurrences',()=>{
 const [a,b,c]=review(['CAMP、CGMP','细胞内的CAMP，CGMP','SCAMP和CAMP2'],'第二信使：cAMP、cGMP、Ca2+',[['CAMP、CGMP','cAMP、cGMP']],['cAMP','cGMP']);
 assert.deepEqual(b.map(e=>e.after),['cAMP','cGMP']);
 assert.deepEqual(c,[]);
});
test('keep conflicting textbook and slide terminology for review, not global substitution',()=>{
 const [a,b]=review(['蛋白磷酸水解酶','调节蛋白磷酸水解酶活性'],'课件：蛋白磷酸水解酶；教材：蛋白磷酸酶',
   [['蛋白磷酸水解酶','蛋白磷酸酶']],['蛋白磷酸水解酶','蛋白磷酸酶']);
 assert.equal(a[0].confidence,'需确认');
 assert.deepEqual(b,[]);
});
test('a short shared function phrase cannot justify changing another sentence',()=>{
 const [,other]=review(['肿瘤的这个抑制性','这个抑制作用'],'肿瘤异质性',[['抑制性','异质性']],['异质性']);
 assert.deepEqual(other,[]);
});
test('do not infer terminology from numbers, unsupported text or unsent pages',()=>{
 const [,other]=review(['特定的积蓄','识别特定的积蓄'],'不含相关术语',[['特定的积蓄','特定的基序']]);
 assert.deepEqual(other,[]);
 const snap={referenceEvidence:[{id:'p',text:'背景'},{id:'q',text:'特定基序'}],referenceUsedIds:['p'],
   materialSegments:[{id:'a',text:'特定的积蓄'},{id:'b',text:'特定的积蓄'}],lessonTerms:[]};
 const seed={start:0,end:5,before:'特定的积蓄',after:'特定的基序',sourceIds:['p'],kind:'术语',confidence:'较确定'};
 const rows=new Map([['a',{segmentId:'a',edits:[seed]}],['b',{segmentId:'b',edits:[]}]]);
 reviewTerminology(snap,rows);
 assert.deepEqual(seed.sourceIds,['p']);
 assert.deepEqual(rows.get('b').edits,[]);
});
