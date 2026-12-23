const {createHash}=require('node:crypto');
const {isDeepStrictEqual}=require('node:util');
const {proofreadingBatches}=require('./proofread.cjs');

// A short ASR line still costs a full JSON object in the response. When
// resuming, cap the remaining work by part count as well as input length.
function recoveryPlan(batches,after,snap){
  const tail=[];
  for(const batch of batches.slice(after)){
    for(let i=0;i<batch.parts.length;i+=36)tail.push({parts:batch.parts.slice(i,i+36)});
  }
  const plan=batches.slice(0,after).concat(proofreadingBatches(tail,snap));
  const hash=createHash('sha256').update(JSON.stringify(plan.map(b=>b.messages))).digest('hex');
  return {plan,hash};
}

// The worker stores edits with absolute segment offsets. Only restore a whole
// verified prefix of the same request, never guesses based on empty edits.
async function proofreadPrefix(request,snap,model,batches){
  const fingerprint=createHash('sha256').update(JSON.stringify([
    model,snap.providerHost,snap.onlineVerification,snap.target,snap.materialId,
    snap.materialSegments,snap.referenceEvidence,batches.map(b=>b.messages)
  ])).digest('hex');
  snap.proofreadFingerprint=fingerprint;
  const history=await request('cloud.list',{target:snap.target,action:'proofread',light:true});
  let last=history.find(j=>j.materialId===snap.materialId),saved;
  // A retry can fail before its first new checkpoint. Follow only its explicit
  // parent, never another unrelated run for this material.
  const visited=new Set();
  while(last&&!visited.has(last.id)){
    if(last.adopted||last.model!==model||!['paused','unknown','failed','completed'].includes(last.status))return;
    visited.add(last.id);
    saved=await request('cloud.partial',{id:last.id});
    if(saved)break;
    if(last.status==='completed')return;
    const old=JSON.parse((await request('cloud.internal',{id:last.id})).snapshot);
    if(old.proofreadFingerprint!==fingerprint||!old.proofreadResume)return;
    last=history.find(j=>j.id===old.proofreadResume.jobId&&j.materialId===snap.materialId);
  }
  if(!saved||!Array.isArray(saved.segments))return;
  let plan=batches;
  if(saved.recovery){
    const {after,hash}=saved.recovery;
    if(!saved.fingerprint||!Number.isInteger(after)||after<1||after>=batches.length||after>=saved.completedBatches)return;
    const rebuilt=recoveryPlan(batches,after,snap);
    if(rebuilt.hash!==hash)return;
    plan=rebuilt.plan;
  }
  if(saved.totalBatches!==plan.length)return;
  const byId=new Map(saved.segments.map(s=>[s.segmentId,s]));
  if(byId.size!==saved.segments.length)return;
  let count=saved.completedBatches;
  if(saved.fingerprint){
    if(saved.fingerprint!==fingerprint||last.status==='completed')return;
  }else{
    // v2.4.2 recorded transport failures as synthetic edits and kept counting.
    // Import only a provably contiguous suffix of skipped, unsplit segments.
    const skipped=saved.usage?.skippedBatches;
    if(last.status!=='completed'||!Number.isInteger(skipped)||skipped<1||
       count!==batches.length||snap.onlineVerification||!snap.handsFree)return;
    const previous=JSON.parse((await request('cloud.internal',{id:last.id})).snapshot);
    if(!['providerHost','target','materialId','handsFree','onlineVerification','materialSegments','referenceEvidence']
      .every(k=>isDeepStrictEqual(previous[k],snap[k])))return;
    count-=skipped;
    const seen=new Set();
    for(const [i,batch] of batches.entries())for(const part of batch.parts){
      const row=byId.get(part.segmentId);
      if(!row||seen.has(part.segmentId)||!Array.isArray(row.edits))return;
      seen.add(part.segmentId);
      const placeholder=e=>e.reason?.startsWith('本批请求未完整返回，原文保留');
      if(i<count?row.edits.some(placeholder):row.edits.length!==1||!placeholder(row.edits[0]))return;
    }
  }
  if(!Number.isInteger(count)||count<=0||count>plan.length)return;
  const edits=new Map(),seen=new Set();
  for(const batch of plan.slice(0,count))for(const part of batch.parts){
    const row=byId.get(part.segmentId);
    if(!row||row.page!==part.page||!Array.isArray(row.edits))return;
    // A long segment may span batches. Restore its aggregated edits once.
    edits.set(part.partId,seen.has(part.segmentId)?[]:row.edits);
    seen.add(part.segmentId);
  }
  snap.proofreadResume={jobId:last.id,count};
  let recovery=saved.recovery;
  if(!recovery&&plan.slice(count).some(b=>b.parts.length>36)){
    const rebuilt=recoveryPlan(batches,count,snap);
    plan=rebuilt.plan;
    recovery={after:count,hash:rebuilt.hash};
  }
  return {count,edits,plan,recovery,sources:saved.verificationSources||[],warnings:saved.normalizationWarnings||[]};
}
module.exports={proofreadPrefix};
