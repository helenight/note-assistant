const {test}=require('node:test'),assert=require('node:assert/strict');
const {focusPlan,mappingMessages,verifiedHighlights,localHighlights,verifiedItems,mergedItems,runFocus}=require('../desktop/focus.cjs');
test('complete long transcription is covered by bounded overlapping batches',()=>{
  const text=('段落😀重点，老师说这一点非常重要。'.repeat(5000))+'课堂结尾仍需覆盖。';
  const plan=focusPlan({evidence:[{id:'source',text,kind:'audio'}]},'system','instruction');
  assert(plan.batches.length>1);let cursor=0;
  for(const batch of plan.batches){assert(Buffer.byteLength(JSON.stringify(batch.messages),'utf8')<110000);for(const source of batch.sources){const at=text.indexOf(source.text,cursor?cursor-200:0);assert(at>=0&&at<=cursor);cursor=Math.max(cursor,at+source.text.length);assert(!/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/.test(source.text));}}
  assert.equal(cursor,text.length);assert(plan.batches.at(-1).sources.at(-1).text.endsWith('课堂结尾仍需覆盖。'));
});
test('unsupported quotes and IDs are local warnings; duplicate themes keep verified sources',()=>{
  const point={title:'重点',text:'内容',quote:'这里非常重要',detail:'老师明确强调',sourceIds:['one']};
  const result=verifiedItems({focus:[point,{...point,quote:'不存在'},{...point,sourceIds:['invented']}]},[{id:'one',text:'老师说，这里非常重要。'}]);
  assert.equal(result.items.length,1);assert.equal(result.warnings.length,2);
  assert.deepEqual(mergedItems([point,{...point,sourceIds:['two']}])[0].sourceIds,['one','two']);
});
test('long focus requests run all batches with checkpoints, usage and no budget veto',async()=>{
  const {createCloud}=require('../desktop/cloud.cjs');let job,quoteId='focus-job';const events=[];
  const text='这一点非常重要，必须掌握。'+('课堂的机制解释。'.repeat(4500))+'课堂结尾也很重要。';
  const snap={action:'focus',target:'lesson',evidence:[{id:'source',text,kind:'audio',role:'lecture',version:1}],blocks:[]};
  const request=async(method,p)=>{events.push({method,p});if(method==='settings.get')return {monthlyBudget:0};if(method==='cloud.snapshot')return snap;if(method==='cloud.budget')return {used:999,remaining:0};if(method==='cloud.quote'){job={id:quoteId,status:'quoted',...p};return job;}if(method==='cloud.claim'){job.status='running';return job;}if(method==='cloud.finish'){Object.assign(job,p,{status:p.status||'completed'});return job;}return true;};
  let calls=0;const cloud=createCloud({request,readKey:async()=>'offline-fixture',fetchImpl:async(_url,options)=>{calls++;const source=JSON.parse(JSON.parse(options.body).messages[1].content.split('学习资料（sourceIds 使用 evidence.id）：\n')[1]).evidence[0];return new Response(JSON.stringify({usage:{prompt_tokens:100,completion_tokens:50},choices:[{finish_reason:'stop',message:{content:JSON.stringify({focus:[{title:'机制解释',text:'课堂主题',quote:source.text.slice(0,20),detail:'AI 根据较多讲解线索推断，不能当作考试范围',sourceIds:[source.id]}]})}}]}),{status:200});}});
  const quote=await cloud.prepare({action:'focus'});assert(quote.canStart);assert(quote.batchCount>1);await cloud.start(quote.id);
  for(let i=0;i<200&&job.status==='running';i++)await new Promise(r=>setTimeout(r,5));
  assert.equal(job.status,'completed');assert.equal(calls,quote.batchCount);assert.equal(job.usage.batchesCompleted,calls);assert.equal(job.result.focus.length,1);assert.equal(job.cost,calls*.0006);assert.equal(events.filter(e=>e.method==='cloud.checkpoint').length,calls);
});
test('a network interruption never silently repeats a focus request and keeps earlier results',async()=>{
  const {runFocus}=require('../desktop/focus.cjs');let calls=0;const checkpoints=[];
  const sources=[{id:'one',text:'老师强调重点'}],batch={sources,messages:[]};
  const quote={id:'job',snap:{focusPlan:{batches:[batch,batch]}},config:{endpoint:'https://example.invalid'},model:'fixture',maxTokens:8192};
  await assert.rejects(runFocus({quote,request:async(method,p)=>{if(method==='cloud.checkpoint')checkpoints.push(p.data);},key:'fixture',usageCost:()=>.1,json:async()=>{if(++calls===2)throw Error('network');return {usage:{prompt_tokens:1,completion_tokens:1},choices:[{message:{content:JSON.stringify({focus:[{title:'重点',text:'解释',quote:'强调重点',detail:'老师强调',sourceIds:['one']}]})}}]};}}),/network/);
  assert.equal(calls,2);assert.equal(checkpoints.length,1);assert.equal(checkpoints[0].focus.length,1);assert.equal(quote.usage.batchesCompleted,1);
});
test('focus map payload contains only card text and focus summaries',()=>{
  const cards=[{id:'card1',title:'神经调节',text:'神经调节通过刺激产生兴奋。',sourceIds:['one']}];
  const messages=mappingMessages(cards,[{title:'重点',text:'解释',quote:'老师说这是重点。',sourceIds:['one']}],'system');
  const payload=JSON.parse(messages[1].content.split('\n').at(-1));
  assert.equal(payload.action,'focus_map');assert.equal(payload.items[0].index,1);assert.equal(payload.cards[0].id,'card1');
  assert.match(messages[0].content,/只从给定卡片的正文中截取连续文字/);
  assert.match(messages[1].content,/focusIndex/);
});
test('mapped highlights must be exact substrings of the chosen card',()=>{
  const cards=[{id:'card1',title:'神经调节',text:'神经调节通过刺激产生兴奋并传递信息。这是重点。',sourceIds:['one']}];
  const items=[{title:'重点'}];
  const valid=verifiedHighlights({highlights:[
    {focusIndex:1,blockId:'card1',quote:'这是重点'},
    {focusIndex:1,blockId:'missing',quote:'这是重点'},
    {focusIndex:1,blockId:'card1',quote:'卡片里没有这句'},
    {focusIndex:1,blockId:'card1',quote:'神经调节通过刺激产生兴奋并传递信息。这是重点。'},
    {focusIndex:9,blockId:'card1',quote:'这是重点'},
  ]},cards,items);
  assert.deepEqual(valid.highlights,[{blockId:'card1',quote:'这是重点',title:'重点',focusIndex:1}]);
  assert.ok(valid.warnings.length>=2);
});
test('runFocus adds one mapping call and returns highlight rows',async()=>{
  const cards=[{id:'card1',title:'神经调节',text:'神经调节通过刺激产生兴奋并传递信息。这是重点。',sourceIds:['one']}];
  const batch={sources:[{id:'one',text:'老师说这是重点。'}],messages:[]};
  const quote={id:'job',snap:{focusPlan:{batches:[batch],cards,common:'system',mapEnabled:true,mapOutputTokens:4096},focusCards:cards},config:{endpoint:'https://example.invalid'},model:'fixture',maxTokens:8192};
  let calls=0,finished=null;const checkpoints=[],progress=[];
  const request=async(method,p)=>{if(method==='cloud.checkpoint')checkpoints.push(p.data);if(method==='cloud.finish')finished=p;if(method==='cloud.progress')progress.push(p);return true;};
  const json=async(_url,options)=>{
    calls++;const body=JSON.parse(options.body);
    if(body.messages?.[1]?.content?.includes('focus_map'))return {usage:{prompt_tokens:10,completion_tokens:5},choices:[{finish_reason:'stop',message:{content:JSON.stringify({highlights:[{focusIndex:1,blockId:'card1',quote:'这是重点'}]})}}]};
    return {usage:{prompt_tokens:5,completion_tokens:2},choices:[{finish_reason:'stop',message:{content:JSON.stringify({focus:[{title:'重点',text:'解释',quote:'老师说这是重点。',detail:'重复强调',sourceIds:['one']}]})}}]};
  };
  await runFocus({quote,request,key:'fixture',usageCost:()=>.1,json});
  assert.equal(calls,2);assert.equal(quote.usage.batchesCompleted,2);assert.equal(quote.recordedCost,.2);
  assert.deepEqual(finished.result.highlights,[{blockId:'card1',quote:'这是重点',title:'重点',focusIndex:1}]);
  assert.equal(checkpoints.at(-1).highlights.length,1);
  assert.ok(progress.every(item=>item.totalBatches===2));
});
test('mapping failure keeps focus text and falls back to a local sentence',async()=>{
  const cards=[{id:'card1',title:'神经调节',text:'神经调节通过刺激产生兴奋并传递信息。这是重点。',sourceIds:['one']}];
  const batch={sources:[{id:'one',text:'老师说神经调节通过刺激产生兴奋。'}],messages:[]};
  const quote={id:'job',snap:{focusPlan:{batches:[batch],cards,common:'system',mapEnabled:true,mapOutputTokens:4096},focusCards:cards},config:{endpoint:'https://example.invalid'},model:'fixture',maxTokens:8192};
  let finished=null;
  const json=async()=>({usage:{prompt_tokens:5,completion_tokens:2},choices:[{finish_reason:'stop',message:{content:JSON.stringify({focus:[{title:'重点',text:'神经调节通过刺激产生兴奋',quote:'老师说神经调节通过刺激产生兴奋。',detail:'重复强调',sourceIds:['one']}]})}}]});
  await runFocus({quote,request:async(method,p)=>{if(method==='cloud.finish')finished=p;},key:'fixture',usageCost:()=>.1,json});
  assert.equal(finished.result.focus.length,1);assert.ok(finished.result.warnings.length>=1);
  assert.equal(finished.result.highlights.length,1);assert.match(finished.result.highlights[0].quote,/神经调节通过刺激产生兴奋/);
});
