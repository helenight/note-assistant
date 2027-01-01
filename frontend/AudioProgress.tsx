import { useEffect, useRef, useState } from 'react';
import type { CloudJob, Material } from './types';

export function proofGaps(job:CloudJob){
  if(job.action!=='proofread')return {total:0,manual:0,missing:0};
  const manual=job.result?.manualCount??job.usage?.manualCount??0;
  // 2.4.6 retained missing rows as anchored review notices, without counts.
  const missing=job.result?.missingCount??job.usage?.missingCount??
    (job.result?.segments??[]).reduce((sum,row)=>sum+((row as {edits?:{reason?:string}[]}).edits??[])
      .filter(e=>e.reason?.startsWith('本批校对结果未完整返回')).length,0);
  return {total:manual+missing,manual,missing};
}

const audioSteps=[{id:'upload',label:'上传录音'},{id:'submit',label:'提交任务'},{id:'transcribe',label:'云端转写'},{id:'save',label:'保存草稿'}];
const aiSteps=[{id:'prepare',label:'准备资料'},{id:'generate',label:'云端处理'},{id:'validate',label:'核验结果'},{id:'save',label:'保存草稿'}];
export function AudioProgress({job}:{job:CloudJob}){return job.action==='audio'?<CloudProgress job={job}/>:null;}
export function CloudProgress({job,compact=false}:{job:CloudJob;compact?:boolean}){
  const [now,setNow]=useState(Date.now());
  useEffect(()=>{setNow(Date.now());if(job.status!=='running')return;const timer=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(timer);},[job.id,job.status]);
  const isAudio=job.action==='audio',steps=isAudio?audioSteps:aiSteps;
  const complete=job.status==='completed';
  const index=complete?4:Math.max(0,steps.findIndex(step=>step.id===job.progress?.stage));
  const running=job.status==='running';
  const elapsed=Math.max(0,Math.floor(((running?now:Date.parse(job.progress?.updatedAt||job.created))-Date.parse(job.progress?.startedAt||job.created))/1000));
  const time=elapsed>=3600?`${Math.floor(elapsed/3600)}小时 ${Math.floor(elapsed/60)%60}分`:`${Math.floor(elapsed/60)}分 ${elapsed%60}秒`;
  const partial=proofGaps(job).total;
  const current=complete&&partial?'部分校对 · '+partial+' 个片段待处理':complete?(isAudio?'转写草稿已保存':'AI 草稿已保存'):job.progress?.message||'正在准备 AI 任务';
  const showBatches=!partial&&(job.progress?.totalBatches||0)>1 && !(job.action==='notes' && current.startsWith('正在整理讲稿'));
  if(compact)return <section className="compact-progress" aria-label={isAudio?'录音转写进度':'AI 处理进度'}><div className="compact-stage-track" role="progressbar" aria-label={isAudio?'录音处理阶段':'AI 处理阶段'} aria-valuemin={0} aria-valuemax={4} aria-valuenow={index} aria-valuetext={current}>{steps.map((step,i)=><i key={step.id} className={i<index?'done':i===index&&running?'current':''} title={step.label}/>)}</div><span className="compact-progress-message" title={current}>{current}{showBatches&&` · ${job.progress?.completedBatches||0}/${job.progress!.totalBatches} 批`}</span><span className="compact-elapsed">{time}</span></section>;
  return <section className="audio-progress" aria-label={isAudio?'录音转写进度':'AI 处理进度'}>
    <div className="audio-progress-heading"><strong>{complete?'4 个阶段已完成':`阶段 ${index+1} / 4`}</strong><span>{current}</span></div>
    <div className="audio-stage-track" role="progressbar" aria-label={isAudio?'录音处理阶段':'AI 处理阶段'} aria-valuemin={0} aria-valuemax={4} aria-valuenow={index} aria-valuetext={complete?current:`第 ${index+1} 阶段，共 4 个阶段：${current}；云端未提供准确百分比`}>
      {steps.map((step,i)=><div key={step.id} className={'audio-stage '+(i<index?'done':i===index?'current':'')+(running&&i===index?' waiting':'')}><i/><span>{i<index?'✓ ':''}{step.label}</span></div>)}
    </div>
    {!isAudio&&showBatches&&<div className="ai-batch-progress"><progress aria-label="已完成批次" max={job.progress!.totalBatches} value={job.progress?.completedBatches||0}/><span>已完成 {job.progress?.completedBatches||0} / {job.progress!.totalBatches} 批结果核验</span></div>}
    <div className="audio-progress-meta"><span>自首次开始已过 {time}</span>{job.progress?.lastCheckedAt&&<span>上次查询 {new Date(job.progress.lastCheckedAt).toLocaleTimeString('zh-CN')}</span>}</div>
    <p className="modal-hint">显示处理阶段{!isAudio&&showBatches?'和实际完成批数':''}；云端{isAudio?'转写':'生成'}期间不提供准确百分比。{job.status==='paused'?(job.action==='proofread'?'校对已暂停。重新发起时，资料和设置一致的已完成批次可复用。':'等待继续查询，已有任务不会重新提交。'):running?'仍在处理时会持续查询任务状态。':''}</p>
  </section>;
}

export function AudioTaskStatus({material,onShow,onError}:{material:Material;onShow:(job:CloudJob)=>Promise<void>;onError:(error:unknown)=>void}){
  const [job,setJob]=useState<CloudJob|null>(null);
  const callbacks=useRef({onShow,onError});callbacks.current={onShow,onError};
  useEffect(()=>{
    let cancelled=false,pending=false;
    setJob(null);
    async function load(){if(pending)return;pending=true;try{const list=await window.noteAssistant.request<CloudJob[]>('cloud.list',{target:material.lesson_id,light:true});if(!cancelled)setJob(list.find(item=>item.action==='audio'&&item.materialId===material.id)||null);}catch(error){if(!cancelled)callbacks.current.onError(error);}finally{pending=false;}}
    void load();const timer=setInterval(()=>void load(),2000);
    return()=>{cancelled=true;clearInterval(timer);};
  },[material.id]);
  if(!job||job.adopted||job.status==='running')return null;
  return <div className="audio-task-status compact-task-row"><CloudProgress job={job} compact/><button className="small" onClick={()=>void callbacks.current.onShow(job).catch(callbacks.current.onError)}>{job.status==='completed'?'查看转写草稿':'查看转写任务'}</button></div>;
}
