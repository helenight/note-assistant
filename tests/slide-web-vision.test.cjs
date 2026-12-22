const {test}=require('node:test'),assert=require('node:assert/strict');
const {runSlideVision}=require('../desktop/slide-vision.cjs');
const {verifiedChat,bindSources,supported}=require('../desktop/web-verification.cjs');
test('malformed optional source annotations cannot stop an otherwise recoverable proofread',()=>{
 assert.doesNotThrow(()=>bindSources({},[]));assert.doesNotThrow(()=>bindSources([null,{}, {edits:[null,'invalid']},{edits:{}}],[]));
});
test('PPTX images are supplied with IDs and native chart values survive vision omissions',async()=>{
 const q={id:'j',snap:{slidePages:[{id:'s',page:'幻灯片 1',native_text:'原文\n原生图表：对照10，实验25',images:[{id:'image-1'},{id:'image-2'}]}]},config:{endpoint:'https://dashscope.aliyuncs.com/compatible-mode/v1'},model:'qwen3-vl-plus',maxTokens:8192};let final,calls=0;
 await runSlideVision({quote:q,common:'原图',key:'fake',usageCost:()=>.01,request:async(method,p)=>{if(method==='material.slide_images')return{images:[{id:'image-1',label:'流程',dataUrl:'data:image/jpeg;base64,AA=='},{id:'image-2',label:'曲线',dataUrl:'data:image/jpeg;base64,AA=='}]};if(method==='cloud.finish')final=p;},json:async(_url,o)=>{calls++;const body=JSON.parse(o.body);assert.equal(body.messages[1].content.filter(c=>c.type==='image_url').length,2);return {usage:{prompt_tokens:100,completion_tokens:20},choices:[{message:{content:JSON.stringify({figures:[{imageId:'image-1',text:'受体与配体的图示'}]})}}]};}});
 assert.equal(calls,1);assert.match(final.result.segments[0].text,/对照10，实验25/);assert.match(final.result.segments[0].text,/受体与配体/);assert.match(final.result.segments[0].text,/图片 image-2[\s\S]+待确认/);assert.equal(final.cost,.01);
});
test('Unreadable embedded formats become local warnings without a paid request',async()=>{
 const q={id:'j',snap:{slidePages:[{id:'s',page:'幻灯片 1',text:'原文',images:[{id:'image-1'}]}]}};let final;
 await runSlideVision({quote:q,request:async(m,p)=>{if(m==='material.slide_images')return{images:[{id:'image-1',label:'图片',error:'格式无法读取'}]};if(m==='cloud.finish')final=p;},json:()=>{throw Error('must not call');}});
 assert.equal(final.cost,0);assert.match(final.result.segments[0].text,/待确认：格式无法读取/);
});

