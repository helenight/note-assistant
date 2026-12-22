const {test}=require('node:test'),assert=require('node:assert/strict');
const {extractiveSummary}=require('../desktop/note-summary.cjs');
test('a summary skips a colon-only introduction and quotes the actual complete mechanism',()=>{
 const text='## 转运机制\n\n本转运蛋白的工作循环如下：\n\nATP结合使蛋白发生构象变化，随后释放底物。';
 const summary=extractiveSummary([{key:'k',title:'转运',text,sourceIds:['L1']}])[0];
 assert.equal(summary.text,'ATP结合使蛋白发生构象变化，随后释放底物。');assert(text.includes(summary.text));
});
