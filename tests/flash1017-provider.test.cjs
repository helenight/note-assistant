require('../scripts/offline-network-guard.cjs');
const test=require('node:test'),assert=require('node:assert/strict');
const {configuration,MODEL_OPTIONS,rates,usageCost,createCloud}=require('../desktop/cloud.cjs');
const {FLASH_1017,FLASH_1214}=require('../desktop/model-protocol.cjs');
const model=FLASH_1017;
test('Flash 1214 is the default for text, notes, audit and image roles; 1017 remains selectable and old choices migrate once',()=>{
 const old=configuration();
 for(const kind of ['text','notes','audit','vision','figure']){
  assert(MODEL_OPTIONS[kind].includes(FLASH_1214),kind+' cannot select the current model');
  assert(MODEL_OPTIONS[kind].includes(FLASH_1017),kind+' lost the previous snapshot');
  assert.equal(configuration()[kind+'Model'],FLASH_1214);
  assert.equal(configuration({[kind+'Model']:FLASH_1017,reviewVersion:6})[kind+'Model'],FLASH_1214);
  assert.equal(configuration({[kind+'Model']:FLASH_1017,reviewVersion:7})[kind+'Model'],FLASH_1017);
 }
 assert.equal(configuration().notesModel,old.notesModel);
 assert.equal(configuration({notesModel:'qwen3.8-max-0902'}).notesModel,FLASH_1214);
 assert.throws(()=>configuration({speechModel:model,reviewVersion:7}),/模型/);
 for(const flash of [FLASH_1017,FLASH_1214]){
  assert.deepEqual(rates(flash,1000000),{input:2,output:8});
  assert.equal(usageCost(flash,{prompt_tokens:1000,completion_tokens:100,completion_tokens_details:{reasoning_tokens:80}}),.0028);
  assert.equal(usageCost(flash,{prompt_tokens:1000}),null);
 }
});
test('Flash snapshots keep the shared evidence payload intact and disable unbudgeted thinking',()=>{
 const {chatPayload,effectiveThinkingBudget}=require('../desktop/model-protocol.cjs');
 const messages=[{role:'system',content:'只返回 JSON 对象。'},{role:'user',content:[{type:'image_url',image_url:{url:'data:image/png;base64,AA=='}},{type:'text',text:'{"v":1,"texts":["原句 -70 mV，x_{i}^{-2}。"],"units":[]}'}]}];
 for(const flash of [FLASH_1017,FLASH_1214]){
  const input={model:flash,messages,response_format:{type:'json_object'},enable_thinking:true,thinking_budget:16384,reasoning_effort:'high',max_tokens:8192},before=structuredClone(input),result=chatPayload(input);
  assert.deepEqual(input,before);assert.strictEqual(result.messages,messages);
  assert.deepEqual(result.response_format,{type:'json_object'});assert.equal(result.enable_thinking,false);
  assert(!('thinking_budget' in result));assert(!('reasoning_effort' in result));assert.equal(result.max_tokens,8192);
  assert.equal(effectiveThinkingBudget(flash,16384),0);
 }
 assert.equal(effectiveThinkingBudget('deepseek-v4-pro-0813',4096),4096);
 assert.strictEqual(chatPayload({model:'deepseek-v4-pro-0813',messages,thinking_budget:16384}).thinking_budget,16384);
});
test('unsupported formats and unsafe output bounds fail locally instead of downgrading validation',()=>{
 const {chatPayload}=require('../desktop/model-protocol.cjs');
 for(const flash of [FLASH_1017,FLASH_1214]){
  for(const response_format of [{type:'json_schema',json_schema:{strict:true}},{type:'text'},{}])assert.throws(()=>chatPayload({model:flash,max_tokens:200,response_format}),/JSON/);
  for(const max_tokens of [0,-1,1.5,393217,NaN,undefined])assert.throws(()=>chatPayload({model:flash,max_tokens}),/输出/);
 }
});
function harness(fetchImpl,action='test',defaults={}){
 let item,config={textModel:model,visionModel:model,onlineVerification:false,reviewVersion:7,...defaults};const calls=[];
 const request=async(method,p={})=>{
  calls.push({method,p});
  if(method==='settings.get')return config;
  if(method==='cloud.snapshot')return {action,target:'fixture-lesson',evidence:[],materialSegments:[],path:'offline-image.png'};
  if(method==='cloud.quote')return item={id:'fixture-job',status:'quoted',...p};
  if(method==='cloud.budget')return {used:0};
  if(method==='cloud.claim'){item.status='running';return item;}
  if(['cloud.check','cloud.progress'].includes(method))return true;
  if(method==='cloud.finish'){Object.assign(item,p,{status:p.status||'completed'});return item;}
  throw Error('Unimplemented offline method '+method);
 };
 const nativeImage={createFromPath:()=>({isEmpty:()=>false,getSize:()=>({width:640,height:480}),toJPEG:()=>Buffer.from('local-synthetic-image')})};
 const cloud=createCloud({request,readKey:async()=>'offline-placeholder-key',nativeImage,fetchImpl});
 return{cloud,calls,item:()=>item};
}
async function run(h,action='test'){
 const q=await h.cloud.prepare({action});await h.cloud.start(q.id);
 for(let i=0;i<100&&h.cloud.active.has(q.id);i++)await new Promise(r=>setTimeout(r,5));
 assert(!h.cloud.active.has(q.id));return h.item();
}
const reply=content=>new Response(JSON.stringify({usage:{prompt_tokens:1000,completion_tokens:100},choices:[{finish_reason:'stop',message:{content}}]}),{headers:{'content-type':'application/json'}});
test('actual cloud request boundary sends explicit JSON mode, image input and a bounded no-thinking request',async()=>{
  for(const flash of [FLASH_1017,FLASH_1214]){
   for(const action of ['test','image']){
    let count=0;const h=harness(async(url,options)=>{count++;const body=JSON.parse(options.body);assert.equal(new URL(url).hostname,'dashscope.aliyuncs.com');assert.equal(body.model,flash);assert.equal(body.stream,true);assert.equal(body.stream_options.include_usage,true);assert.equal(body.enable_thinking,false);assert(!('thinking_budget' in body));assert.equal(body.response_format.type,'json_object');if(action==='image')assert(body.messages[1].content.some(c=>c.type==='image_url'));return reply(action==='test'?'{"ok":true}':'{"segments":[{"page":"图片","text":"合成离线图片"}]}');},action,{textModel:flash,visionModel:flash});
    const job=await run(h,action);assert.equal(job.status,'completed');assert.equal(job.cost,.0028);assert.equal(count,1);
   }
  }
});
test('malformed or non-object responses preserve usage, fail clearly, and never retry a paid submission',async()=>{
 for(const content of ['{"ok":','null','[]','true','"not-an-object"']){
  let count=0;const h=harness(async()=>{count++;return reply(content);});
  const job=await run(h);assert.equal(job.status,'failed');assert.equal(job.cost,.0028);assert.equal(count,1);assert.match(job.error,/JSON/);
 }
 assert.equal(globalThis.__offlineNetworkAttempts.length,0);
});
