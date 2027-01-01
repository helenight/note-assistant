const {test}=require('node:test');
const assert=require('node:assert/strict');
const {buildLessonTerms}=require('../desktop/lesson-terms.cjs');

function byText(terms){
 return new Map(terms.map(term=>[term.text,term]));
}

test('reference labels are not aliases, and OCR fragments do not trigger cross-word edits',()=>{
 const refs=[{id:'p',text:'微丝组装：低聚物（种核）。肌动蛋白（actin）。丝足（filopodium）。红色（actin）。'}];
 const terms=buildLessonTerms(refs);
 assert.deepEqual(byText(terms).get('actin').aliases,['肌动蛋白']);
 const text='微丝组装，肌动蛋白 actin；contracting unit，action。';
 const snap={referenceEvidence:refs,referenceUsedIds:['p'],lessonTerms:terms,materialSegments:[{id:'s',text}]};
 const start=text.indexOf('actin');
 const row={segmentId:'s',edits:[{start,end:start+5,before:'actin',after:'acting',sourceIds:['p'],kind:'术语',confidence:'较确定'}]};
 require('../desktop/term-review.cjs').reviewTerminology(snap,new Map([['s',row]]));
 assert.equal(row.edits.length,1);
 assert.equal(row.edits[0].after,'actin');
 assert.equal(row.edits[0].confidence,'需确认');
});

test('extracts terms, pairs and Latin terms from the lesson example',()=>{
 const refs=[{
  id:'p1',
  materialId:'m1',
  location:'1',
  kind:'courseware',
  role:'body',
  text:'形成具有2-3个亚基的低聚物 (种核); 限速步骤、肌动蛋白（actin）、Actin filament。'
 }];
 const terms=buildLessonTerms(refs);
 const map=byText(terms);
 assert.ok(map.has('种核'));
 assert.ok(map.has('限速步骤'));
 assert.ok(map.has('肌动蛋白'));
 assert.ok(map.has('Actin filament'));
 assert.ok(map.has('低聚物'));
 assert.ok(!map.has('形成具有2-3个亚基的低聚物'));
 assert.ok(map.get('肌动蛋白').aliases.includes('actin'));
 assert.ok(map.get('actin').aliases.includes('肌动蛋白'));
 assert.deepEqual(map.get('肌动蛋白').sourceIds,['p1']);
 for(const term of terms){
  assert.ok(term.weight>=2&&term.weight<=5);
  assert.ok(term.text.length>=2&&term.text.length<=40);
  assert.ok(Array.isArray(term.sourceIds)&&term.sourceIds.length<=3);
  assert.ok(Array.isArray(term.aliases));
 }
});

test('uses headings, definitions, abbreviations and repeated keywords as evidence',()=>{
 const refs=[
  {id:'p1',text:'## 动作电位'},
  {id:'p2',text:'静息电位是指细胞未受刺激时存在的电位差。动作电位（action potential, AP）是细胞兴奋时产生的可逆电位变化。钠钾泵（Na+-K+-ATP酶）维持离子梯度。'},
  {id:'p3',text:'动作电位沿神经纤维传导；动作电位具有可重复性。'}
 ];
 const terms=buildLessonTerms(refs);
 const map=byText(terms);
 assert.ok(map.has('动作电位'));
 assert.ok(map.has('静息电位'));
 assert.ok(map.has('ATP'));
 assert.ok(map.get('动作电位').aliases.includes('action potential'));
 assert.ok(map.get('action potential').aliases.includes('动作电位'));
 assert.ok(map.get('动作电位').weight>=3);
 assert.ok(terms.every(term=>term.weight>=2&&term.weight<=5));
});

