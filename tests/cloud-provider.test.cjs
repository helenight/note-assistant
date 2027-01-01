const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {configuration,normalizeWorkspaceId,createCloud,usageCost,audioDuration,checkedUrl}=require('../desktop/cloud.cjs');
const directory=path.join(__dirname,'..','.test-artifacts','cloud-contract');fs.mkdirSync(directory,{recursive:true});
function m4a(seconds=90){const movie=Buffer.alloc(28);movie.writeUInt32BE(28,0);movie.write('mvhd',4);movie.writeUInt32BE(1000,20);movie.writeUInt32BE(seconds*1000,24);const moov=Buffer.alloc(8);moov.writeUInt32BE(36,0);moov.write('moov',4);return Buffer.concat([moov,movie]);}
const audio=path.join(directory,'fixture.m4a');fs.writeFileSync(audio,m4a());
test('DeepSeek defaults migrate saved Qwen and costly audit choices without changing receipt prices',()=>{
 const flash='deepseek-v4.1-flash-1214',oldFlash='deepseek-v4.1-flash-1017';
 for(const kind of ['text','notes','audit','vision','figure']){
   assert.equal(configuration()[kind+'Model'],flash);
   assert.equal(configuration({[kind+'Model']:'qwen3.8-max-0902',reviewVersion:4})[kind+'Model'],flash);
   assert.equal(configuration({[kind+'Model']:oldFlash,reviewVersion:6})[kind+'Model'],flash);
   assert.equal(configuration({[kind+'Model']:oldFlash,reviewVersion:7})[kind+'Model'],oldFlash);
 }
 assert.equal(configuration({auditModel:'deepseek-v4-pro-0813',reviewVersion:4}).auditModel,flash);
 assert.equal(configuration({auditModel:'deepseek-v4-pro-0813',reviewVersion:5}).auditModel,'deepseek-v4-pro-0813');
 assert.equal(usageCost(flash,{prompt_tokens:1000000,completion_tokens:1000000}),10);
});
test('proofreading anchors resolve repeated text and Unicode offsets; overlapping edits are rejected',()=>{
  const {resolveEdits}=require('../desktop/proofread.cjs');
  const part={text:'😀错字然后错字',offset:50};
  const edit={before:'错字',after:'正字',occurrence:2,reason:'模拟建议',kind:'文字',confidence:'较确定',sourceIds:[]};
  assert.deepEqual(resolveEdits(part,[edit]).map(e=>[e.start,e.end]),[[55,57]]);
  assert.throws(()=>resolveEdits(part,[{...edit,occurrence:3}]),/找不到/);
  assert.throws(()=>resolveEdits(part,[edit,edit]),/重叠/);
});
const response=value=>new Response(JSON.stringify(value),{status:200,headers:{'Content-Type':'application/json'}});
function harness(action,fetchImpl,filename=audio,extra={}){
  const records=[],jobs=new Map();let id=0;
  const snapshot={action,target:'lesson',path:filename,materialId:'material',name:'fixture',evidence:action==='audio'||action==='image'||action==='test'?[]:[{id:'source-1',version:1,text:'确认资料',location:'课堂转写',chapter:'第一章',lesson:'第一课',role:'lecture',kind:'text'}],blocks:[],materialSegments:[],...extra};
  async function request(method,p={}){
    records.push({method,params:p});
    if(method==='settings.get')return extra.providerConfig||{onlineVerification:false};
    if(method==='cloud.snapshot'){if(action==='notes')snapshot.automaticNotes=p.automaticNotes;return snapshot;}
    if(method==='cloud.budget')return {used:0,limit:50,remaining:50,uncertain:0};
    if(method==='cloud.list')return [...jobs.values()].reverse().map(j=>({...j,materialId:j.snapshot.materialId}));
    if(method==='cloud.internal'){const j=jobs.get(p.id);return {...j,snapshot:JSON.stringify(j.snapshot),usage:JSON.stringify(j.usage)};}
    if(method==='cloud.partial')return jobs.get(p.id).partial;
    if(method==='cloud.quote'){const item={id:'job-'+(++id),...p,status:'quoted'};jobs.set(item.id,item);return item;}
    const item=jobs.get(p.id);
    if(method==='cloud.claim'){assert.equal(item.status,'quoted');item.status='running';return item;}
    if(method==='cloud.check'){if(item.deleted)throw new Error('资料已移入回收站');return true;}
    if(method==='cloud.progress'){Object.assign(item,p);return true;}
    if(method==='cloud.checkpoint'){item.partial=p.data;return true;}
    if(method==='cloud.finish'){Object.assign(item,p,{status:p.status||'completed'});return item;}
    if(method==='cloud.resume'){item.status='running';return {...item,snapshot:JSON.stringify(item.snapshot)};}
    throw new Error('Unexpected worker request');
  }
  const nativeImage={createFromPath:()=>({isEmpty:()=>false,getSize:()=>({width:640,height:480}),toJPEG:()=>Buffer.from('image-fixture')})};
  const cloud=createCloud({request,readKey:async()=>'fake-key-never-sent-to-a-real-service',nativeImage,fetchImpl,sleep:async()=>{},...(extra.glossaryTerms?{glossaryTerms:extra.glossaryTerms}:{}),...(extra.cacheDirectory?{cacheDirectory:extra.cacheDirectory}:{})});
  return {cloud,records,jobs};
}
async function waitJob(h,id){for(let i=0;i<100;i++){const item=h.jobs.get(id);if(item.status!=='running')return item;await new Promise(resolve=>setTimeout(resolve,5));}throw new Error('Contract task did not finish');}

test('provider billing errors retain their code, report the real cause and never trigger network retry',async()=>{
  for(const [status,body] of [[400,{error:{code:'Arrearage',message:'PRIVATE sk-SECRET_ACCOUNT'}}],[403,{code:'Arrearage',message:'PRIVATE'}],[400,{code:'isv.OUT_OF_SERVICE'}]]){
    let calls=0;const h=harness('test',async()=>{calls++;return new Response(JSON.stringify(body),{status});});
    const q=await h.cloud.prepare({action:'test'});await h.cloud.start(q.id);const job=await waitJob(h,q.id);
    assert.equal(calls,1);assert.equal(job.status,'failed');assert.equal(job.cost,0);assert.match(job.error,/欠费或余额不足/);assert(!job.error.includes('资料格式'));assert(!JSON.stringify(job).includes('PRIVATE'));assert(!JSON.stringify(job).includes('SECRET_ACCOUNT'));assert.equal(job.usage.providerCode,body.error?.code||body.code);assert.equal(job.usage.transientFailure,false);
  }
});

