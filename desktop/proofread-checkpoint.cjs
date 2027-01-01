const {createHash}=require('node:crypto');
const {isDeepStrictEqual}=require('node:util');
const {proofreadingBatches}=require('./proofread.cjs');

const MAX_PARTS=36;
function bounded(groups,limit=MAX_PARTS){
  return groups.flatMap(({parts})=>{
    const result=[];
    for(let i=0;i<parts.length;i+=limit)result.push({parts:parts.slice(i,i+limit)});
    return result;
  });
}
function fingerprint(snap,model,batches){
  return createHash('sha256').update(JSON.stringify([
    model,snap.providerHost,snap.onlineVerification,snap.target,snap.materialId,
    snap.materialSegments,snap.referenceEvidence,batches.map(b=>b.messages)
  ])).digest('hex');
}
function manualEdit(part,blocked){
  const before=Array.from(part.text).slice(0,120).join('');
  return {start:part.offset,end:part.offset+Array.from(before).length,before,after:before,
    kind:'待确认',confidence:'需确认',sourceIds:[],reason:blocked?
      '本批未通过百炼内容检查，原文保留，请人工核对。本批不会自动重发。':
      '本批校对结果未完整返回，原文保留。可在处理记录中补校缺失片段。'};
}
const incomplete=e=>e.reason?.startsWith('本批校对结果未完整返回');
const blocked=e=>e.reason?.startsWith('本批未通过百炼内容检查');
function coverage(organized){
  const missing=[],manual=[];
  for(const [id,edits] of organized){
    if(edits.some(blocked))manual.push(id);
    else if(edits.some(incomplete))missing.push(id);
  }
  return {missing,manual};
}

