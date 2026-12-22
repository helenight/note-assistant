const {test}=require('node:test'),assert=require('node:assert/strict');
const {runPdfVision}=require('../desktop/pdf-vision.cjs');
test('a later PDF page network failure preserves the exact completed page and its usage without publishing partial material text',async()=>{
 const checkpoints=[],finishes=[],quote={id:'job',config:{endpoint:'https://dashscope.aliyuncs.com/compatible-mode/v1'},model:'vision',maxTokens:8192,snap:{pdfPages:[{id:'one',page:'第1页',text:''},{id:'two',page:'第2页',text:''}]}};
 let calls=0;
 await assert.rejects(runPdfVision({quote,key:'fixture',common:'',usageCost:()=>.01,request:async(method,p)=>{if(method==='material.pdf_page')return {dataUrl:'data:image/jpeg;base64,AA=='};if(method==='cloud.checkpoint')checkpoints.push(structuredClone(p.data));if(method==='cloud.finish')finishes.push(p);},json:async()=>{if(++calls===2)throw Object.assign(Error('network interrupted'),{transient:true});return {usage:{prompt_tokens:100,completion_tokens:50},choices:[{finish_reason:'stop',message:{content:'{"text":"图中横轴为时间，曲线先升后降。"}'}}]};}}),/network interrupted/);
 assert.equal(calls,2);assert.equal(finishes.length,0);
 assert.equal(checkpoints.length,1,'a completed page must be durable before the next request starts');
 assert.deepEqual(checkpoints[0].segments,[{segmentId:'one',page:'第1页',text:'【图片与图表识别】\n图中横轴为时间，曲线先升后降。'}]);
 assert.equal(checkpoints[0].usage.batchesCompleted,1);assert.equal(checkpoints[0].knownCost,.01);
});
test('PDF quotes reserve only missing pages, including zero requests when all page receipts exist',async()=>{
 const {createCloud}=require('../desktop/cloud.cjs');let reserved;
 const snap={action:'image',target:'lesson',name:'课件.pdf',evidence:[],blocks:[],pdfPages:[{id:'one'},{id:'two'}],pdfCheckpoint:{segments:[{segmentId:'one',text:'已保存'}]}};
 const cloud=createCloud({readKey:async()=> 'fixture',request:async(method,p)=>{if(method==='settings.get')return {};if(method==='cloud.snapshot')return structuredClone(snap);if(method==='cloud.quote'){reserved=p.reserved;return {id:'quote'};}if(method==='cloud.budget')return {};}});
 let quote=await cloud.prepare({action:'image',materialId:'pdf',automatic:true});assert.equal(quote.batchCount,1);assert.equal(reserved,.106496);
 snap.pdfCheckpoint.segments.push({segmentId:'two',text:'也已保存'});quote=await cloud.prepare({action:'image',materialId:'pdf',automatic:true});assert.equal(quote.batchCount,0);assert.equal(reserved,0);
});
test('a retry reuses durable PDF pages in order and charges only new responses',async()=>{
 const quote={id:'retry',config:{endpoint:'https://dashscope.aliyuncs.com/compatible-mode/v1'},model:'vision',maxTokens:8192,snap:{pdfPages:[{id:'one',page:'第1页',text:''},{id:'two',page:'第2页',text:''}],pdfCheckpoint:{segments:[{segmentId:'one',page:'第1页',text:'已经识别的曲线'}]}}};
 let calls=0,finished;
 await runPdfVision({quote,key:'fixture',common:'',usageCost:()=>.01,request:async(method,p)=>{if(method==='material.pdf_page'){assert.equal(p.segmentId,'two');return {dataUrl:'data:image/jpeg;base64,AA=='};}if(method==='cloud.finish')finished=p;},json:async()=>{calls++;return {usage:{prompt_tokens:100,completion_tokens:50},choices:[{finish_reason:'stop',message:{content:'{"text":"第二页新结果"}'}}]};}});
 assert.equal(calls,1);assert.equal(finished.cost,.01);assert.equal(finished.usage.reusedPages,1);assert.equal(finished.usage.batchesCompleted,1);
 assert.deepEqual(finished.result.segments.map(s=>s.text),['已经识别的曲线','【图片与图表识别】\n第二页新结果']);
});