test('unknown provider errors keep safe generic text and temporary failures retain retry semantics',async()=>{
  for(const [status,body,transient]of[[400,'<html>PRIVATE sk-SECRET_ACCOUNT</html>',false],[503,JSON.stringify({error:{code:'ServiceUnavailable',message:'PRIVATE'}}),true]]){
    const h=harness('test',async()=>new Response(body,{status}));const q=await h.cloud.prepare({action:'test'});await h.cloud.start(q.id);const job=await waitJob(h,q.id);assert.equal(job.usage.transientFailure,transient);assert(!job.error.includes('PRIVATE'));assert(!job.error.includes('SECRET_ACCOUNT'));
  }
});
test('deleting a document during a batch prevents later paid calls and retains the returned usage',async()=>{
  let calls=0,h;
  h=harness('organize',async(_url,options)=>{
    calls++;const body=JSON.parse(options.body),parts=JSON.parse(body.messages[1].content.split('\n待整理片段：\n')[1]);
    h.jobs.values().next().value.deleted=true;
    return response({usage:{prompt_tokens:100,completion_tokens:50},choices:[{finish_reason:'stop',message:{content:JSON.stringify({parts:parts.map(p=>({partId:p.partId,text:p.text}))})}}]});
  },audio,{evidence:[],materialSegments:[{id:'span',page:'全文',version:1,reviewed:0,text:'课堂资料。'.repeat(2000)}]});
  const quote=await h.cloud.prepare({action:'organize'});assert(quote.batchCount>1);await h.cloud.start(quote.id);const job=await waitJob(h,quote.id);
  assert.equal(calls,1);assert.equal(job.status,'failed');assert(job.error.includes('回收站'));assert(job.cost>0);assert.equal(job.usage.batchesCompleted,1);
});
test('proofreading batches retain segment IDs and exact anchors, report completed batches and bill each request',async()=>{
  let calls=0;
  const h=harness('proofread',async(_url,options)=>{
    calls++;const body=JSON.parse(options.body),parts=JSON.parse(body.messages[1].content.split('\n待校对片段：\n')[1]);
    return response({usage:{prompt_tokens:100,completion_tokens:50},choices:[{finish_reason:'stop',message:{content:JSON.stringify({parts:parts.map(part=>({partId:part.partId,edits:part.text.includes('错字')?[{before:'错字',after:'正字',occurrence:1,kind:'文字',confidence:'较确定',reason:'模拟校对',sourceIds:[]}]:[]}))})}}]});
  },audio,{evidence:[],materialSegments:[{id:'span',page:'00:00–02:00',version:1,reviewed:0,text:'😀错字'+('课堂资料。'.repeat(2000))}]});
  const quote=await h.cloud.prepare({action:'proofread'});assert(quote.batchCount>1);await h.cloud.start(quote.id);const job=await waitJob(h,quote.id);
  assert.equal(job.status,'completed');assert.equal(job.result.segments[0].segmentId,'span');assert.equal(job.result.segments[0].edits[0].start,1);assert.equal(job.cost,calls*.0006);
  const durable=h.records.filter(x=>x.method==='cloud.checkpoint').at(-1).params.data;assert.equal(durable.usage.prompt_tokens,100*calls);assert.equal(durable.knownCost,job.cost);assert.equal(typeof durable.costUpperBound,'number');
  const progress=h.records.filter(x=>x.method==='cloud.progress').map(x=>x.params);assert(progress.some(p=>p.stage==='generate'&&p.completedBatches===0));assert(progress.some(p=>p.completedBatches===calls&&p.stage==='save'));assert.equal(job.usage.batchesCompleted,calls);
});

test('proofread interruption keeps just the verified prefix, reports HTTP cause and resumes only missing batches',async()=>{
 const sent=[];
 const h=harness('proofread',async(_url,options)=>{
   const parts=JSON.parse(JSON.parse(options.body).messages[1].content.split('\n').at(-1));
   sent.push(parts[0].segmentId);
   if(sent.length===2||sent.length===3)return Response.json({error:{code:'Throttling',message:'PRIVATE'}},{status:429});
   return response({usage:{prompt_tokens:100,completion_tokens:50},choices:[{finish_reason:'stop',message:{content:JSON.stringify({parts:parts.map(p=>({partId:p.partId,edits:[{before:'错',after:'正',occurrence:1,kind:'文字',confidence:'较确定',reason:'校对',sourceIds:[]}]}))})}}]});
 },audio,{handsFree:true,materialSegments:['a','b','c'].map(id=>({id,page:id,version:1,text:'错'+'文'.repeat(3000)}))});
 const go=async()=>{const q=await h.cloud.prepare({action:'proofread',automatic:true});await h.cloud.start(q.id);return waitJob(h,q.id);};
 const first=await go();
 assert.deepEqual(sent,['a','b']);assert.equal(first.status,'paused');
 assert.match(first.error,/429/);assert.doesNotMatch(first.error,/PRIVATE/);
 assert.equal(first.usage.batchesCompleted,1);assert.equal(first.usage.failedBatch,2);
 assert.equal(first.partial.completedBatches,1);
 const again=await go();
 assert.equal(again.status,'paused');
 const next=await go();
 assert.equal(next.status,'completed');assert.deepEqual(sent,['a','b','b','b','c']);
 assert.equal(next.usage.reusedBatches,1);assert.equal(next.cost,.0012);
 assert.deepEqual(next.result.segments.map(s=>[s.segmentId,s.edits.length]),[['a',1],['b',1],['c',1]]);
});
function proofFixture(texts,respond){
 const sent=[];
 const h=harness('proofread',async(_url,options)=>{
  const parts=JSON.parse(JSON.parse(options.body).messages[1].content.split('\n').at(-1));
  sent.push(parts.map(p=>p.segmentId));
  const rows=parts.map(p=>({partId:p.partId,edits:[]}));
  const result=respond?.(rows,sent.length)??rows;
  if(result instanceof Response)return result;
  return response({usage:{prompt_tokens:100,completion_tokens:50},choices:[{finish_reason:'stop',message:{content:JSON.stringify({parts:result})}}]});
 },audio,{handsFree:true,automatic:true,materialSegments:texts.map((text,i)=>({text,id:'s'+i,page:''+i,version:1}))});
 return {sent,h,go:async()=>{const q=await h.cloud.prepare({action:'proofread',automatic:true});await h.cloud.start(q.id);return waitJob(h,q.id);}};
}
test('proof repair caps even the first batch of short lines',async()=>{
 const f=proofFixture(Array(132).fill('课堂'));
 await f.go();assert.ok(f.sent.every(b=>b.length<=36));assert.equal(f.sent.flat().length,132);
});
test('proof repair requests only missing parts after a partial result',async()=>{
 const f=proofFixture(['甲','乙','丙'],(rows,n)=>n===1?[rows[0],rows[2]]:rows);
 const first=await f.go();assert.equal(first.result.incompleteCount,1);
 const next=await f.go();assert.deepEqual(f.sent,[['s0','s1','s2'],['s1']]);
 assert.equal(next.result.segments.length,3);assert.equal(next.result.incompleteCount,0);
});
test('proof repair continues after inspection without resending the blocked batch',async()=>{
 const f=proofFixture(Array(3).fill('文'.repeat(3100)),(_,n)=>n===2?Response.json({error:{code:'data_inspection_failed',message:'PRIVATE'}},{status:400}):undefined);
 const j=await f.go();assert.deepEqual(f.sent,[['s0'],['s1'],['s2']]);
 assert.equal(j.result.incompleteCount,1);assert.equal(j.result.segments[1].edits[0].kind,'待确认');
 assert.doesNotMatch(JSON.stringify(j.result),/PRIVATE/);
 await assert.rejects(f.go(),/人工核对/);
 assert.equal(f.sent.length,3);
});
test('proof repair does not turn a stale explicit repair into a full resubmission',async()=>{
 const f=proofFixture(['甲','乙'],rows=>rows.slice(0,1));
 const job=await f.go();
 job.snapshot.materialSegments[0].version++;
 await assert.rejects(f.h.cloud.prepare({action:'proofread',repairJobId:job.id}),/未发送/);
 assert.equal(f.sent.length,1);
});
test('proof repair resumes after another failure without reordering or rebilling good parts',async()=>{
 const f=proofFixture(Array(36).fill('课堂'),(rows,n)=>{
  if(n===1)return rows.filter((_,i)=>i%2===0);
  if(n===3)return Response.json({error:{code:'Throttling'}},{status:429});
 });
 const partial=await f.go();assert.equal(partial.result.missingCount,18);
 const again=await f.go();assert.equal(again.status,'paused');
 const end=await f.go();assert.equal(end.result.incompleteCount,0);
 assert.deepEqual(f.sent.map(b=>b.length),[36,12,6,6]);
 assert.deepEqual(f.sent[2],f.sent[3]);
 assert.equal(end.cost,.0006);
 assert.deepEqual(end.result.segments.map(s=>s.segmentId),f.sent[0]);
});
test('dense proofread recovery splits only unprocessed parts and preserves checkpoints across another stream break',async()=>{
 const materialSegments=['prefix',...Array.from({length:100},(_,i)=>'s'+i)].map(id=>({id,page:id,version:1,text:'文'.repeat(id==='prefix'?3500:40)}));
 const sent=[];let round=0;
 const h=harness('proofread',async(_url,options)=>{
   const parts=JSON.parse(JSON.parse(options.body).messages[1].content.split('\n').at(-1));
   sent.push(parts.map(p=>p.segmentId));
   assert.ok(parts.length<=36);
   if((round===1&&sent.length===2)||(round===2&&sent.length===4))return new Response('data: '+JSON.stringify({choices:[{delta:{content:'{"parts":['}}]})+'\n\n',{headers:{'Content-Type':'text/event-stream'}});
   return response({usage:{prompt_tokens:100,completion_tokens:50},choices:[{finish_reason:'stop',message:{content:JSON.stringify({parts:parts.map(p=>({partId:p.partId,edits:[]}))})}}]});
 },audio,{handsFree:true,materialSegments});
 const go=async()=>{round++;const q=await h.cloud.prepare({action:'proofread',automatic:true});await h.cloud.start(q.id);return waitJob(h,q.id);};
 const first=await go();assert.equal(first.status,'paused');assert.match(first.error,/响应未完整/);
 const retry=await go();assert.equal(retry.status,'paused');assert.equal(retry.usage.batchesCompleted,2);
 const end=await go();assert.equal(end.status,'completed');assert.equal(end.usage.reusedBatches,2);
 assert.deepEqual([sent[0],sent[2],...sent.slice(4)].flat(),materialSegments.map(p=>p.id));
 assert.equal(end.result.segments.length,materialSegments.length);
});

