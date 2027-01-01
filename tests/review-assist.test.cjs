const {test}=require('node:test');
const assert=require('node:assert/strict');
const assist=require('../desktop/review-assist.cjs');
const {createCloud}=require('../desktop/cloud.cjs');
function sample(){
  return {action:'proofread',assistVersion:1,materialId:'m',target:'l',name:'课',materialSegments:[],referenceEvidence:[],termMemory:[{before:'机动蛋白',after:'肌动蛋白',examples:[{text:'肌动蛋白聚合'}]}],
    assistTargets:[{id:'s',text:'机动蛋白',previous:'已知',following:'下一句',edits:[{id:'e',before:'机动蛋白',after:'肌动蛋白',sourceIds:[]}]}]};
}
test('second pass quotes only targets, includes memory, bills once and keeps duplicate votes manual',async()=>{
  let calls=0,finish;
  const request=async(method,p)=>{
    if(method==='settings.get')return {};
    if(method==='cloud.snapshot')return sample();
    if(method==='cloud.quote')return {id:'q'};
    if(method==='cloud.finish')finish=p;
    return {};
  };
  const cloud=createCloud({request,readKey:async()=>'test',fetchImpl:async(url,opts)=>{
    calls++;
    const body=JSON.parse(opts.body);
    assert.match(body.messages[1].content,/肌动蛋白聚合/);
    const v={editId:'e',decision:'accept'};
    return new Response(JSON.stringify({usage:{prompt_tokens:60,completion_tokens:30},choices:[{message:{content:JSON.stringify({decisions:[{segmentId:'s',edits:[v,v]}]})}}]}),{status:200});
  }});
  const q=await cloud.prepare({action:'proofread',assist:true});
  assert.equal(calls,0);assert.equal(q.sourceCount,1);assert.ok(q.reserved>0);
  await cloud.start(q.id);
  for(let i=0;i<100&&!finish;i++)await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(calls,1);assert.ok(finish.cost>0);assert.equal(finish.result.decisions[0].edits[0].decision,'manual');
});
test('long or invalid recording slices are never uploaded',async()=>{
  for(const range of [{start:4,end:3},{start:0,end:180},{start:-1,end:10}])await assert.rejects(assist.clip('not-used',range),/范围无效/);
});
test('single-issue independent review withholds the proposal and memory, compares exact answers locally',async()=>{
  const snap=sample(),s=snap.assistTargets[0],e=s.edits[0];
  snap.independentReview=1;
  Object.assign(s,{text:'😀微丝机动蛋白',currentStart:3,baseText:'旧锚点',audio:[{text:'重听文字',job_id:'私有编号'}]});
  Object.assign(e,{reason:'先前判断',citationTerm:'答案线索',suggestedAfter:'替代方案',sourceIds:['a']});
  snap.referenceEvidence=[{id:'a',materialId:'book',text:'微丝由肌动蛋白组成'}];
  const batches=assist.batches(snap),body=JSON.parse(batches[0].messages[1].content);
  assert.doesNotMatch(JSON.stringify(body.items),/肌动蛋白|先前判断|答案线索|替代方案|私有编号|旧锚点|sourceIds/);
  assert.equal(body.memory,undefined);
  assert.equal(body.items[0].start,3);
  assert.equal(body.items[0].before,'机动蛋白');
  assert.deepEqual(body.items[0].audio,['重听文字']);
  assert.equal(body.references[0].id,'a');
  async function reply(replacement,duplicate=false,finish_reason='stop'){
    const item={segmentId:s.id,editId:e.id,replacement,decision:'accept',reason:'复核',
      evidence:[{sourceId:'a',quote:'微丝由肌动蛋白组成'},{sourceId:'fake',quote:'无依据'}]};
    const content=JSON.stringify({decisions:duplicate?[item,item]:[item]});
    let finish;
    await assist.run({quote:{batches,cancelled:()=>false,config:{},model:'fixture'},usageCost:()=>0,
      json:async()=>({usage:{prompt_tokens:1,completion_tokens:1},choices:[{message:{content},finish_reason}]}),
      request:async(method,p)=>{if(method==='cloud.finish')finish=p;}});
    return finish.result.decisions[0].edits[0];
  }
  const accepted=await reply('肌动蛋白');
  assert.equal(accepted.decision,'accept');
  assert.equal(accepted.independentText,'肌动蛋白');
  assert.equal(accepted.evidence.length,1);
  assert.equal((await reply('肌动蛋白丝')).decision,'manual');
  assert.equal((await reply('肌动蛋白',true)).decision,'manual');
  assert.equal((await reply(null)).decision,'manual');
  assert.equal((await reply('null')).independentText,undefined);
  assert.equal((await reply('肌动蛋白',false,'length')).decision,'manual');
});
test('independent preview quotes without starting, and can retrieve an uncited term',async()=>{
  const snap=sample(),t=snap.assistTargets[0];
  snap.independentReview=1;
  t.currentStart=0;
  t.edits[0].citationTerm='肌动蛋白';
  snap.referenceEvidence=['book','slides'].map(id=>({id,materialId:id,text:'资料'.repeat(850)+'肌动蛋白组成微丝'}));
  const refs=assist.batches(snap)[0].references;
  assert.deepEqual(new Set(refs.filter(r=>r.text.includes('肌动蛋白')).map(r=>r.id)),new Set(['book','slides']));
  const cloud=createCloud({request:async(method,p)=>{
    if(method==='cloud.snapshot'){assert.equal(p.independentReview,true);return snap;}
    if(method==='cloud.quote')return {id:'q'};
    return {};
  },readKey:async()=>'test',fetchImpl:()=>assert.fail('preview must stay offline')});
  const q=await cloud.prepare({action:'proofread',assist:true,independentReview:true});
  assert.match(q.name,/单疑点独立复核/);
  assert.match(q.warning,/初校答案和个人记忆不发送/);
  assert.equal(q.sourceCount,1);
  assert.ok(q.reserved>0);
});
test('a long course is split into modest batches without losing a segment',()=>{
  const snap=sample();snap.assistTargets=Array.from({length:31},(_,i)=>({...snap.assistTargets[0],id:String(i)}));
  const batches=assist.batches(snap);
  assert.equal(batches.length,3);assert.deepEqual(batches.flatMap(b=>b.items),snap.assistTargets);
});
test('term retrieval finds the changed word across materials and excludes disallowed sources',()=>{
  const snap=sample();
  Object.assign(snap.assistTargets[0].edits[0],{after:'因为在突触前细胞呢',citationTerm:'突触',sourceIds:['a','b']});
  snap.referenceEvidence=[
    {id:'a',materialId:'book',text:'化学突触'},
    {id:'b',materialId:'book',text:'刺激突触前膜'},
    {id:'c',materialId:'slides',text:'突触信号传递'},
    {id:'d',materialId:'other',text:'突触前细胞',useTerms:false},
    {id:'f',materialId:'other',text:'突触前细胞',role:'ignore'},
  ];
  const [batch]=assist.batches(snap);
  const refs=JSON.parse(batch.messages[1].content).references;
  assert.deepEqual(refs.slice(0,2).map(r=>r.id),['b','c']);
  assert.ok(refs.every(r=>!['d','f'].includes(r.id)));
});
test('local suggestions bring the allowed definition into a crowded batch, never a deselected page',()=>{
  const snap=sample(),span=snap.assistTargets[0];
  span.text='微丝提供一个总和';
  span.edits=[{id:'e',before:'总和',after:'总和',suggestedAfter:'种核',reason:'本地资料核对：旧页',localSeedSources:['a','b','c','d']}];
  const page={materialId:'book',text:'背景'.repeat(596)+'低聚物 (种核); 限速步骤'};
  snap.referenceEvidence=[...Array.from({length:12},(_,i)=>({id:String(i),text:span.text})),
    {...page,id:'a'},{...page,id:'b',useTerms:false},{...page,id:'c',role:'ignore'},{...page,id:'d'}];
  snap.referenceUsedIds=snap.referenceEvidence.map(r=>r.id).filter(id=>id!=='d');
  const payload=()=>JSON.parse(assist.batches(snap)[0].messages[1].content);
  const {references,items}=payload();
  assert.ok(references.some(r=>r.id==='a'&&r.materialId==='book'&&r.text.includes('低聚物 (种核)')));
  assert.deepEqual(items[0].edits[0].localSeedSources,['a']);
  assert.ok(!references.some(r=>['b','c','d'].includes(r.id)));
  snap.referenceUsedIds=[];
  assert.doesNotMatch(JSON.stringify(payload()),/旧页|种核/);
  assert.equal(span.edits[0].suggestedAfter,'种核');
});
test('only quotes actually supplied to this batch are retained',async()=>{
  const snap=sample();
  snap.referenceEvidence=[{id:'a',materialId:'book',text:'肌动蛋白'}];
  snap.assistTargets[0].edits[0].sourceIds=['a'];
  const quote={batches:assist.batches(snap),cancelled:()=>false,config:{},model:'fixture'};
  const evidence=[{sourceId:'a',quote:'肌动蛋白'},{sourceId:'b',quote:'肌动蛋白'},{sourceId:'a',quote:'肌动蛋白单体'}];
  const content=JSON.stringify({decisions:[{segmentId:'s',edits:[{editId:'e',decision:'accept',evidence}]}]});
  let finish;
  await assist.run({quote,usageCost:()=>0,json:async()=>({usage:{prompt_tokens:0,completion_tokens:0},choices:[{message:{content}}]}),
    request:async(method,p)=>{if(method==='cloud.finish')finish=p;}});
  assert.deepEqual(finish.result.decisions[0].edits[0].evidence,[evidence[0]]);
});
test('omit duplicate originals only in the outbound message and preserve distinct anchors',()=>{
  const snap=sample(),span=snap.assistTargets[0];
  span.baseText=span.text;
  snap.assistTargets.push({...span,id:'s2',baseText:'原始文本'});
  const [batch]=assist.batches(snap);
  const {items}=JSON.parse(batch.messages[1].content);
  assert.equal(items[0].baseText,undefined);
  assert.equal(items[0].text,span.text);
  assert.equal(items[1].baseText,'原始文本');
  assert.equal(batch.items[0].baseText,span.text);
});
