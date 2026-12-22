const {test}=require('node:test'),assert=require('node:assert/strict');
const structure=require('../desktop/card-structure.cjs');
const good=`核心结论：肌丝滑行由 ATP 水解驱动，横桥周期循环使肌节缩短。

## 步骤
1. 钙离子与肌钙蛋白结合。
2. 原肌球蛋白位移，位点暴露。
3. 横桥结合并拖动肌动蛋白。

## 条件与调控
需要 ATP 和较高钙浓度。

## 易错点
动作电位是全或无，但收缩力可随刺激频率累加。`;
test('a card with a conclusion, numbered steps and a final pitfalls section passes',()=>{
 const result=structure.check(good,{kind:'机制'});
 assert.equal(result.ok,true);
 assert.deepEqual(result.issues,[]);
 assert.equal(result.structure.conclusionChars,30);
});
test('a mechanism card that has a step section must number it',()=>{
 const card=`核心结论：肌丝滑行靠横桥周期。

## 过程
横桥先结合肌动蛋白，然后拖动，最后解离。

## 易错点
需要 ATP。`;
 const result=structure.check(card,{kind:'机制'});
 assert.ok(result.issues.some(issue=>issue.code==='steps-not-numbered'&&issue.severity==='error'));
 assert.equal(result.ok,false);
});
test('missing pitfalls and uncertain headings are reported',()=>{
 const card=`核心结论：结论。

## 定义
内容。

## 待确认
原文不清。`;
 const result=structure.check(card,{kind:'概念'});
 const codes=result.issues.map(issue=>issue.code);
 assert.ok(codes.includes('uncertain-heading'));
 assert.ok(!codes.includes('missing-pitfalls'),'易错点不再是必需小节');
});
test('a long conclusion and a dense section are warnings, not failures',()=>{
 const card=`核心结论：${'很长'.repeat(90)}

## 定义
${'内容'.repeat(300)}

## 易错点
注意。`;
 const result=structure.check(card,{kind:'概念'});
 assert.equal(result.ok,true);
 assert.ok(result.issues.some(issue=>issue.code==='long-conclusion'&&issue.severity==='warning'));
 assert.ok(result.issues.some(issue=>issue.code==='dense-section'));
});
test('the saved document form is parsed by node type, and note details are ignored',()=>{
 const doc={type:'doc',content:[
  {type:'paragraph',content:[{type:'text',text:'核心结论：测试。'}]},
  {type:'heading',attrs:{level:2},content:[{type:'text',text:'步骤'}]},
  {type:'orderedList',content:[
   {type:'listItem',content:[{type:'paragraph',content:[{type:'text',text:'第一步'}]}]},
   {type:'listItem',content:[{type:'paragraph',content:[{type:'text',text:'第二步'}]}]}]},
  {type:'heading',attrs:{level:2},content:[{type:'text',text:'易错点'}]},
  {type:'paragraph',content:[{type:'text',text:'注意先后。'}]},
  {type:'noteDetails',attrs:{title:'展开'},content:[{type:'paragraph',content:[{type:'text',text:'待确认：这里不参与检查。'}]}]}
 ]};
 const result=structure.check(doc,{kind:'机制'});
 assert.equal(result.ok,true);
 assert.equal(result.structure.sections.length,2);
 assert.equal(result.structure.sections[0].ordered,2);
});
test('comparative mechanism cards need a comparison section rather than numbered steps',()=>{
 const card=`核心结论：两类途径的起点相同，转运时机不同。

## 两条途径
各自说明。

## 比较
| 项目 | 共翻译 | 后翻译 |
|---|---|---|
| 转运时机 | 翻译中 | 翻译后 |

## 易错点
起点相同。`;
 const result=structure.check(card,{kind:'机制',title:'两类转运途径的比较'});
 assert.equal(result.ok,true);
 assert.ok(!result.issues.some(issue=>issue.code==='missing-steps'||issue.code==='steps-not-numbered'));
});
test('checkMany summarizes which cards need repair',()=>{
 const rows=structure.checkMany([
  {key:'a',title:'甲',kind:'概念',text:'结论。\n\n## 定义\n内容。\n\n## 关键属性\n内容。\n\n## 易错点\n内容。'},
  {key:'b',title:'乙',kind:'机制',text:'只有一段话。'},
 ]);
 const summary=structure.summarize(rows);
 assert.equal(summary.cards,2);
 assert.equal(summary.passed,1);
 assert.equal(summary.failed,1);
 assert.equal(summary.details[0].key,'b');
});
test('a legacy pitfalls section is accepted like any other section',()=>{
 const card=`核心结论：测试。

## 易错点
先写易错点。

## 定义
后写定义。`;
 const result=structure.check(card,{kind:'概念'});
 assert.ok(!result.issues.some(issue=>issue.code==='pitfalls-not-last'));
});
test('a numbered item that is only a name is reported as truncated',()=>{
 const card=`核心结论：蛋白质经泛素-蛋白酶体途径降解。

## 步骤
1. 泛素激活酶 E1 消耗 ATP，把泛素连接到自身半胱氨酸残基上。
2. 泛素结合酶 E2 接手泛素，形成 E2-泛素中间体。
5. 易位子`;
 const result=structure.check(card,{kind:'机制'});
 const issue=result.issues.find(item=>item.code==='item-without-content');
 assert.ok(issue&&issue.severity==='warning');
 assert.match(issue.detail,/易位子/);
});
test('a card that stops at a separator is reported as truncated',()=>{
 const card=`核心结论：分子伴侣帮助新生肽链折叠。

## 作用
分子伴侣识别正在合成的多肽并与部分折叠区域结合；
`;
 const result=structure.check(card,{kind:'功能'});
 assert.ok(result.issues.some(issue=>issue.code==='truncated-ending'&&issue.severity==='warning'));
 assert.ok(!structure.check('核心结论：分子伴侣帮助新生肽链折叠。\n\n## 作用\n结合后帮助折叠，折叠完成后脱离。',{kind:'功能'}).issues.some(issue=>issue.code==='truncated-ending'));
});
test('a prose-only card is reported as missing its points',()=>{
 const card='核心结论：细胞质基质是胶体体系。\n\n## 组成\n细胞质基质含有离子、酶类和细胞骨架，三者共同维持其有序性。\n\n## 功能\n它完成代谢、运输和信号传递等核心功能。';
 const result=structure.check(card,{kind:'概念'});
 assert.ok(result.issues.some(issue=>issue.code==='card-without-lists'&&issue.severity==='warning'));
 const listed='核心结论：细胞质基质是胶体体系。\n\n## 组成\n- 离子\n- 酶类\n- 细胞骨架';
 assert.ok(!structure.check(listed,{kind:'概念'}).issues.some(issue=>issue.code==='card-without-lists'));
});
test('a wide mechanism card without any step section is only a warning',()=>{
 const card='核心结论：泛素化分三步酶促反应完成。\n\n## 酶的接力\n- E1 先活化泛素。\n- E2 接手并传递。\n- E3 把泛素接到靶蛋白。';
 const result=structure.check(card,{kind:'机制'});
 const issue=result.issues.find(item=>item.code==='missing-steps');
 assert.ok(issue&&issue.severity==='warning');
 assert.equal(result.ok,true);
});
test('comparison cards require a valid table',()=>{
 const issues=structure.check('核心。\n\n## 比较\n只有文字。',{kind:'比较',title:'A与B的比较'}).issues;
 assert.ok(issues.some(issue=>issue.code==='missing-comparison-table'));
});
test('flow must have 3 to 7 nodes',()=>{
 const issues=structure.check('核心。\n\n## 过程\nA → B',{kind:'机制',title:'信号转导',sections:[{heading:'过程',kind:'flow',items:['A','B']}]}).issues;
 assert.ok(issues.some(issue=>issue.code==='invalid-flow'));
});
test('a valid flow satisfies the ordered step requirement',()=>{
 const result=structure.check('核心结论：信号逐级传递。\n\n## 过程\nA → B → C',{kind:'机制',sections:[{heading:'过程',kind:'flow',items:['A','B','C']}]});
 assert.ok(!result.issues.some(issue=>issue.code==='steps-not-numbered'));
 assert.equal(result.ok,true);
});
test('malformed tables are reported',()=>{
 const issues=structure.check('核心。\n\n## 比较\n表格',{kind:'比较',sections:[{heading:'比较',kind:'table',columns:['维度'],rows:[['场所']]}]}).issues;
 const issue=issues.find(item=>item.code==='invalid-table');
 assert.ok(issue&&issue.severity==='error');
});
test('more than two visual blocks is a warning',()=>{
 const table={heading:'比较',kind:'table',columns:['维度','A','B'],rows:[['场所','质','核'],['功能','x','y']]};
 const flow={heading:'过程',kind:'flow',items:['A','B','C']};
 const issues=structure.check('核心。\n\n## 比较\n表格',{kind:'机制',sections:[table,flow,{...table,heading:'对比二'}]}).issues;
 const issue=issues.find(item=>item.code==='too-many-visuals');
 assert.ok(issue&&issue.severity==='warning');
});
test('dense sections trigger only above 220 visible characters',()=>{
 const card=length=>`核心。\n\n## 定义\n${'字'.repeat(length)}`;
 assert.ok(!structure.check(card(220),{kind:'概念'}).issues.some(issue=>issue.code==='dense-section'));
 assert.ok(structure.check(card(221),{kind:'概念'}).issues.some(issue=>issue.code==='dense-section'&&issue.severity==='warning'));
});
test('structured sections win over Markdown parsing',()=>{
 const issues=structure.check('核心。\n\n## 比较\n| a |\n| --- |\n| b |',{kind:'比较',title:'A与B',sections:[{heading:'比较',kind:'table',columns:['维度','A','B'],rows:[['场所','质','核']]}]}).issues;
 assert.ok(!issues.some(issue=>issue.code==='missing-comparison-table'));
});