test('inspection rejection is not transient and does not echo service content or assume zero cost',async()=>{
 const h=harness('proofread',async()=>new Response('data: '+JSON.stringify({error:{code:'data_inspection_failed',message:'PRIVATE'}})+'\n\n',{headers:{'Content-Type':'text/event-stream'}}),audio,{handsFree:true,materialSegments:[{id:'s',page:'1',text:'课堂'}]});
 const q=await h.cloud.prepare({action:'proofread',automatic:true});await h.cloud.start(q.id);const j=await waitJob(h,q.id);
 assert.equal(j.usage.transientFailure,false);assert.equal(j.usage.providerCode,'data_inspection_failed');
 assert.match(j.error,/内容检查/);assert.doesNotMatch(j.error,/PRIVATE/);assert.equal(j.cost,null);assert(!j.result);
});
test('automatic proofreading never manufactures a successful batch on transport failure',async()=>{
 const h=harness('proofread',async()=>{throw Error('PRIVATE');},audio,{handsFree:true,materialSegments:[{id:'s',page:'1',text:'课堂'}]});
 const q=await h.cloud.prepare({action:'proofread',automatic:true});await h.cloud.start(q.id);const j=await waitJob(h,q.id);
 assert.equal(j.status,'unknown');assert.equal(j.cost,null);assert.equal(j.usage.batchesCompleted,0);
 assert.match(j.error,/网络/);assert.doesNotMatch(j.error,/PRIVATE/);assert(!j.result);
});
test('automatic proofreading uses streaming-compatible text requests and reserves web search for targeted note verification',async()=>{
 const h=harness('proofread',async(url,options)=>{assert.match(url,/compatible-mode\/v1\/chat\/completions$/);const parts=JSON.parse(JSON.parse(options.body).messages[1].content.split('\n待校对片段：\n')[1]);return response({usage:{prompt_tokens:100,completion_tokens:50},choices:[{finish_reason:'stop',message:{content:JSON.stringify({parts:parts.map(p=>({partId:p.partId,edits:[]}))})}}]});},audio,{providerConfig:{onlineVerification:true},handsFree:true,materialSegments:[{id:'span',page:'全文',text:'课堂文字'}]});
 const base=h.cloud;const q=await base.prepare({action:'proofread',automatic:true,config:{onlineVerification:true}});await base.start(q.id);const item=await waitJob(h,q.id);assert.equal(item.status,'completed');assert.equal(item.snapshot.onlineVerification,false);
});
test('source-backed DeepSeek online proofreading uses native search and stores returned sources',async()=>{
  let requestBody;
  const h=harness('proofread',async(url,options)=>{
    assert.match(url,/\/api\/v1\/services\/aigc\/multimodal-generation\/generation$/);
    requestBody=JSON.parse(options.body);
    const content=requestBody.input.messages[1].content[0].text;
    const parts=JSON.parse(content.split('\n待校对片段：\n')[1]);
    return response({output:{choices:[{finish_reason:'stop',message:{content:[{text:JSON.stringify({parts:parts.map(part=>({partId:part.partId,edits:[]}))})}]}}],search_info:{search_results:[{index:1,title:'大学资料',url:'https://example.edu/term'}]}},usage:{input_tokens:500,output_tokens:100,plugins:{search:{count:1}}}});
  },audio,{providerConfig:{onlineVerification:true,textModel:'deepseek-v4.1-flash-1214',reviewVersion:7},materialSegments:[{id:'span',page:'全文',text:'课堂文字'}]});
  const quote=await h.cloud.prepare({action:'proofread'});assert.equal(quote.model,'deepseek-v4.1-flash-1214');
  await h.cloud.start(quote.id);const item=await waitJob(h,quote.id);
  assert.equal(item.status,'completed',item.error);
  assert.equal(requestBody.model,'deepseek-v4.1-flash-1214');
  assert.equal(requestBody.parameters.enable_search,true);
  assert.equal(requestBody.parameters.search_options.enable_source,true);
  assert(requestBody.input.messages[0].content[0].text.includes('允许联网核验'));
  assert.equal(item.result.onlineVerification,true);
  assert.equal(item.result.verificationSources[0].url,'https://example.edu/term');
  assert.ok(item.cost>.003);
});
test('proofreading rejects omitted parts and presents unlocatable anchors as human exceptions',async()=>{
  for(const bad of ['missing','anchor']){
    const h=harness('proofread',async(_url,options)=>{const parts=JSON.parse(JSON.parse(options.body).messages[1].content.split('\n待校对片段：\n')[1]);return response({usage:{prompt_tokens:100,completion_tokens:50},choices:[{finish_reason:'stop',message:{content:JSON.stringify({parts:bad==='missing'?[]:parts.map(part=>({partId:part.partId,edits:[{before:'不存在',after:'正字',occurrence:1}]}))})}}]});},audio,{materialSegments:[{id:'span',page:'全文',text:'待校对文字'}]});
    const q=await h.cloud.prepare({action:'proofread'});await h.cloud.start(q.id);const job=await waitJob(h,q.id);assert.equal(job.cost,.0006);
    assert.equal(job.status,'completed');const edit=job.result.segments[0].edits[0];assert.equal(edit.kind,'待确认');assert.equal(edit.before,edit.after);assert(edit.reason.includes('保留'));
  }
});
test('all single-request text, vision and assessment actions report generate, validate and save stages',async()=>{
  for(const action of ['test','summary','map','quiz','grade','assignments','image']){
    const h=harness(action,async()=>response({usage:{prompt_tokens:100,completion_tokens:50},choices:[{finish_reason:'stop',message:{content:'{}'}}]}));const q=await h.cloud.prepare({action});await h.cloud.start(q.id);await waitJob(h,q.id);
    assert.deepEqual(h.records.filter(r=>r.method==='cloud.progress').map(r=>r.params.stage),['generate','validate','save']);
  }
});

