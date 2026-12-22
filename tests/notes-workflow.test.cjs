const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {createInterface}=require('node:readline');
const {createNoteWorkflow}=require('../desktop/note-workflow.cjs');
const {createCloud}=require('../desktop/cloud.cjs');

async function fixture(t){
  const parent=path.resolve(__dirname,'../.test-artifacts');
  const root=fs.mkdtempSync(path.join(parent,'notes-interface-'));
  const child=spawn(path.resolve(__dirname,'../.venv/Scripts/python.exe'),[path.resolve(__dirname,'../worker/main.py'),'--data-dir',path.join(root,'library')],{windowsHide:true,env:{...process.env,PYTHONUTF8:'1'},stdio:['pipe','pipe','pipe']});
  let id=0;const pending=new Map();
  createInterface({input:child.stdout}).on('line',line=>{const value=JSON.parse(line),p=pending.get(value.id);if(p){pending.delete(value.id);value.ok?p.resolve(value.result):p.reject(Error(value.error));}});
  const request=(method,params={})=>new Promise((resolve,reject)=>{const key=String(++id);pending.set(key,{resolve,reject});child.stdin.write(JSON.stringify({id:key,method,params})+'\n');});
  t.after(async()=>{child.kill();await new Promise(resolve=>child.exitCode!==null?resolve():child.once('exit',resolve));});
  const course=await request('course.create',{name:'真实任务接口测试'}),lesson=await request('lesson.create',{courseId:course.id,title:'课堂生成'});
  const filename=path.join(root,'lecture.txt');fs.writeFileSync(filename,'课堂中的细胞膜结构与运输机制。');
  const data=await request('material.import',{lessonId:lesson.id,path:filename}),source=data.materials[0].segments[0];await request('segment.confirm',{segmentId:source.id,expectedVersion:source.version});
  let calls=0;
  const cloud={
    prepare:async p=>{const snap=await request('cloud.snapshot',p);const quote=await request('cloud.quote',{snapshot:snap,model:'fixture',reserved:.1});return {...quote,snap};},
    start:async id=>{await request('cloud.claim',{id});calls++;const item=await request('cloud.internal',{id}),snap=JSON.parse(item.snapshot),sid=snap.evidence[0].id;await request('cloud.finish',{id,cost:.01,result:{blocks:[{title:'细胞膜',kind:'概念',text:'课堂中的细胞膜结构。',sourceIds:[sid]}],summary:[{title:'摘要',text:'复习膜的结构。',sourceIds:[sid]}]}});return {id};}
  };
  return {root,request,lesson,cloud,calls:()=>calls,workflow:createNoteWorkflow({request,cloud,readKey:async()=>'offline-fixture',sleep:()=>new Promise(r=>setTimeout(r,2))})};
}

test('all simultaneous lesson requests share one execution and automatically save through the real worker interface',async t=>{
  const h=await fixture(t);
  const launched=await Promise.all(Array.from({length:8},()=>h.workflow.request({lessonId:h.lesson.id})));
  assert.equal(new Set(launched.map(x=>x.task.id)).size,1);
  await h.workflow.idle();
  assert.equal(h.calls(),1);
  const data=await h.request('lesson.get',{lessonId:h.lesson.id});
  assert.equal(data.automaticNotes.state,'ready');assert.equal(data.blocks.length,1);
});

test('a user takes over a waiting background request using only currently processed sources',async t=>{
  const h=await fixture(t),file=path.join(h.root,'pending.txt');fs.writeFileSync(file,'尚未校对的参考资料。');await h.request('material.import',{lessonId:h.lesson.id,path:file});
  const waiting=await h.workflow.request({lessonId:h.lesson.id,trigger:'automatic'});assert.equal(waiting.task.state,'waiting');assert.equal(h.calls(),0);
  const immediate=await h.workflow.request({lessonId:h.lesson.id});await h.workflow.idle();assert.equal(immediate.task.id,waiting.task.id);assert.equal(h.calls(),1);
  const jobs=await h.request('cloud.list');assert.equal(jobs.length,1);assert.equal(jobs[0].sources.length,1);
});

test('a previewed quote can be started twice safely and saves itself once',async t=>{
  const h=await fixture(t);
  const preview=await h.workflow.request({lessonId:h.lesson.id,preview:true});assert(preview.quote);
  await Promise.all([h.workflow.start(preview.quote.id),h.workflow.start(preview.quote.id)]);
  await h.workflow.idle();
  const saved=await h.request('cloud.job',{id:preview.quote.id});assert.equal(saved.adopted,1);
  assert.equal((await h.request('lesson.get',{lessonId:h.lesson.id})).blocks.length,1);
  assert.equal((await h.request('notes.task',{taskId:preview.task.id})).state,'ready');assert.equal(h.calls(),1);
});

test('saving a key can continue an unsent request without losing or duplicating the task',async t=>{
  const h=await fixture(t);let key=null;
  const workflow=createNoteWorkflow({request:h.request,cloud:h.cloud,readKey:async()=>key});
  await assert.rejects(workflow.request({lessonId:h.lesson.id}),/保存百炼密钥/);
  const before=await h.request('notes.state',{lessonId:h.lesson.id});assert.equal(before.state,'blocked');assert.equal(h.calls(),0);
  key='offline-key';await workflow.recover();await workflow.idle();
  const after=await h.request('notes.state',{lessonId:h.lesson.id});assert.equal(after.id,before.id);assert.equal(after.state,'ready');assert.equal(h.calls(),1);
});

// The legacy multi-stage notes route and its frozen stage receipts were
// removed with the old workflow. New tasks use the single four-stage route.

test('a transient interrupted attempt automatically creates one new job and keeps the old uncertain charge',async t=>{
 const h=await fixture(t),normal=h.cloud.start;let failed=false;
 h.cloud.start=async id=>{if(!failed){failed=true;await h.request('cloud.claim',{id});await h.request('cloud.finish',{id,status:'unknown',cost:null,costUpperBound:.05,error:'网络响应中断',usage:{transientFailure:true}});return{id};}return normal(id);};
 await h.workflow.request({lessonId:h.lesson.id});await h.workflow.idle();
 const data=await h.request('lesson.get',{lessonId:h.lesson.id}),jobs=await h.request('cloud.list');assert.equal(data.automaticNotes.state,'ready');assert.equal(data.blocks.length,1);assert.equal(jobs.length,2);assert.equal(jobs.filter(j=>j.status==='unknown'&&j.cost===null).length,1);assert.equal(jobs.filter(j=>j.adopted).length,1);
 const complete=jobs.find(j=>j.adopted),snapshot=JSON.parse((await h.request('cloud.internal',{id:complete.id})).snapshot);assert.equal(snapshot.automaticRetry.attempt,1);
});
