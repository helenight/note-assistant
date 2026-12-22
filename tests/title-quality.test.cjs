const test=require('node:test');
const assert=require('node:assert/strict');
const {finalizeTitles,titleProblems}=require('../desktop/title-quality.cjs');

test('a generic title gains the concrete topic anchor',async()=>{
  const blocks=[{key:'a',title:'经典实验证据',text:'## 经典实验证据\nTreg 细胞在实验中表现出免疫抑制作用。'}];
  const report=await finalizeTitles(blocks,{topics:[{key:'a',title:'经典实验证据',titleAnchor:'Treg'}]});
  assert.equal(blocks[0].title,'Treg的经典实验证据');
  assert.equal(blocks[0].titleSource,'anchor');
  assert.equal(report.changed,1);
});

test('a title unsupported by the final body falls back to a grounded heading',async()=>{
  const blocks=[{key:'b',title:'细胞兴奋性的变化',text:'## 钙瞬变与肌钙蛋白激活过程\n胞内钙离子瞬间变化，肌钙蛋白结合钙后发生构象变化。'}];
  await finalizeTitles(blocks,{topics:[{key:'b',title:'细胞兴奋性的变化',titleAnchor:'细胞兴奋性'}]});
  assert.equal(blocks[0].title,'钙瞬变与肌钙蛋白激活过程');
  assert.equal(blocks[0].titleSource,'heading');
});

test('a duplicated title is kept by the best-supported card and repaired on the other',async()=>{
  const blocks=[
    {key:'c',title:'毛细血管有效流体静压',text:'## 物质交换的方式\n毛细血管壁两侧存在有效滤过压，促进物质交换。'},
    {key:'d',title:'毛细血管有效流体静压',text:'## 有效滤过压的组成\n毛细血管有效流体静压是滤过的动力。'},
  ];
  await finalizeTitles(blocks,{topics:[{key:'c',title:'毛细血管有效流体静压'},{key:'d',title:'毛细血管有效流体静压'}]});
  assert.equal(blocks[1].title,'毛细血管有效流体静压');
  assert.notEqual(blocks[0].title,blocks[1].title);
  assert.equal(blocks[0].titleSource,'heading');
});

test('short specific titles and display-ready terms are left alone',async()=>{
  const blocks=[
    {key:'e',title:'抗原',text:'## 抗原\n抗原是能够被免疫系统识别的物质。'},
    {key:'f',title:'CO₂ 的运输形式',text:'## 运输形式\nCO₂ 以碳酸氢盐和氨基甲酰血红蛋白形式运输。'},
  ];
  await finalizeTitles(blocks,{topics:[{key:'e',title:'抗原'},{key:'f',title:'CO₂ 的运输形式',titleAnchor:'CO₂'}]});
  assert.equal(blocks[0].title,'抗原');
  assert.equal(blocks[1].title,'CO₂ 的运输形式');
  assert.equal(blocks[0].titleSource,undefined);
});

test('a specific model repair is accepted only when it is grounded and unique',async()=>{
  const blocks=[{key:'r',title:'表型特征',text:'## 表型特征\n细胞表面分子发生变化。'}];
  await finalizeTitles(blocks,{
    topics:[{key:'r',title:'表型特征'}],
    call:async()=>({titles:[{key:'r',title:'细胞表面分子的表型特征'}]}),
    model:'test-model',
  });
  assert.equal(blocks[0].title,'细胞表面分子的表型特征');
  assert.equal(blocks[0].titleSource,'model-repair');
});

test('only an unresolvable title reaches the model, and invalid duplicate replies are rejected',async()=>{
  const blocks=[{key:'g',title:'表型特征',text:'## 表型特征\n细胞表面分子发生变化。'}];
  let calls=0;
  const report=await finalizeTitles(blocks,{
    topics:[{key:'g',title:'表型特征'}],
    call:async()=>{calls++;return{titles:[{key:'g',title:'表型特征'}]};},
    model:'test-model',
  });
  assert.equal(calls,1);
  assert.equal(blocks[0].title,'表型特征');
  assert.ok(report.issues.some(issue=>issue.code==='title-unresolved'));
});

test('title validation rejects punctuation and overlong raw labels',()=>{
  assert.ok(titleProblems('细胞膜：结构与功能', '细胞膜', {}).some(issue=>issue.code==='title-punctuation'));
  assert.ok(titleProblems('CO_{2} 的运输', 'CO₂ 的运输', {}).some(issue=>issue.code==='title-markup'));
  assert.ok(titleProblems('这是一个包含很多很多内容并且明显超过二十四个字符的限制的标题句子', '标题').some(issue=>issue.code==='title-length'));
  assert.ok(titleProblems('机制', '机制', {}).some(issue=>issue.code==='generic-title'));
});