// Old checkpoints store all segment rows (even untouched ones), and prove
// coverage only for a contiguous prefix. Reconstruct that exact historical
// grouping before capping unsent work. Never infer success from an empty row.
function legacyCoverage(saved,last,previous,snap,model,raw){
  const original=proofreadingBatches(raw,snap);
  let groups=original,count=saved.completedBatches;
  if(saved.fingerprint){
    if(saved.fingerprint!==fingerprint(snap,model,original))return;
    if(saved.recovery){
      const {after,hash}=saved.recovery;
      if(!Number.isInteger(after)||after<1||after>=groups.length||after>=count)return;
      groups=groups.slice(0,after).concat(proofreadingBatches(bounded(groups.slice(after)),snap));
      if(createHash('sha256').update(JSON.stringify(groups.map(b=>b.messages))).digest('hex')!==hash)return;
    }
  }else{
    const skipped=saved.usage?.skippedBatches;
    if(last.status!=='completed'||!Number.isInteger(skipped)||skipped<1||
       count!==groups.length||snap.onlineVerification||!snap.handsFree)return;
    if(!['providerHost','target','materialId','handsFree','onlineVerification','materialSegments','referenceEvidence']
      .every(k=>isDeepStrictEqual(previous[k],snap[k])))return;
    count-=skipped;
    const seen=new Set(),rows=new Map(saved.segments.map(s=>[s.segmentId,s]));
    for(const [i,batch] of groups.entries())for(const part of batch.parts){
      const row=rows.get(part.segmentId);
      if(!row||seen.has(part.segmentId)||!Array.isArray(row.edits))return;
      seen.add(part.segmentId);
      const placeholder=e=>e.reason?.startsWith('本批请求未完整返回，原文保留');
      if(i<count?row.edits.some(placeholder):row.edits.length!==1||!placeholder(row.edits[0]))return;
    }
  }
  if(saved.totalBatches!==groups.length||!Number.isInteger(count)||count<1||count>groups.length)return;
  return {groups,done:groups.slice(0,count).flatMap(g=>g.parts.map(p=>p.partId))};
}
async function proofreadPrefix(request,snap,model,batches,raw){
  const hash=fingerprint(snap,model,batches);
  snap.proofreadFingerprint=hash;
  snap.proofreadPlanVersion=2;
  const history=await request('cloud.list',{target:snap.target,action:'proofread',light:true});
  let last=history.find(j=>j.materialId===snap.materialId&&j.status!=='quoted');
  const visited=new Set();
  while(last&&!visited.has(last.id)){
    if(!['paused','unknown','failed','completed'].includes(last.status))return;
    visited.add(last.id);
    const item=await request('cloud.internal',{id:last.id});
    const previous=JSON.parse(item.snapshot),usage=JSON.parse(item.usage||'{}');
    if(previous.assistVersion){
      last=history.find(j=>j.materialId===snap.materialId&&!visited.has(j.id)&&j.status!=='quoted');
      continue;
    }
    if(last.adopted||last.model!==model){
      if(usage.manualCount||usage.providerCode==='data_inspection_failed')
        throw new Error('上次有内容检查未通过的片段，请先人工核对，不重复发送。');
      return;
    }
    const saved=await request('cloud.partial',{id:last.id});
    const inspection=usage.providerCode==='data_inspection_failed';
    if(!saved){
      if(inspection)throw new Error('上次预校对未通过百炼内容检查，请人工核对，不重复发送。');
      if(last.status==='completed'||previous.proofreadFingerprint!==hash||!previous.proofreadResume)return;
      last=history.find(j=>j.id===previous.proofreadResume.jobId&&j.materialId===snap.materialId);
      continue;
    }
    const resume=restore(saved,last,previous,usage,snap,model,batches,raw);
    if(!resume&&(inspection||saved.manual?.length||usage.manualCount))throw new Error('无法安全定位被拦截的批次，请人工核对，不重复发送。');
    return resume;
  }
}
function restore(saved,last,previous,usage,snap,model,batches,raw){
  if(!Array.isArray(saved.segments))return;
  const byId=new Map(saved.segments.map(s=>[s.segmentId,s]));
  if(byId.size!==saved.segments.length)return;
  const current=Array.isArray(saved.handled);
  const state=current?(saved.fingerprint===snap.proofreadFingerprint?{groups:batches,done:saved.handled}:null)
    :legacyCoverage(saved,last,previous,snap,model,raw);
  if(!state)return;
  const done=new Set(state.done),edits=new Map(),retained=[],needed=[];
  const denied=usage.providerCode==='data_inspection_failed'&&!current?state.groups[usage.failedBatch-1]:null;
  if(usage.providerCode==='data_inspection_failed'&&!current&&(!denied||usage.failedBatch!==saved.completedBatches+1))return;
  const skip=new Set(denied?.parts.map(p=>p.partId));
  let missing=0;
  for(const batch of state.groups){
    const ready=[],todo=[];
    for(const p of batch.parts){
      const row=byId.get(p.segmentId);
      if(!row||row.page!==p.page||!Array.isArray(row.edits))return;
      const end=p.offset+Array.from(p.text).length;
      const list=row.edits.filter(e=>e.start>=p.offset&&e.start<end);
      if(list.some(e=>e.end>end||Array.from(p.text).slice(e.start-p.offset,e.end-p.offset).join('')!==e.before))return;
      if(skip.has(p.partId))edits.set(p.partId,[manualEdit(p,true)]);
      else if(done.has(p.partId)&&!list.some(incomplete))edits.set(p.partId,list);
      else {todo.push(p);if(list.some(incomplete))missing++;}
      if(edits.has(p.partId))ready.push(p);
    }
    if(ready.length)retained.push({parts:ready,referenceIds:previous.referenceUsedIds||batch.referenceIds});
    if(todo.length)needed.push({parts:todo});
  }
  const manual=coverage(edits).manual.length;
  if(!needed.length){
    if(manual)throw new Error('剩余片段未通过百炼内容检查，请人工核对，不重复发送。');
    if(last.status==='completed')return;
  }
  if(last.status==='completed'&&!missing&&!saved.usage?.skippedBatches)return;
  snap.proofreadResume={jobId:last.id,count:retained.length};
  const plan=retained.concat(proofreadingBatches(bounded(needed,missing?12:MAX_PARTS),snap));
  return {count:retained.length,edits,plan,order:batches,manual,sources:saved.verificationSources||[]};
}
module.exports={proofreadPrefix,bounded,manualEdit,coverage};
