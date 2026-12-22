const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createNoteCache}=require('../desktop/note-cache.cjs');
const {createCloud}=require('../desktop/cloud.cjs');

test('the same model, limits and messages reuse one local response',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'note-cache-'));
 const cache=createNoteCache(dir);
 const id=cache.key('m',100,[{role:'user',content:'hello'}]);
 assert.equal(id,cache.key('m',100,[{role:'user',content:'hello'}]));
 assert.notEqual(id,cache.key('m',101,[{role:'user',content:'hello'}]));
 assert.equal(cache.get(id),null);
 cache.put(id,{ok:true});
 assert.deepEqual(cache.get(id),{ok:true});
 fs.rmSync(dir,{recursive:true,force:true});
});

test('transcript cleanup reuses cached batches but preview always measures the real call',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cleanup-cache-'));let calls=0;
 const cloud=createCloud({
  request:async(method)=>method==='settings.get'?{}:null,
  readKey:async()=> 'test-key',
  cacheDirectory:dir,
  fetchImpl:async()=>{calls++;return {ok:true,headers:{get:()=> 'application/json'},text:async()=>JSON.stringify({choices:[{message:{content:JSON.stringify({items:[{id:'a',text:'整理后'}]})},finish_reason:'stop'}],usage:{prompt_tokens:5,completion_tokens:2}})}},
 });
 const items=[{id:'a',text:'原始文字'}];
 const first=await cloud.normalizeTranscript({items});
 const second=await cloud.normalizeTranscript({items});
 assert.equal(calls,1,'the identical cleanup batch is not paid twice');
 assert.equal(first.usage.calls,1);
 assert.equal(second.usage.calls,0);
 assert.equal(second.usage.reusedCalls,1);
 assert.deepEqual(second.items,[{id:'a',text:'整理后'}]);
 await cloud.normalizeTranscript({items,preview:true});
 assert.equal(calls,2,'preview measurements must not borrow a cached answer');
 fs.rmSync(dir,{recursive:true,force:true});
});