test('Beijing configuration fixes endpoints and ignores legacy local usage limits',()=>{
  assert.equal(configuration({workspaceId:'llm-example',endpoint:'https://evil.invalid'}).endpoint,'https://llm-example.cn-beijing.maas.aliyuncs.com/compatible-mode/v1');
  assert.equal(configuration({workspaceId:'https://llm-example.cn-beijing.maas.aliyuncs.com'}).endpoint,'https://llm-example.cn-beijing.maas.aliyuncs.com/compatible-mode/v1');
  assert.equal(configuration({workspaceId:'llm-example.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/'}).workspaceId,'llm-example');
  assert.equal(configuration({workspaceId:'https://dashscope.aliyuncs.com/compatible-mode/v1'}).workspaceId,'');
  assert.equal(normalizeWorkspaceId(''),'');
  assert.throws(()=>configuration({workspaceId:'https://llm-example.ap-southeast-1.maas.aliyuncs.com'}),/华北2（北京）/);
  assert.throws(()=>configuration({workspaceId:'https://llm-example.cn-beijing.maas.aliyuncs.com.evil.invalid'}),/华北2（北京）/);
  assert.throws(()=>configuration({workspaceId:'https://llm-example.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions'}),/API Host/);
  assert.equal(configuration({monthlyBudget:0}).monthlyBudget,undefined);assert.equal(configuration({monthlyBudget:51}).monthlyBudget,undefined);assert.throws(()=>configuration({textModel:'unknown-price'}));
  assert.throws(()=>checkedUrl('https://dashscope.aliyuncs.com.evil.invalid/path'));
  assert.throws(()=>checkedUrl('http://dashscope.aliyuncs.com/path'));
  assert.throws(()=>checkedUrl('https://key@dashscope.aliyuncs.com/path'));
  assert.equal(usageCost('qwen-plus-2025-12-01',{prompt_tokens:1000,completion_tokens:1000}),.0028);
  assert.equal(configuration({textModel:'qwen3.8-max-0902'}).textModel,'deepseek-v4.1-flash-1214');
  assert.equal(usageCost('qwen3.8-max-0902',{prompt_tokens:1000000,completion_tokens:1000000}),48);
  assert.equal(usageCost('qwen-plus-2025-12-01',{}),null);
});
test('audio duration is extracted from M4A movie metadata',async()=>assert.equal(await audioDuration(audio),90));
test('MP3 duration supports ID3 tags, constant and variable bitrates; invalid MP3 is rejected',async()=>{
  for(const vbr of [false,true]){const file=path.join(directory,vbr?'vbr.MP3':'cbr.mp3');fs.writeFileSync(file,require('./audio-fixture.cjs')({vbr}));assert(Math.abs(await audioDuration(file)-100*1152/44100)<.03);}
  const file=path.join(directory,'invalid.mp3');fs.writeFileSync(file,'not audio');await assert.rejects(()=>audioDuration(file),/MP3/);
});
test('vision provider uses image content and reserves vision input tokens',async()=>{
  let body;const h=harness('image',async(_url,options)=>{body=JSON.parse(options.body);return response({usage:{prompt_tokens:2000,completion_tokens:400},choices:[{finish_reason:'stop',message:{content:'{"segments":[{"page":"照片","text":"识别文字\\n待确认：模糊符号"}]}'}}]});});
  const quote=await h.cloud.prepare({action:'image'});assert.equal(quote.model,'deepseek-v4.1-flash-1214');await h.cloud.start(quote.id);const item=await waitJob(h,quote.id);assert.equal(item.status,'completed');assert.match(body.messages[1].content[0].image_url.url,/^data:image\/jpeg;base64,/);assert.equal(item.cost,.0072);
});
test('M4A upload, asynchronous submission, polling and timestamp result parsing use the workspace API host',async()=>{
  const calls=[];let submitCount=0;
  const workspaceHost='llm-audio.cn-beijing.maas.aliyuncs.com';
  const h=harness('audio',async(url,options={})=>{
    calls.push(url);
    if(url.includes('/uploads?')){assert.equal(new URL(url).hostname,workspaceHost);return response({data:{upload_dir:'temporary-fixture',oss_access_key_id:'temporary',signature:'signed',policy:'policy','x_oss_object_acl':'private',x_oss_forbid_overwrite:'true',upload_host:'https://temporary.oss-cn-beijing.aliyuncs.com'}});}
    if(url.includes('temporary.oss-')){assert(options.body instanceof FormData);assert.equal(options.headers,undefined);return new Response('',{status:200});}
    if(url.endsWith('/transcription')){submitCount++;assert.equal(new URL(url).hostname,workspaceHost);assert.equal(options.headers['X-DashScope-OssResourceResolve'],'enable');const body=JSON.parse(options.body);assert.match(body.input.file_urls[0],/^oss:\/\//);return response({output:{task_id:'task-fixture',task_status:'PENDING'}});}
    if(url.endsWith('/tasks/task-fixture')){assert.equal(new URL(url).hostname,workspaceHost);return response({output:{task_status:'SUCCEEDED',results:[{subtask_status:'SUCCEEDED',transcription_url:'http://result.oss-cn-beijing.aliyuncs.com/file.json'}]},usage:{input_tokens:1000000,output_tokens:1000000}});}
    if(url.includes('result.oss-'))return response({transcripts:[{channel_id:0,text:'讲解',sentences:[{begin_time:0,end_time:1200,text:'第一点'},{begin_time:62000,end_time:64000,text:'第二点'}]}]});
    throw new Error('Unexpected URL');
  },audio,{providerConfig:{workspaceId:'llm-audio',speechModel:'qwen-audio-3.1-asr-flash-filetrans',reviewVersion:7}});
  const quote=await h.cloud.prepare({action:'audio'});assert.equal(quote.seconds,90);await h.cloud.start(quote.id);const item=await waitJob(h,quote.id);
  assert.equal(item.status,'completed');assert.equal(submitCount,1);assert.equal(item.result.segments.length,2);assert.equal(item.result.segments[1].page,'01:02–01:04');assert.equal(item.cost,3.5);assert(calls.some(x=>x.startsWith('https://result.')));assert.equal(calls.filter(x=>x.includes(workspaceHost)).length,3);
});
const terminologyPages=[
 {id:'page15',materialId:'slides',kind:'slides',role:'reference',location:'第15页',text:'成核反应：形成具有2-3个亚基的低聚物 (种核)；微丝的组装。肌动蛋白（actin）'},
 {id:'page16',materialId:'slides',kind:'slides',role:'reference',location:'第16页',text:'体外组装：低聚物（种核）与微丝。肌动蛋白（actin）'}
];
test('transcription waits for selected references, without starting a paid task',async()=>{
 const h=harness('audio',async()=>assert.fail(),audio,{referencePending:[{name:'本课课件'}]});
 await assert.rejects(h.cloud.prepare({action:'audio'}),/本课课件.*转写/);
 assert.equal(h.jobs.size,0);
});
test('proofreading retrieves phonetic evidence and checks repeated terms across batches without changing ordinary words',async()=>{
 const prompts=[];
 const h=harness('proofread',async(_url,options)=>{
   const content=JSON.parse(options.body).messages[1].content;
   prompts.push(content);
   const parts=JSON.parse(content.split('\n').at(-1));
   const edits=[{before:'Acting',after:'actin',occurrence:1,kind:'术语',confidence:'较确定',sourceIds:['page15'],reason:'讲义'}];
   return response({usage:{prompt_tokens:10,completion_tokens:10},choices:[{message:{content:JSON.stringify({parts:parts.map(p=>({partId:p.partId,edits:p.segmentId==='a'?edits:[]}))})}}]});
 },audio,{referenceEvidence:[...Array.from({length:12},(_,i)=>({id:'d'+i,text:'背景'.repeat(150)})),...terminologyPages],
   materialSegments:[{id:'a',page:'1',text:'肌动蛋白 Acting。'+'背景'.repeat(1600)},
    {id:'b',page:'2',text:'😀微丝组装时加入一个总和，Acting 与 Acting 结合。'+'背景'.repeat(800)},
    {id:'c',page:'3',text:'分数的总和。contracting unit。'}]});
 const quote=await h.cloud.prepare({action:'proofread'});await h.cloud.start(quote.id);
 const job=await waitJob(h,quote.id);
 assert.equal(job.status,'completed',job.error);assert.equal(prompts.length,2);
 assert.match(prompts[1],/种核/);assert.match(prompts[1],/page1[56]/);
 const [,b,c]=job.result.segments;
 assert.deepEqual(b.edits.map(e=>[e.before,e.after]),[['总和','种核'],['Acting','actin'],['Acting','actin']]);
 for(const e of b.edits){
   assert.equal(e.confidence,'需确认');assert.ok(e.sourceIds.length);
   assert.equal(Array.from(job.snapshot.materialSegments[1].text).slice(e.start,e.end).join(''),e.before);
 }
 assert.deepEqual(c.edits,[]);
});
test('Qwen-Audio-3.1 transcription sends free hotwords and reads the results array',async()=>{
  let submitted=null;
  const h=harness('audio',async(url,options={})=>{
    if(url.includes('/uploads?'))return response({data:{upload_dir:'temporary-fixture',oss_access_key_id:'temporary',signature:'signed',policy:'policy',x_oss_object_acl:'private',x_oss_forbid_overwrite:'true',upload_host:'https://temporary.oss-cn-beijing.aliyuncs.com'}});
    if(url.includes('temporary.oss-'))return new Response('',{status:200});
    if(url.endsWith('/transcription')){submitted=JSON.parse(options.body);return response({output:{task_id:'new-task'}});}
    if(url.endsWith('/tasks/new-task'))return response({output:{task_status:'SUCCEEDED',results:[{subtask_status:'SUCCEEDED',transcription_url:'https://result.oss-cn-beijing.aliyuncs.com/new.json'}]},usage:{duration:90}});
    if(url.includes('result.oss-'))return response({transcripts:[{channel_id:0,text:'横管',sentences:[{begin_time:0,end_time:1500,text:'横管与肌质网'}]}]});
    throw new Error('Unexpected URL '+url);
  },audio,{termReferences:terminologyPages,glossaryTerms:async()=>[{terms:[{zh:'横管',term:'transverse tubule'},{zh:'肌质网',term:'sarcoplasmic reticulum, SR'}]}]});
  const quote=await h.cloud.prepare({action:'audio'});
  assert.equal(quote.model,'qwen-audio-3.1-asr-flash-filetrans');
  assert.equal(quote.seconds,90);
  await h.cloud.start(quote.id);const item=await waitJob(h,quote.id);
  assert.deepEqual(Object.keys(submitted.input),['file_urls']);
  assert.equal(submitted.input.file_urls.length,1);
  assert.match(submitted.input.file_urls[0],/^oss:\/\//);
  assert.deepEqual(submitted.parameters.language_hints,['zh','en']);
  assert.ok(submitted.parameters.vocabulary['种核']>=2);
  assert.ok(submitted.parameters.vocabulary.actin>=2);
  assert.equal(submitted.parameters.vocabulary['横管'],undefined);
  assert.deepEqual(submitted.parameters.vocabulary,Object.fromEntries(item.snapshot.lessonTerms.map(t=>[t.text,t.weight])));
  assert.ok(item.snapshot.lessonTerms.find(t=>t.text==='种核').sourceIds.includes('page15'));
  assert.equal(item.snapshot.termReferences,undefined);
  assert.equal(item.status,'completed');
  assert.equal(item.result.segments[0].text,'横管与肌质网');
  // The task reports only audio duration, so the token cost stays unreported.
  assert.equal(item.cost,null);
});
test('speech pricing helpers keep legacy seconds and new tokens apart',()=>{
  const cloud=require('../desktop/cloud.cjs');
  assert.equal(configuration().speechModel,cloud.SPEECH_ASR);
  assert.deepEqual(cloud.MODEL_OPTIONS.speech,[cloud.SPEECH_ASR]);
  assert.equal(configuration({speechModel:cloud.SPEECH_LEGACY}).speechModel,cloud.SPEECH_ASR);
  assert.equal(configuration({speechModel:cloud.SPEECH_LEGACY,reviewVersion:6}).speechModel,cloud.SPEECH_ASR);
  assert.equal(configuration({speechModel:cloud.SPEECH_LEGACY,reviewVersion:7}).speechModel,cloud.SPEECH_ASR);
  assert.throws(()=>configuration({speechModel:'unknown-asr',reviewVersion:7}),/已核对价格/);
  assert.equal(cloud.usageCost(cloud.SPEECH_LEGACY,{seconds:90}),.0198);
  assert.equal(cloud.usageCost(cloud.SPEECH_LEGACY,{duration:90}),null);
  assert.equal(cloud.usageCost(cloud.SPEECH_ASR,{input_tokens:1000000,output_tokens:1000000}),3.5);
  assert.equal(cloud.usageCost(cloud.SPEECH_ASR,{seconds:90}),null);
  assert.equal(cloud.speechBody(cloud.SPEECH_LEGACY,'upload/a.m4a').input.file_url,'oss://upload/a.m4a');
  assert.deepEqual(cloud.speechBody(cloud.SPEECH_ASR,'upload/a.m4a',{'横管':4}).parameters.vocabulary,{'横管':4});
  assert.equal(cloud.speechBody(cloud.SPEECH_ASR,'upload/a.m4a',null).parameters.vocabulary,undefined);
  assert.equal(cloud.transcriptionUrl({results:[{transcription_url:'https://x/y.json'}]}),'https://x/y.json');
  assert.equal(cloud.transcriptionUrl({result:{transcription_url:'https://legacy/y.json'}}),'https://legacy/y.json');
  assert.equal(cloud.speechTaskFailed({results:[{subtask_status:'FAILED'}]}),true);
  assert(cloud.speechReserve(cloud.SPEECH_ASR,3600)>0);
});
test('MP3 upload retains extension and MIME type while reporting real task stages',async()=>{  const file=path.join(directory,'upload.mp3');fs.writeFileSync(file,require('./audio-fixture.cjs')({vbr:true}));let polls=0;
  const h=harness('audio',async(url,options={})=>{
    if(url.includes('/uploads?'))return response({data:{upload_dir:'fixture',oss_access_key_id:'temporary',signature:'signed',policy:'policy',x_oss_object_acl:'private',x_oss_forbid_overwrite:'true',upload_host:'https://temporary.oss-cn-beijing.aliyuncs.com'}});
    if(url.includes('temporary.oss-')){assert.match(options.body.get('file').name,/\.mp3$/);assert.equal(options.body.get('file').type,'audio/mpeg');return new Response('',{status:200});}
    if(url.endsWith('/transcription')){assert.match(JSON.parse(options.body).input.file_urls[0],/\.mp3$/);return response({output:{task_id:'mp3-task'}});}
    if(url.endsWith('/tasks/mp3-task'))return response({output:++polls<3?{task_status:polls===1?'PENDING':'RUNNING'}:{task_status:'SUCCEEDED',results:[{subtask_status:'SUCCEEDED',transcription_url:'https://result.oss-cn-beijing.aliyuncs.com/transcript.json'}]},usage:{input_tokens:10,output_tokens:5}});
    if(url.includes('result.oss-'))return response({transcripts:[{channel_id:0,text:'MP3转写内容'}]});
    throw new Error('Unexpected URL');
  },file);
  const quote=await h.cloud.prepare({action:'audio'});assert.equal(quote.seconds,3);await h.cloud.start(quote.id);const item=await waitJob(h,quote.id);assert.equal(item.status,'completed');
  const records=h.records.filter(x=>x.method==='cloud.progress').map(x=>x.params);
  assert.deepEqual(records.map(x=>x.stage),['upload','submit','transcribe','transcribe','transcribe','save']);
  assert.deepEqual(records.filter(x=>x.remoteStatus).map(x=>x.remoteStatus),['PENDING','RUNNING','SUCCEEDED']);
});

test('network ambiguity is retained and never silently retried',async()=>{
  let calls=0;const h=harness('test',async()=>{calls++;throw new Error('timeout');});const quote=await h.cloud.prepare({action:'test'});await h.cloud.start(quote.id);const item=await waitJob(h,quote.id);assert.equal(item.status,'unknown');assert.equal(item.cost,null);assert.equal(calls,1);
});
test('resuming a submitted audio job only queries and downloads, without upload or POST',async()=>{
  const calls=[];
  const h=harness('audio',async(url,options={})=>{
    calls.push({url,method:options.method||'GET'});
    if(url.endsWith('/tasks/existing-task'))return response({output:{task_status:'SUCCEEDED',result:{transcription_url:'https://result.oss-cn-beijing.aliyuncs.com/file.json'}},usage:{seconds:90}});
    if(url.includes('result.oss-'))return response({transcripts:[{channel_id:0,sentences:[{begin_time:0,end_time:1000,text:'既有任务结果'}]}]});
    throw new Error('Resume attempted a new submission');
  });
  h.jobs.set('job-existing',{id:'job-existing',status:'paused',model:'qwen3-asr-flash-filetrans',task_id:'existing-task',snapshot:{action:'audio',target:'lesson',providerHost:'https://dashscope.aliyuncs.com',evidence:[],blocks:[]}});
  await h.cloud.resume('job-existing');const result=await waitJob(h,'job-existing');assert.equal(result.status,'completed');assert.equal(calls.length,2);assert(calls.every(x=>x.method==='GET'));
});
test('a retired legacy speech job without a task id cannot start a new upload, while historical receipts still price it',async()=>{
  let calls=0;
  const h=harness('audio',async()=>{calls++;throw Error('must not dispatch a retired speech model');},audio);
  h.jobs.set('job-old',{id:'job-old',status:'paused',model:'qwen3-asr-flash-filetrans',task_id:null,snapshot:{action:'audio',target:'lesson',providerHost:'https://dashscope.aliyuncs.com',path:audio,evidence:[],blocks:[]}});
  await h.cloud.resume('job-old');const item=await waitJob(h,'job-old');
  assert.equal(calls,0);assert.equal(item.status,'failed');assert.equal(item.cost,0);assert.match(item.error,/旧语音模型已停用/);
  assert.equal(usageCost('qwen3-asr-flash-filetrans',{seconds:90}),.0198);
});
test('provider auth errors explain new-console key, workspace and whitelist causes without echoing provider text',async()=>{
  for(const [status,pattern] of [[401,/按量付费密钥/],[403,/IP 白名单/]]){
    const h=harness('test',async()=>new Response(JSON.stringify({error:{code:'InvalidApiKey',message:'PRIVATE sk-SECRET_ACCOUNT'}}),{status}));
    const q=await h.cloud.prepare({action:'test'});await h.cloud.start(q.id);const job=await waitJob(h,q.id);
    assert.equal(job.status,'failed');assert.equal(job.cost,0);assert.match(job.error,pattern);assert(!job.error.includes('PRIVATE'));assert(!job.error.includes('SECRET_ACCOUNT'));
  }
});
test('invalid or truncated response still records successful model usage',async()=>{
  const h=harness('test',async()=>response({usage:{prompt_tokens:100,completion_tokens:64},choices:[{finish_reason:'length',message:{content:'{'}}]}));const quote=await h.cloud.prepare({action:'test'});await h.cloud.start(quote.id);const item=await waitJob(h,quote.id);assert.equal(item.status,'failed');assert(item.cost>0);
});

const organizeFixture={evidence:[],materialSegments:[{id:'page-1',version:1,reviewed:0,page:'幻灯片 1',text:'神经调节。'.repeat(1600)},{id:'page-2',version:1,reviewed:0,page:'00:00–01:00',text:'激素的作用。'},{id:'blank',version:1,reviewed:0,page:'空白页',text:'备注：'}]};
test('pre-review organization batches long text, preserves IDs and charges each request separately',async()=>{
  const received=[];
  const h=harness('organize',async(_url,options)=>{
    const body=JSON.parse(options.body),parts=JSON.parse(body.messages[1].content.split('\n待整理片段：\n')[1]);
    assert(body.messages[0].content.includes('禁止外部知识'));received.push(...parts);
    // Deliberately return reverse order; reconstruction must use source order.
    return response({usage:{prompt_tokens:1000,completion_tokens:500},choices:[{finish_reason:'stop',message:{content:JSON.stringify({parts:[...parts].reverse().map(part=>({partId:part.partId,text:'• '+part.text}))})}}]});
  },audio,organizeFixture);
  const quote=await h.cloud.prepare({action:'organize'});assert(quote.batchCount>1);assert.equal(quote.sourceCount,2);assert(quote.reserved>.016384*quote.batchCount);await h.cloud.start(quote.id);const item=await waitJob(h,quote.id);
  assert.equal(item.status,'completed');assert(Math.abs(item.cost-.006*quote.batchCount)<1e-10);assert.equal(item.usage.batchesCompleted,quote.batchCount);
  assert.equal(received.filter(part=>part.segmentId==='page-1').map(part=>part.text).join(''),organizeFixture.materialSegments[0].text);
  assert.deepEqual(item.result.segments.map(span=>[span.segmentId,span.page]),[['page-1','幻灯片 1'],['page-2','00:00–01:00']]);
  assert.equal(item.result.segments[0].text,received.filter(part=>part.segmentId==='page-1').map(part=>'• '+part.text).join('\n\n'));
});
test('organization rejects missing or duplicated parts without writing a partial draft',async()=>{
  for(const duplicate of [false,true]){
    const h=harness('organize',async(_url,options)=>{const parts=JSON.parse(JSON.parse(options.body).messages[1].content.split('\n待整理片段：\n')[1]);return response({usage:{prompt_tokens:100,completion_tokens:50},choices:[{finish_reason:'stop',message:{content:JSON.stringify({parts:duplicate?[{partId:parts[0].partId,text:'• 一'},{partId:parts[0].partId,text:'• 二'}]:[]})}}]});},audio,{materialSegments:[{id:'a',page:'1',text:'第一点'},{id:'b',page:'2',text:'第二点'}]});
    const quote=await h.cloud.prepare({action:'organize'});await h.cloud.start(quote.id);const item=await waitJob(h,quote.id);assert.equal(item.status,'failed');assert(!item.result);assert(item.cost>0);
  }
});
test('a later organization network failure retains unknown cost and never retries paid batches',async()=>{
  let calls=0;const h=harness('organize',async(_url,options)=>{
    if(++calls===2)throw new Error('network failure');
    const parts=JSON.parse(JSON.parse(options.body).messages[1].content.split('\n待整理片段：\n')[1]);return response({usage:{prompt_tokens:100,completion_tokens:50},choices:[{finish_reason:'stop',message:{content:JSON.stringify({parts:parts.map(part=>({partId:part.partId,text:'• '+part.text}))})}}]});
  },audio,organizeFixture);
  const quote=await h.cloud.prepare({action:'organize'});await h.cloud.start(quote.id);const item=await waitJob(h,quote.id);assert.equal(item.status,'unknown');assert.equal(item.cost,null);assert(!item.result);assert.equal(calls,2);assert.equal(item.usage.batchesCompleted,1);
});
test('transcript cleanup keeps chunks when the model rewrites too much',async()=>{
 const long='这句话有同音字错误需要校对。'.repeat(120);
 let calls=0;
 const h=harness('test',async(url,options={})=>{
  assert.match(url,/chat\/completions$/);
  const body=JSON.parse(options.body),chunk=body.messages[1].content;
  calls++;
  const text=calls===1?chunk.replace('同音字','同音字'):'删掉';
  return response({usage:{prompt_tokens:100,completion_tokens:50},choices:[{finish_reason:'stop',message:{content:JSON.stringify({text})}}]});
 });
 const result=await h.cloud.shadowCleanup({text:long,glossary:['同音字']});
 assert.equal(result.chunks,2);
 assert.equal(result.usage.kept,1);
 assert(result.text.endsWith('删掉')===false);
 assert(result.text.includes('这句话有同音字错误需要校对'));
 assert.equal(result.glossaryUsed,1);
 assert.equal(result.cost,.0012);
});
const studyTitles=['外膜受体TOM20','外膜通道TOM40','内膜通道TIM','基质导肽切除','分子伴侣作用','蛋白折叠限制','信号序列类型','过氧化物酶体信号','内质网信号肽','叶绿体转运','膜接触位点','转运能量条件'];
const studyLecture=studyTitles.map((title,index)=>({
 id:'L'+(index+1),version:1,role:'lecture',kind:'text',location:'00:0'+index,
 chapter:'第三章',lesson:'细胞内蛋白分选',sectionTitle:'第一节 细胞器 / '+title,
 text:title+'第'+(index+1)+'段：TOM20识别导肽，TOM40形成通道，蛋白进入基质后导肽被切除。这一段还说明了膜转运的方向、条件和实验对照，属于课堂知识。',
}));
function studyUser(messages){return String(messages&&messages[1]&&messages[1].content||'');}
function studyPayload(messages,marker){
 const content=studyUser(messages),at=content.lastIndexOf(marker);
 if(at<0)return {};
 try{return JSON.parse(content.slice(at));}catch{return {};}
}
function studyBlock(note){
 const number=Number(String(note.key).replace(/\D/g,''))||1;
 return {
  key:note.key,title:note.title,titleAnchor:note.title,kind:'概念',
  core:note.title+'的核心结论是课堂证据中的分选过程，必须保留方向、条件和结果。',
  sections:[
   {heading:'定义与条件',kind:'bullets',items:['TOM20识别N端导肽，TOM40形成外膜通道，TIM形成内膜通道，三者共同完成输入。','前体蛋白必须保持非折叠状态，分子伴侣帮助其通过狭窄的膜通道。']},
   {heading:'过程与结果',kind:'steps',items:['前体蛋白在细胞质基质中合成后结合分子伴侣，并被外膜受体识别。','蛋白经内外膜接触位点的通道进入基质，导肽被基质蛋白酶切除。']},
  ],
  terms:[{term:'TOM20',meaning:'线粒体外膜受体'}],
  example:{kind:'实验',text:'课堂用线粒体蛋白导入实验说明TOM40通道。'},
  confusion:'错误理解：所有信号都被切除 → 正确理解：过氧化物酶体PTS信号不切除 → 为什么：不同细胞器策略不同',
  cues:['TOM20做什么？','TOM40在哪里？','导肽何时切除？'],
  questions:[{q:'TOM20识别什么？',a:'识别线粒体前体蛋白的N端导肽。'},{q:'如果蛋白已经折叠会怎样？',a:'膜通道狭窄，折叠蛋白难以通过。'}],
  links:number<12?[{to:'n'+(number+1),type:'先修',reason:'下一步机制'}]:[],
  sourceIds:note.allowedSourceIds,doubts:[],
 };
}
function studyExtras(){
 return {
  synthesis:['第一条总结','第二条总结','第三条总结','第四条总结','第五条总结'].map(text=>({text})),
  comparisons:[1,2,3,4].map(index=>({title:'对比'+index,target:'n'+index,left:'n'+index,right:'n'+(index+1),columns:['维度','对象A','对象B'],rows:[['信号','N端','C端'],['切除','是','否']],sourceIds:['L'+index]})),
  confusions:Array.from({length:7},(_,index)=>({wrong:'错误'+index,right:'正确'+index,why:'原因'+index})),
  examQuestions:Array.from({length:8},(_,index)=>({type:'机制',question:'题目'+index,answer:'答案'+index,points:['得分点'],sourceIds:['L'+(index+1)]})),
  reviewPlan:[['当天',10],['24小时内',20],['第3天',15],['第7天',15],['第21天',10]].map(([stage,minutes])=>({stage,minutes,task:'遮住正文复述'})),
 };
}
test('study_notes_v1 is the default notes route and writes atomic cards with coverage',async()=>{
 let calls=0;
 const h=harness('notes',async(url,options={})=>{
  assert.match(url,/chat\/completions$/);
  const body=JSON.parse(options.body),user=studyUser(body.messages);
  calls++;
  let content={};
  if(user.includes('{"lesson"'))content={throughLine:'蛋白靠信号序列被分选',bigQuestion:'细胞如何把蛋白送到正确位置？',questionChain:['信号是什么？'],notes:studyTitles.map((title,index)=>({key:'n'+(index+1),title,objective:'理解本段课堂内容',kind:'概念',sourceIds:['L'+(index+1)]})),omissions:[]};
  else if(user.includes('{"notes"'))content={blocks:(studyPayload(body.messages,'{"notes"').notes||[]).map(studyBlock)};
  else if(user.includes('{"cards"'))content=user.includes('{"synthesis"')?studyExtras():{issues:[],edits:[],drops:[],coverage:[],linkFixes:[]};
  else if(user.includes('{"nodes"'))content={nodes:studyTitles.map((_,index)=>({key:'n'+(index+1),points:['要点'],relations:index<11?[{to:'n'+(index+2),type:'先修',reason:'下一步'}]:[]})),comparisons:[]};
  else if(user.includes('{"titles"'))content={titles:[]};
  return response({usage:{prompt_tokens:100,completion_tokens:50},choices:[{finish_reason:'stop',message:{content:JSON.stringify(content)}}]});
 },audio,{evidence:studyLecture,materialSegments:[]});
 const quote=await h.cloud.prepare({action:'notes'});
 assert.equal(quote.model,'deepseek-v4.1-flash-1214');
 await h.cloud.start(quote.id);const item=await waitJob(h,quote.id);
 assert.equal(item.status,'completed',item.error);
 assert.equal(item.result.blocks.length,12);
 assert.equal(item.result.blocks[0].section,'课堂知识');
 assert.equal(item.result.quality.workflow,'study_notes_v1');
 assert.equal(item.result.quality.coverage.rate,1);
 assert.ok(item.result.summary.some(entry=>entry.title==='覆盖与出处'));
 assert.ok(item.result.blocks.every(block=>block.evidenceQuotes.length>0));
 assert.ok(calls>=12&&calls<=13,'cleanup + outline + framework + 6 writers + 2 critic batches + extras, optional title repair; got '+calls);
});
test('the study plan reserves writer calls and every stage the route can run',()=>{
 const cloud=require('../desktop/cloud.cjs');
 const plan=cloud.studyNotesPlan({evidence:[{id:'e1',role:'lecture',text:'课堂'.repeat(10000)}]});
 assert.equal(plan.workflow,'study_notes_v1');
 assert.equal(plan.maxStages,25);
 assert.equal(plan.stageBudgets.find(stage=>stage.role==='coverage').calls,2);
 assert.equal(plan.stageBudgets.find(stage=>stage.role==='critic').calls,3);
 assert.equal(plan.stageBudgets.find(stage=>stage.role==='evidence').calls,4);
 const roles=plan.stageBudgets.map(stage=>stage.role);
 for(const role of ['cleanup','outline','framework','writer','critic','extras','title'])assert.ok(roles.includes(role),role);
 const writer=plan.stageBudgets.find(stage=>stage.role==='writer');
 assert.equal(writer.calls,9);
 assert.equal(writer.input,6000,'writer 每次只按一个簇的上下文估算，不重复整课输入');
 assert.equal(plan.stageBudgets.find(stage=>stage.role==='outline').input,20000);
 assert.ok(plan.maxStages>=plan.stageBudgets.reduce((sum,stage)=>sum+(stage.calls||1),0),'进度上限必须覆盖全部调用');
 assert.equal(plan.auditEnabled,false);
});
test('multi-batch transcript normalization reports only real generate progress, including cache hits, and stays silent in preview',async()=>{
 const dir=fs.mkdtempSync(path.join(directory,'cleanup-progress-'));
 const lectureFixture=()=>studyLecture.map(source=>({...source,text:source.text+'课堂补充说明：这一段用于模拟较长的课堂讲稿，整理时需要分成多个批次逐批送入模型，并且保留每一条资料的原始标识与顺序。'.repeat(3)}));
 const normalizeCalls=[];
 const fetchImpl=async(url,options={})=>{
  assert.match(url,/chat\/completions$/);
  const body=JSON.parse(options.body),user=studyUser(body.messages);
  if(String(body.messages[0]?.content||'').includes('把课堂录音转写整理成可读的书面中文')){
   const items=JSON.parse(user);normalizeCalls.push(items.map(item=>item.id));
   return response({usage:{prompt_tokens:100,completion_tokens:50},choices:[{finish_reason:'stop',message:{content:JSON.stringify({items:items.map(item=>({id:item.id,text:item.text+'。'}))})}}]});
  }
  let content={};
  if(user.includes('{"lesson"'))content={throughLine:'蛋白靠信号序列被分选',bigQuestion:'细胞如何把蛋白送到正确位置？',questionChain:['信号是什么？'],notes:studyTitles.map((title,index)=>({key:'n'+(index+1),title,objective:'理解本段课堂内容',kind:'概念',sourceIds:['L'+(index+1)]})),omissions:[]};
  else if(user.includes('{"notes"'))content={blocks:(studyPayload(body.messages,'{"notes"').notes||[]).map(studyBlock)};
  else if(user.includes('{"cards"'))content=user.includes('{"synthesis"')?studyExtras():{issues:[],edits:[],drops:[],coverage:[],linkFixes:[]};
  else if(user.includes('{"nodes"'))content={nodes:studyTitles.map((_,index)=>({key:'n'+(index+1),points:['要点'],relations:index<11?[{to:'n'+(index+2),type:'先修',reason:'下一步'}]:[]})),comparisons:[]};
  else if(user.includes('{"titles"'))content={titles:[]};
  return response({usage:{prompt_tokens:100,completion_tokens:50},choices:[{finish_reason:'stop',message:{content:JSON.stringify(content)}}]});
 };
 const h=harness('notes',fetchImpl,audio,{evidence:lectureFixture(),materialSegments:[],cacheDirectory:dir});
 const quote=await h.cloud.prepare({action:'notes'});
 await h.cloud.start(quote.id);const item=await waitJob(h,quote.id);
 assert.equal(item.status,'completed',item.error);
 const batches=normalizeCalls.length;assert.ok(batches>1,'the lecture spans multiple cleanup batches');
 const progress=h.records.filter(record=>record.method==='cloud.progress').map(record=>record.params);
 assert.equal(progress.filter(p=>p.id==='normalize').length,0,'cleanup never reports to the fake normalize id');
 const cleanup=progress.filter(p=>p.id===quote.id&&p.stage==='generate'&&/^正在整理讲稿 \d+ \/ \d+$/.test(p.message||''));
 assert.deepEqual(cleanup.map(p=>p.message),Array.from({length:batches},(_,index)=>`正在整理讲稿 ${index+1} / ${batches}`));
 assert.ok(cleanup.every(p=>p.completedBatches===0),'cleanup progress must not consume writing-stage completedBatches');
 assert.ok(progress.some(p=>p.id===quote.id&&p.stage==='save'&&p.completedBatches===item.usage.batchesCompleted));
 const callsBefore=normalizeCalls.length;
 const cached=harness('notes',fetchImpl,audio,{evidence:lectureFixture(),materialSegments:[],cacheDirectory:dir});
 const secondQuote=await cached.cloud.prepare({action:'notes'});
 await cached.cloud.start(secondQuote.id);const second=await waitJob(cached,secondQuote.id);
 assert.equal(second.status,'completed',second.error);
 assert.equal(normalizeCalls.length,callsBefore,'second run reuses cached cleanup batches');
 const cachedProgress=cached.records.filter(record=>record.method==='cloud.progress'&&record.params.id===secondQuote.id).map(record=>record.params);
 const cachedCleanup=cachedProgress.filter(p=>p.stage==='generate'&&/^正在整理讲稿 \d+ \/ \d+$/.test(p.message||''));
 assert.deepEqual(cachedCleanup.map(p=>p.message),Array.from({length:batches},(_,index)=>`正在整理讲稿 ${index+1} / ${batches}`));
 assert.ok(cachedCleanup.every(p=>p.completedBatches===0));
 assert.equal(cached.records.filter(record=>record.method==='cloud.progress'&&record.params.id==='normalize').length,0);
 const preview=harness('notes',fetchImpl,audio,{evidence:lectureFixture(),materialSegments:[]});
 const previewResult=await preview.cloud.shadowNotes({lessonId:'lesson-1'});
 assert.equal(previewResult.blocks.length,12);
 assert.equal(preview.records.filter(record=>record.method==='cloud.progress').length,0,'preview cleanup reports no progress');
 fs.rmSync(dir,{recursive:true,force:true});
});

test('review pack action builds one batch and reserves one model call', async () => {
  const h = harness('review_pack', async () => response({
    usage: {prompt_tokens: 100, completion_tokens: 50},
    choices: [{finish_reason: 'stop', message: {content: '{}'}}],
  }), audio, {
    blocks: [{id: 'b1', title: '标题', text: '正文', sourceIds: ['source-1'], chapter: '第一章'}],
  });
  const quote = await h.cloud.prepare({action: 'review_pack'});
  assert.equal(quote.action, 'review_pack');
  assert.equal(quote.batchCount, 1);
  assert.ok(quote.reserved > 0);
});

test('review pack reserves and sends the full 32768-token output budget and reports length failures', async () => {
  let requestBody;
  const h = harness('review_pack', async (_url, options) => {
    requestBody = JSON.parse(options.body);
    return response({
      usage: {prompt_tokens: 100, completion_tokens: 32768},
      choices: [{finish_reason: 'length', message: {content: '{"priority":['}}],
    });
  }, audio, {
    blocks: [{id: 'b1', title: '标题', text: '正文', sourceIds: ['source-1'], chapter: '第一章'}],
  });
  const quote = await h.cloud.prepare({action: 'review_pack'});
  assert.equal(quote.maxTokens, 32768);
  assert.ok(quote.reserved >= 32768 * 8 / 1e6, 'reserves for the full output budget');
  await h.cloud.start(quote.id);
  const job = await waitJob(h, quote.id);
  assert.equal(requestBody.max_tokens, 32768);
  assert.equal(job.status, 'failed');
  assert.match(job.error, /结果超过本次输出长度/);
  assert.ok(job.cost > 0);
});

test('review pack prepare accepts a full-lesson payload up to its 300k guard', async () => {
  // ~150k UTF-8 bytes: larger than the generic 110k guard, normal for one lesson.
  const h = harness('review_pack', async () => response({
    usage: {prompt_tokens: 100, completion_tokens: 50},
    choices: [{finish_reason: 'stop', message: {content: '{}'}}],
  }), audio, {
    blocks: [{id: 'b1', title: '标题', text: '内容'.repeat(25000), sourceIds: ['source-1'], chapter: '第一章'}],
  });
  const quote = await h.cloud.prepare({action: 'review_pack'});
  assert.equal(quote.action, 'review_pack');
  assert.ok(h.records.some(record => record.method === 'cloud.quote'), 'a lesson-sized review pack reserves a quote');
});

test('review pack prepare rejects a payload over its 300k guard before quoting', async () => {
  const h = harness('review_pack', async () => response({
    usage: {prompt_tokens: 100, completion_tokens: 50},
    choices: [{finish_reason: 'stop', message: {content: '{}'}}],
  }), audio, {
    blocks: [{id: 'b1', title: '标题', text: '内容'.repeat(110000), sourceIds: ['source-1'], chapter: '第一章'}],
  });
  await assert.rejects(() => h.cloud.prepare({action: 'review_pack'}), /单次处理范围/);
  assert.equal(h.records.filter(record => record.method === 'cloud.quote').length, 0, 'rejects before reserving a quote');
});

test('review pack normalizes before finish and merges note identity meta', async () => {
  const reply = {
    priority: [], termsEnZh: [], definitions: [],
    mcq: [{q: '题干', options: ['甲', '乙', '丙', '丁'], answer: 2, explanation: '解析', stars: 2, sourceIds: ['source-1']}],
    fill: [], judge: [], short: [], comparisons: [], cheatSheet: [],
  };
  const h = harness('review_pack', async () => response({
    usage: {prompt_tokens: 100, completion_tokens: 50},
    choices: [{finish_reason: 'stop', message: {content: JSON.stringify(reply)}}],
  }), audio, {
    lessonId: 'L2',
    lessons: [{id: 'L1', title: '第一课', chapter: '第一章'}, {id: 'L2', title: '第二课', chapter: '第二章'}],
    notesEvidence: [{lessonId: 'L1', jobId: 'notes-1', fingerprint: 'fp1'}, {lessonId: 'L2', jobId: null, fingerprint: 'fp2'}],
    blocks: [{id: 'b1', title: '标题', text: '正文', sourceIds: ['source-1'], chapter: '第一章'}],
  });
  const quote = await h.cloud.prepare({action: 'review_pack'});
  await h.cloud.start(quote.id);
  const job = await waitJob(h, quote.id);
  assert.equal(job.status, 'completed');
  for (const kind of ['priority', 'termsEnZh', 'definitions', 'mcq', 'fill', 'judge', 'short', 'comparisons', 'cheatSheet']) {
    assert.ok(Array.isArray(job.result[kind]), kind);
  }
  assert.equal(job.result.mcq[0].answer, 2);
  assert.deepEqual(job.result.meta.lessonIds, ['L1', 'L2']);
  assert.equal(job.result.meta.notesJobId, 'notes-1|');
  assert.equal(job.result.meta.notesFingerprint, 'fp1|fp2');
});
