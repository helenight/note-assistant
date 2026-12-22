const {test}=require('node:test'),assert=require('node:assert/strict');
test('old Qwen task recovery refuses a new provider call while preserving its historical model and price',async()=>{
 const {createCloud,usageCost}=require('../desktop/cloud.cjs');let calls=0,finished;
 const snap={action:'test',providerHost:'https://dashscope.aliyuncs.com',evidence:[],blocks:[]};
 const cloud=createCloud({readKey:async()=>'fixture',request:async(method,p)=>{if(method==='settings.get')return{};if(method==='cloud.resume')return{snapshot:JSON.stringify(snap),model:'qwen3.8-max-0902'};if(method==='cloud.finish')finished=p;return{};},fetchImpl:async()=>{calls++;throw Error('retired model must never dispatch');}});
 await cloud.resume('old-qwen');for(let i=0;i<100&&!finished;i++)await new Promise(r=>setTimeout(r,5));assert(finished);assert.equal(calls,0);assert.match(finished.error,/千问|DeepSeek/);assert.equal(usageCost('qwen3.8-max-0902',{prompt_tokens:1000000,completion_tokens:1000000}),48);
});
