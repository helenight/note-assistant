const {test}=require('node:test'),assert=require('node:assert/strict');
const resolver=require('../desktop/doubt-resolver.cjs');
const evidence=[
 {id:'L1',role:'lecture',text:'CD4/CD8比值约为10.96，正常值约2:1。'},
 {id:'P1',role:'reference',kind:'pdf',text:'PD-1是免疫检查点分子，FoxP3是Treg转录因子。'}
];
function card(text,extra={}){return {key:'s1',title:'测试',text,sourceIds:['L1'],...extra};}
test('source-comparison asides never become claims or break table cells',()=>{
 const text='| 甲 | 阻抑聚合；课件正文称无影响，课堂称促进（待确认） | 乙 |\n尚未发现（教材转写有误，拼写待确认）。';
 assert.equal(resolver.stripInline(text),'| 甲 | 阻抑聚合 | 乙 |\n尚未发现。');
});
test('a number the teacher said is kept and the inline doubt is removed',()=>{
 const result=resolver.resolve({blocks:[card('CD4/CD8比值约为10.96（数值待确认）。')],evidence});
 assert.equal(result.blocks.length,1);
 assert.match(result.blocks[0].text,/10\.96/);
 assert.doesNotMatch(result.blocks[0].text,/待确认/);
 // The inline marker is removed; the number itself remains because the teacher said it.
});
test('a courseware-only number is kept as reference, not removed',()=>{
 const result=resolver.resolve({blocks:[card('检查点分子PD-1（名称待确认）。')],evidence});
 assert.equal(result.blocks.length,1);
 assert.match(result.blocks[0].text,/PD-1/);
 assert.doesNotMatch(result.blocks[0].text,/待确认/);
});
test('an unsupported number is removed instead of guessed',()=>{
 const result=resolver.resolve({blocks:[card('超抗原激活能力约为999999倍。')],evidence});
 assert.equal(result.blocks.length,0);
});
test('term guard doubts are resolved against courseware and never written into the body',()=>{
 const result=resolver.resolve({blocks:[card('FoxP3是Treg的转录因子。',{termChecks:{version:1,unverified:['FoxP3']}})],evidence});
 assert.equal(result.blocks.length,1);
 assert.match(result.blocks[0].text,/FoxP3/);
 assert.doesNotMatch(result.blocks[0].text,/待确认/);
});
test('a long doubt sentence is kept when its Latin terms are supported',()=>{
 const local=[{id:'L1',role:'lecture',text:'PTS1位于过氧化物酶体蛋白的C端。'}];
 const result=resolver.resolve({blocks:[card('PTS1是过氧化物酶体信号序列，多位于C端。',{core:'PTS1是过氧化物酶体信号序列，多位于C端。',doubts:[{quote:'PTS1是过氧化物酶体信号序列，多位于C端。',kind:'术语'}]})],evidence:local});
 assert.equal(result.blocks.length,1);
 assert.match(result.blocks[0].text,/过氧化物酶体信号序列/);
});

test('an unsupported Latin term stays in the body and is recorded for courseware checking',()=>{
 const result=resolver.resolve({blocks:[card('Sar1是GTP酶。\n\n## 过程\n\n1. Sar1水解GTP，包被解离。',{core:'Sar1是GTP酶。',doubts:[{quote:'Sar1',kind:'术语'}]})],evidence});
 assert.equal(result.blocks.length,1);
 assert.ok(result.blocks[0].text.startsWith('Sar1是GTP酶。'),'core survives');
 assert.match(result.blocks[0].text,/\n\n## 过程/);
 assert.match(result.blocks[0].text,/Sar1水解GTP/);
 assert.deepEqual(result.blocks[0].termWarnings,['Sar1']);
});

test('a punctuation-only line left by removing a number is cleaned',()=>{
 const result=resolver.resolve({blocks:[card('核心结论。\n\n## 过程\n\n1. 99999倍。\n\n。',{core:'核心结论。'})],evidence});
 assert.equal(result.blocks.length,1);
 assert.doesNotMatch(result.blocks[0].text,/^[。；，、]$/m);
 assert.match(result.blocks[0].text,/\n\n## 过程/);
});
test('a meta-only card is dropped',()=>{
 const result=resolver.resolve({blocks:[card('本节课堂证据仅涉及回答要求，具体步骤未展开。',{title:'先天性免疫应答'})],evidence});
 assert.equal(result.blocks.length,0);
});
