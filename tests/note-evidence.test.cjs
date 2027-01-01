const {test}=require('node:test');
const assert=require('node:assert/strict');
const {bilingual}=require('../desktop/note-terms.cjs');
const {verify}=require('../desktop/note-evidence.cjs');

test('a compound claim can cite two verbatim segments of one recording without joining them',async()=>{
 const quote='形成蛋白结合微丝正端，正端延长推动质膜前移';
 const first='形成蛋白结合微丝正端。', second='正端延长能推动质膜前移。';
 for(const [materialId,excerpt,expected] of [['a',second,1],['a','并非原文的质膜前移',0],['other',second,0]]){
   const witnesses=[{id:'a1',text:first,role:'lecture',materialId:'a'},{id:'a2',text:second,role:'lecture',materialId}];
   const report=await verify([{text:quote,doubts:[{quote,reason:'需核对是否符合课堂原话'}]}],witnesses,async()=>({
     items:[{id:0,decision:'confirm',source:'a1',excerpt:first,also:{source:'a2',excerpt}}]}));
   assert.equal(report.confirmed,expected);
   if(expected){
     assert.equal(report.items[0].also.source,'a2');
     assert.equal(report.items[0].scope,'lecture');
   }
 }
});

test('an explicit lecture answer resolves a wording question but not a professional conflict',async()=>{
 const quote='新形成的亚基会在该末端解聚';
 for(const [reason,expected]of [['教材未明确，是否符合课堂原意',1],['课堂原话与教材矛盾',0],['课件未明确这一结论',0]]){
   const report=await verify([{text:quote,doubts:[{quote,reason}]}],[{id:'s',text:quote,role:'lecture'}],
     async()=>({items:[{id:0,decision:'confirm',source:'s',excerpt:quote}]}));
   assert.equal(report.confirmed,expected);
 }
});

test('English abstract matching preserves the exact subtype across Greek and Latin spellings',()=>{
 const {descriptor,relevant}=require('../desktop/note-search.cjs');
 const d=descriptor({entity:'thymosin beta4',property:'actin binding'});
 for(const t of ['thymosin β4','thymosin beta 4','Thymosin beta-4'])assert(relevant(t+' binds actin',d));
 for(const t of ['thymosin β42','thymosin beta 5','thymosin alpha4'])assert(!relevant(t+' binds actin',d));
});
test('reported controls require local evidence and hypothetical questions survive',async()=>{
 const text='观察处理后变化，以未加ATP为对照。';
 const question={q:'若不加ATP，结果怎样？',a:'依据图示推断。'};
 for(const [excerpt,expected] of [['只记录加入ATP后的变化。',0],['未加入 ATP 的一组作为对照。',1]]){
   let searches=0;
   const b={key:'n',text,questions:[question]};
   const report=await verify([b],[{id:'s',role:'lecture',text:excerpt}],
     async()=>({items:[{id:0,decision:'confirm',source:'s',excerpt,entity:'filament',property:'ATP'}]}),
     async()=>{searches++;return []});
   assert.equal(report.confirmed,expected);
   assert.equal(searches,0);
   assert.deepEqual(b.questions,[question]);
   assert.equal(b.text,text);
 }
 const hypothetical=await verify([{text:'若以未加ATP为对照，会有什么结果？'}],[],async()=>null);
 assert.equal(hypothetical.calls,0);
});
test('a verified value survives the downstream number guard only in its own card',async()=>{
 const blocks=['a','b'].map(key=>({key,text:'观测时间为1954年。另一个机制。',sourceIds:['l'],doubts:[]}));
 const evidence=[{id:'l',role:'lecture',text:'另一个机制。'}];
 require('../desktop/term-guard.cjs').apply(blocks,new Map([['l',evidence[0].text]]));
 require('../desktop/doubt-resolver.cjs').resolve({blocks,evidence,evidenceItems:[
  {key:'a',located:true,decision:'correct',quote:'观测时间为1955年',after:'观测时间为1954年'}
 ]});
 assert.match(blocks[0].text,/1954/);assert.doesNotMatch(blocks[1].text,/1954/);
});
test('two lines require a regular column run and cannot skip an intervening negation',async()=>{
 const start='结构中间可见裂缝并在裂缝内部有一',end='个核苷酸结合位点和一个二价阳离子结合位点';
 const quote=start+end;
 for(const [skip,n] of [['其他栏的微丝结构和存在于肌细胞中的细丝',1],['不含任何其他核苷酸结合位点或相关位点',0]]){
   const text=['甲'.repeat(21),'乙'.repeat(21),start,start,skip,end].join('\n');
   const r=await verify([{text:quote,doubts:[{quote}]}],[{id:'p',role:'textbook',text}],async()=>({items:[{id:0,decision:'confirm',source:'p',excerpt:quote}]}));
   assert.equal(r.confirmed,n);
 }
});
test('lookup failure preserves mechanism',async()=>{
 const b={text:'滑行学说由J. Hanson提出：粗细肌丝相对滑动。',doubts:[{quote:'J. Hanson'}]};
 const original=b.text;
 await verify([b],[],async()=>null);
 assert.equal(b.text,original);
});

