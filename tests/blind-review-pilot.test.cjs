const {test}=require('node:test');
const assert=require('node:assert/strict');
const {experiment,pages,project}=require('../scripts/blind-review-pilot.cjs');

function fixture(){
  const source={
    materialId:'private-id',termMemory:['历史记忆'],result:'初校意见',
    materialSegments:pages.map(time=>({page:time+'–结束',text:'复核原句。',gold:'人工答案',edits:['建议']})),
    referenceEvidence:[{role:'reference',materialId:'book',id:'private-page',text:'原句参考资料'},
      {role:'ignore',materialId:'other',text:'禁用内容'},
      {role:'textbook',materialId:'other',text:'禁用内容',useTerms:false}]
  };
  return {input:project(source),config:{textModel:'deepseek-v4.1-flash-1214',onlineVerification:false}};
}

test('preview reads neither credentials nor the network and excludes saved answers',async()=>{
  const ctx=fixture();
  assert.doesNotMatch(JSON.stringify(ctx.input),/意见|记忆|人工答案|private|建议|禁用/);
  const fail=()=>assert.fail('preview escaped local processing');
  const preview=await experiment(ctx,fail,false,fail);
  assert.equal(preview.sourceCount,16);
  assert.equal(preview.batchCount,1);
  assert.ok(preview.reserved>0&&preview.reserved<=.30);
});

test('independent trial only sends the projected text and retains the pre-postprocessing checkpoint',async()=>{
  let calls=0;
  const run=await experiment(fixture(),async()=>'test',true,async(url,opts)=>{
    calls++;
    const body=JSON.parse(opts.body);
    assert.doesNotMatch(JSON.stringify(body),/初校意见|历史记忆|人工答案|private|禁用内容/);
    const parts=JSON.parse(body.messages[1].content.split('\n待校对片段：\n')[1]);
    const result={parts:parts.map(p=>({partId:p.partId,edits:[]}))};
    return new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify(result)}}],
      usage:{prompt_tokens:100,completion_tokens:40}}));
  });
  assert.equal(calls,1);
  assert.equal(run.status,'completed');
  assert.equal(run.raw.length,16);
  assert.equal(run.segments.length,16);
});

test('multi-batch trial stops before sending',async()=>{
  const ctx=fixture();
  ctx.input.materialSegments[0].text='长'.repeat(4300);
  let sent=false;
  await assert.rejects(experiment(ctx,async()=>'test',true,()=>{sent=true;}),/范围或费用/);
  assert.equal(sent,false);
});
