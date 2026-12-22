const {test}=require('node:test'),assert=require('node:assert/strict');
const {parseReply}=require('../desktop/note-json.cjs');
test('truncated outline and card arrays retain only fully returned objects',()=>{
 for(const field of ['topics','blocks']){
  const complete={key:'retained',text:'完整的原始响应，不补写未返回内容。'};
  const raw='{"'+field+'":['+JSON.stringify(complete)+',{"key":"unfinished","text":"仍未返回';
  const value=parseReply(raw,'length');assert.deepEqual(value[field],[complete]);assert.equal(value.outputIncomplete,true);
 }
});