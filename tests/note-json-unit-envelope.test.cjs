const {test}=require('node:test'),assert=require('node:assert/strict');
const {parseReply,outputEnvelopeMessages}=require('../desktop/note-json.cjs');
test('a complete fact unit array survives truncation in an unused trailing echo',()=>{
 const units=[{key:'u1',facts:[{text:'来自原文的完整句子。',spanIds:['e1']}],visualSourceIds:[]}];
 const raw=JSON.stringify({units}).slice(0,-1)+',"visuals":[{"text":"unused';
 const parsed=parseReply(raw,'length');
 assert.deepEqual(parsed.units,units);
 assert.equal(parsed.outputIncomplete,false);
 assert.equal(parsed.responseTruncated,true);
 assert.deepEqual(parsed.recoveredCompleteFields,['units']);
});
test('format-only request instructions preserve the canonical payload and prior logical message',()=>{
 const original=[{role:'system',content:'只整理课堂。'},{role:'user',content:'规范\n{"units":[]}'}];
 const before=JSON.stringify(original),wire=outputEnvelopeMessages(original,'建立有出处的课堂事实（41）');
 assert.equal(JSON.stringify(original),before);assert.equal(wire[1],original[1]);
 assert(wire[0].content.includes('只返回所要求的units数组'));
 assert.equal(outputEnvelopeMessages(original,'建立可复用课堂范围（1/7）'),original);
});
test('an unfinished required unit array remains incomplete and is never silently completed',()=>{
 const parsed=parseReply('{"units":[{"key":"u1","facts":[]}, {"key":"u2","facts":[','length');
 assert.equal(parsed.outputIncomplete,true);
 assert.notEqual(parsed.recoveredCompleteFields?.includes('units'),true);
});