test('a missing local vector snapshot is shown as an unresolved figure instead of being omitted',async()=>{
 const q={id:'j',snap:{slidePages:[{id:'s',page:'幻灯片 1',text:'原文',images:[{id:'vector-page',label:'曲线图'}]}]}};let final;
 await runSlideVision({quote:q,request:async(m,p)=>{if(m==='material.slide_images')return{images:[]};if(m==='cloud.finish')final=p;},json:()=>{throw Error('must not call');}});
 assert.equal(final.cost,0);assert.match(final.result.segments[0].text,/曲线图[\s\S]*待确认/);
});
test('Search uses DashScope source metadata and retains the same Beijing workspace',async()=>{
 let url,body;
 const q={config:{endpoint:'https://workspace.cn-beijing.maas.aliyuncs.com/compatible-mode/v1'},model:'qwen-plus-2025-12-01',maxTokens:8192};
 const response=await verifiedChat({quote:q,key:'fake',messages:[{role:'user',content:'核验原词'}],json:async(u,o)=>{url=u;body=JSON.parse(o.body);return{output:{search_info:{search_results:[{index:1,title:'大学资料',url:'https://example.edu/term'},{index:2,title:'不安全链接',url:'javascript:alert(1)'}]},choices:[{message:{content:'{"parts":[]}'}}]},usage:{input_tokens:100,output_tokens:20}};}});
 assert.match(url,/workspace\.cn-beijing\.maas\.aliyuncs\.com\/api\/v1\/services\/aigc\/text-generation\/generation/);assert.equal(body.parameters.enable_search,true);assert.equal(body.parameters.search_options.enable_source,true);assert.equal(response.verificationSources.length,1);assert.equal(response.usage.prompt_tokens,100);assert.equal(response.searchFee,.003);
  const parts=[{edits:[{kind:'文字',reason:'校验词',verificationIndexes:[1,999]}]}];bindSources(parts,response.verificationSources);assert.equal(parts[0].edits[0].kind,'术语');assert.match(parts[0].edits[0].reason,/example.edu/);assert(!parts[0].edits[0].reason.includes('999'));
});
test('DeepSeek Flash source-backed verification uses the multimodal native route and array content',async()=>{
  assert(supported('deepseek-v4.1-flash-1017')&&supported('deepseek-v4.1-flash-1214')&&supported('deepseek-v4-pro-0813'));
  assert(supported('qwen-plus-2025-12-01')&&supported('qwen3.8-max-0902'));
  assert(!supported('unknown-model'));
  let url,body;
  const q={config:{endpoint:'https://workspace.cn-beijing.maas.aliyuncs.com/compatible-mode/v1'},model:'deepseek-v4.1-flash-1214',maxTokens:8192};
  const messages=[{role:'system',content:'只核验已有术语'},{role:'user',content:'核验原词'}];
  const response=await verifiedChat({quote:q,key:'fake',messages,json:async(u,o)=>{url=u;body=JSON.parse(o.body);return{output:{search_info:{search_results:[{index:1,title:'大学资料',url:'https://example.edu/term'}]},choices:[{finish_reason:'stop',message:{content:[{text:'{"parts":[]}'}]}}]},usage:{input_tokens:100,output_tokens:20,plugins:{search:{count:1}}}};}});
  assert.match(url,/workspace\.cn-beijing\.maas\.aliyuncs\.com\/api\/v1\/services\/aigc\/multimodal-generation\/generation$/);
  assert.equal(body.model,'deepseek-v4.1-flash-1214');
  assert.equal(body.input.messages[0].content[0].text,'只核验已有术语');
  assert.equal(body.input.messages[1].content[0].text,'核验原词');
  assert.equal(body.parameters.enable_search,true);
  assert.equal(body.parameters.search_options.enable_source,true);
  assert.equal(body.parameters.enable_thinking,false);
  assert.equal(response.choices[0].message.content,'{"parts":[]}');
  assert.equal(response.verificationSources.length,1);
  assert.equal(response.usage.prompt_tokens,100);
  assert.equal(response.searchFee,.003);
});
test('DeepSeek Pro stays on the text-generation native route with plain string messages',async()=>{
  let url,body;
  const q={config:{endpoint:'https://workspace.cn-beijing.maas.aliyuncs.com/compatible-mode/v1'},model:'deepseek-v4-pro-0813',maxTokens:8192};
  await verifiedChat({quote:q,key:'fake',searchOnly:true,messages:[{role:'user',content:'核验原词'}],json:async(u,o)=>{url=u;body=JSON.parse(o.body);return{output:{choices:[{message:{content:'{"parts":[]}'}}]},usage:{input_tokens:10,output_tokens:5,plugins:{search:{count:2}}}};}});
  assert.match(url,/\/api\/v1\/services\/aigc\/text-generation\/generation$/);
  assert.equal(typeof body.input.messages[0].content,'string');
  assert.equal(body.parameters.response_format,undefined);
  assert.equal(body.parameters.search_options.forced_search,true);
  assert.deepEqual(body.parameters.search_options.assigned_site_list,require('../desktop/public-science.cjs').searchSites);
});