test('reverse index works in either order; first mention preserves the core, formula and existing gloss',()=>{
 const a={core:'formin',text:'formin\n\n## 与formin的区别\n- **formin：**调节 $PIP₂$ 和4,5-二磷酸磷脂酰肌醇（PIP₂）。',terms:[{term:'formin'},{term:'PIP₂'}]};
 const b={text:'形成蛋白（formin）',terms:[{term:'形成蛋白',meaning:'formin'}]};
 const sources=[{text:'形成蛋白（formin）和4,5-二磷酸磷脂酰肌醇（PIP2）'}];
 bilingual([a,b],sources);
 assert.deepEqual(a.terms,[b.terms[0],{term:'4,5-二磷酸磷脂酰肌醇',meaning:'PIP₂'}]);
 assert.match(a.text,/^formin\n\n## 与形成蛋白（formin）的区别/);
 assert.ok(a.text.endsWith('$PIP₂$ 和4,5-二磷酸磷脂酰肌醇（PIP₂）。'));
 const before=JSON.stringify(a);
 bilingual([a,b],sources);assert.equal(JSON.stringify(a),before);
});
test('ambiguous acronyms and ungrounded model translations are not propagated',()=>{
 const a={text:'ABC，XYZ',terms:[{term:'ABC'},{term:'XYZ'}]};
 bilingual([a,{terms:[{term:'假名称',meaning:'XYZ'}],text:'假名称'}],[{text:'甲蛋白（ABC）；乙蛋白（ABC）；XYZ'}]);
 assert.deepEqual(a.terms.map(t=>t.term),['ABC','XYZ']);
});
const card=()=>({key:'k',core:'微管呈管状。',text:'微管呈管状。\n\n## 结构\n微管由13根原纤丝构成。其他知识。',questions:[{q:'多少？',a:'微管由13根原纤丝构成。'}],doubts:[{quote:'微管由13根原纤丝构成',kind:'事实',reason:'数字'}]});
test('spoken doubts must be mapped to an exact current span, not a different fact',async()=>{
 const b=card();b.doubts[0].quote='微管呢就是有十几根原纤丝';
 const report=await verify([b],[],async()=>({items:[{id:0,before:'微管由13根原纤丝构成。',decision:'unknown'}]}));
 assert.equal(report.items[0].located,true);assert.ok(b.text.includes('13'));
 const other=card();other.doubts[0].quote='微管呢就是有十几根原纤丝';
 await verify([other],[],async()=>({items:[{id:0,before:'其他知识。',decision:'unknown'}]}));
 assert.ok(other.text.includes('其他知识'));
});
test('a related protein and a different numeric claim do not count as confirmation',async()=>{
 for(const excerpt of ['Microtubule-like tubes contain 13 protofilaments.','Microtubules contain 12 protofilaments.']){
   const b=card();
   const report=await verify([b],[],async m=>({items:[m[1].content.includes(excerpt)?
    {id:0,decision:'confirm',source:'w0',excerpt}:{id:0,decision:'unknown',query:'microtubule protofilaments'}]}),
    async()=>[{url:'https://pubmed.ncbi.nlm.nih.gov/123/',text:excerpt}]);
   assert.equal(report.confirmed,0);
 }
});
test('local citation resolves before web; quotation must exist',async()=>{
 const block=card(),text='微管由13根原纤丝构成。';
 let calls=0;
 const report=await verify([block],[{id:'p',text,role:'textbook'}],async()=>({items:[{id:0,decision:'confirm',source:'p',excerpt:text,query:'microtubule protofilaments'}]}),async()=>{calls++;return []});
 assert.equal(calls,0);assert.equal(report.items[0].source,'p');assert.ok(block.text.includes('13'));
});
test('unverified duplicate: preserve the table and unrelated questions without claiming a match',async()=>{
 const b=card();b.text+='\n| 微管 | 微管由13根原纤丝构成 |';
 const text=b.text;b.questions.push({q:'形态？',a:'管状'});
 const report=await verify([b],[{id:'p',text:'微管的结构'}],async()=>({items:[{id:0,decision:'confirm',source:'p',excerpt:'不存在的引文',query:'https://example.org/file'}]}),async()=>{throw Error('unsafe')});
 assert.equal(report.items[0].located,false);
 assert.equal(b.text,text);
 assert.deepEqual(b.questions,[{q:'形态？',a:'管状'}]);
});
test('unlocated evidence is checked, never pasted into the nearest sentence',async()=>{
 const b=card(),text=b.text;b.doubts[0].quote='微管通常有13根原纤丝';
 const excerpt='Microtubules usually contain thirteen protofilaments.';
 const r=await verify([b],[],async(_,n,label)=>({items:[label.includes('公开')?
  {id:0,decision:'confirm',source:'w0',excerpt}:{id:0,decision:'unknown',entity:'microtubule',property:'protofilaments'}]}),
 async()=>[{url:'https://pubmed.ncbi.nlm.nih.gov/123/',text:excerpt}]);
 assert.equal(r.searches,1);assert.equal(r.confirmed,1);assert.equal(r.items[0].located,false);assert.equal(b.text,text);
});
test('textbook citations allow alternating columns and charge typography, not dropped negations',async()=>{
 const quote='核苷酸结合位点和二价阳离子（Mg²⁺）结合位点';
 for(const [role,mid,expected] of [['textbook','',1],['textbook','没有',0],['lecture','',0]]){
  const b={text:quote,doubts:[{quote}]};
  const r=await verify([b],[{id:'p',role,text:'核苷酸结合位点和\n本栏是其他知识\n'+mid+'二价阳离子\n本栏是其他知识\n（Mg²+）结合位点'}],async()=>({items:[{id:0,decision:'confirm',source:'p',excerpt:quote}]}));
  assert.equal(r.confirmed,expected);if(expected)assert.equal(r.items[0].sourceLines.length,3);
 }
});
test('web correction is limited to the unique value, keeping adjacent text and unrelated questions',async()=>{
 const b=card();b.text=b.text.replace('13','17');b.doubts[0].quote=b.doubts[0].quote.replace('13','17');
 const excerpt='Microtubules normally contain thirteen protofilaments.';
 const r=await verify([b],[],async(_,n,label)=>({items:[label.includes('公开')?
  {id:0,decision:'correct',after:'微管由13根原纤丝构成',source:'w0',excerpt}:{id:0,decision:'unknown',query:'microtubule protofilaments'}]}),
 async()=>[{url:'https://pubmed.ncbi.nlm.nih.gov/123/',text:excerpt}]);
 assert.equal(r.corrected,1);assert.equal(b.text,card().text);assert.equal(b.questions.length,1);
});
test('public evidence requires a real page, exact quote and anchored correction',async()=>{
 const b=card(),text='Microtubules typically contain 13 protofilaments.';
 let query;
 const report=await verify([b],[],async(words)=>({items:[words[1].content.includes('Microtubules typically')?
 {id:0,decision:'confirm',source:'w0',excerpt:text}:{id:0,decision:'unknown',query:'microtubule protofilaments'}]}),async q=>{query=q;return [{url:'https://pubmed.ncbi.nlm.nih.gov/123/',text}]});
 assert.equal(query,'microtubule protofilaments');assert.equal(report.items[0].url,'https://pubmed.ncbi.nlm.nih.gov/123/');
 assert.ok(b.text.includes('13'));
});
test('a numeric hyphen may precede the property, but a related protein is not the subject',async()=>{
 const {descriptor,relevant}=require('../desktop/note-search.cjs');
 const d=descriptor({entity:'cytoplasmic microtubule',property:'seventeen protofilament number'});
 assert.equal(d.query,'microtubule protofilament');
 assert.equal(relevant('Microtubules are usually 13-protofilament tubes.',d),true);
 assert.equal(relevant('Microtubule-like tubes have 13 protofilaments.',d),false);
 assert.equal(descriptor({entity:'teacher name',property:'file'}),null);
});
test('an exact excerpt can use a second sentence about the same entity but not another entity',async()=>{
 for(const [name,count] of [['Gelsolin',1],['Another protein',0]]){
  const b={text:'凝溶胶蛋白切断后结合末端',doubts:[{quote:'凝溶胶蛋白切断后结合末端'}]};
  const excerpt='Gelsolin remains bound after severing, blocking subunit exchange.';
  const text=name+' binds the barbed end of the filament. '+excerpt;
  const r=await verify([b],[],async(_,n,label)=>({items:[label.includes('公开')?
   {id:0,decision:'confirm',source:'w0',excerpt}:{id:0,decision:'unknown',entity:'gelsolin',property:'barbed end capping'}]}),
   async()=>[{url:'https://pubmed.ncbi.nlm.nih.gov/123/',text}]);
  assert.equal(r.confirmed,count);
 }
});
