const {test}=require('node:test'),assert=require('node:assert/strict');
const {parseReply,jsonResponseOptions}=require('../desktop/note-json.cjs');
test('JSON response mode is returned as an isolated object',()=>{
 assert.deepEqual(jsonResponseOptions(),{response_format:{type:'json_object'}});
 const copy=jsonResponseOptions();copy.response_format.type='text';
 assert.equal(jsonResponseOptions().response_format.type,'json_object');
});
test('invalid generation is never reconstructed from partial facts',()=>{const parsed=parseReply('{"blocks":[{"title":"未完成');assert.deepEqual(parsed.blocks,[]);assert(parsed.outputIncomplete);assert.equal(parseReply('```json\n{"edits":[]}\n```').edits.length,0);});
test('truncated study-note stages keep only fully returned array items',()=>{
 const note={key:'n1',title:'外膜受体TOM20',objective:'说明受体',kind:'概念',sourceIds:['L1']};
 const outline=parseReply('{"throughLine":"分选","notes":['+JSON.stringify(note)+',{"key":"n2","title":"未返回');
 assert.deepEqual(outline.notes,[note]);assert.equal(outline.outputIncomplete,true);
 const coverage={sourceIds:['L2'],noteKey:'n2',status:'covered',reason:''};
 const critic=parseReply('{"issues":[],"edits":[],"coverage":['+JSON.stringify(coverage)+',{"sourceIds":["L3"],"noteKey":"n3"');
 assert.deepEqual(critic.coverage,[coverage]);assert.equal(critic.outputIncomplete,true);
});
test('truncated string and question arrays recover complete items without inventing rows',()=>{
 const synthesis=parseReply('{"synthesis":["第一条总结","第二条总结","半条');
 assert.deepEqual(synthesis.synthesis,['第一条总结','第二条总结']);assert.equal(synthesis.outputIncomplete,true);
 const question={type:'机制',question:'题目',answer:'答案',points:['得分点'],sourceIds:['L1']};
 const exam=parseReply('{"reviewPlan":[],"examQuestions":['+JSON.stringify(question)+',{"type":"比较","question":"未返');
 assert.deepEqual(exam.examQuestions,[question]);assert.equal(exam.outputIncomplete,true);
});