test('old tables only enhance terms that appear in the lesson',()=>{
 const refs=[{id:'p1',text:'肌质网储存钙离子。sarcoplasmic reticulum 参与钙储存。'}];
 const tables=[
  {terms:[
   {zh:'肌质网',term:'sarcoplasmic reticulum, SR'},
   {zh:'无关术语',term:'irrelevant'}
  ]},
  {zh:'横管',term:'transverse tubule'}
 ];
 const terms=buildLessonTerms(refs,tables);
 const map=byText(terms);
 assert.ok(map.has('肌质网'));
 assert.ok(map.has('sarcoplasmic reticulum'));
 assert.ok(map.get('肌质网').aliases.includes('sarcoplasmic reticulum'));
 assert.ok(!map.get('肌质网').aliases.includes('SR'));
 assert.ok(!map.has('SR'));
 assert.ok(!map.has('无关术语'));
 assert.ok(!map.has('irrelevant'));
 assert.ok(!map.has('横管'));
 assert.ok(!map.has('transverse tubule'));
 assert.ok(map.get('肌质网').weight>=4);
});

test('old tables do not bring in an absent alias of a present term',()=>{
 const refs=[{id:'p1',text:'肌质网储存钙离子。'}];
 const tables=[{terms:[{zh:'肌质网',term:'sarcoplasmic reticulum, SR'}]}];
 const terms=buildLessonTerms(refs,tables);
 const map=byText(terms);
 assert.ok(map.has('肌质网'));
 assert.equal(map.get('肌质网').aliases.length,0);
 assert.ok(!map.has('sarcoplasmic reticulum'));
 assert.ok(!map.has('SR'));
});

test('sourceIds are exact page ids capped at three in page order',()=>{
 const refs=[
  {id:'a',text:'动作电位是兴奋的基础。'},
  {id:'b',text:'静息电位和动作电位。'},
  {id:'c',text:'动作电位。'},
  {id:'d',text:'动作电位与静息电位。'}
 ];
 const terms=buildLessonTerms(refs);
 const map=byText(terms);
 assert.deepEqual(map.get('动作电位').sourceIds,['a','b','c']);
 assert.deepEqual(map.get('静息电位').sourceIds,['b','d']);
});

test('filters ordinary sentences, OCR noise and function words',()=>{
 const refs=[{
  id:'p1',
  text:'这是一个普通句子。请同学们打开课本。asdfgh qwerty @@@ ??? 口口口口。\n光合作用（photosynthesis）把光能转化为化学能。'
 }];
 const terms=buildLessonTerms(refs);
 const map=byText(terms);
 assert.ok(map.has('光合作用'));
 assert.ok(!map.has('这是一个普通句子'));
 assert.ok(!map.has('普通句子'));
 assert.ok(!map.has('请同学们打开课本'));
 assert.ok(!map.has('asdfgh'));
 assert.ok(!map.has('qwerty'));
 assert.ok(!map.has('口口口口'));
 assert.ok(!map.has('???'));
 assert.ok(!map.has('@@@'));
 for(const term of terms)assert.ok(/[\u3400-\u9fffA-Za-z]/.test(term.text));
});

test('output is deterministic, bounded and handles a large lesson',()=>{
 const chunk='动作电位（action potential）维持细胞兴奋，细胞呼吸（cellular respiration）产生ATP。\n';
 const refs=[{id:'big',text:chunk.repeat(20000)}];
 const first=buildLessonTerms(refs);
 const second=buildLessonTerms(refs);
 assert.deepEqual(first,second);
 assert.ok(first.length>0&&first.length<=2000);
 for(let i=1;i<first.length;i++)assert.ok(first[i-1].weight>=first[i].weight);
 const map=byText(first);
 assert.ok(map.has('动作电位'));
 assert.ok(map.has('ATP'));
 assert.ok(map.get('动作电位').weight>=3);
});

test('caps the result at 2000 terms',()=>{
 const lines=Array.from({length:2050},(_,i)=>`## 条目${i+1}`);
 const terms=buildLessonTerms([{id:'p1',text:lines.join('\n')}]);
 assert.equal(terms.length,2000);
});
