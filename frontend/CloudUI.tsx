import {BillingSummary} from "./BillingSummary";
import {formatTime} from './TimeLabel';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { X, Check } from 'lucide-react';
import type { Budget, CloudJob, CloudQuote, Course } from './types';
import { CloudProgress, proofGaps } from './AudioProgress';
import {ProofPreview} from './ProofreadUI';
import {useDialogFocus} from './UI';
import {FormattedText} from './MathUI';
const api=window.noteAssistant;
export const actionNames:Record<string,string>={test:'连接测试',image:'图片识别',audio:'录音转写',organize:'AI 初步分点整理',proofread:'AI 文字预校对',notes:'详细笔记与摘要',summary:'复习摘要',map:'课程知识导图',quiz:'复习测试',grade:'主观题批改',assignments:'老师作业提取',focus:'录音重点建议'};
const states:Record<string,string>={running:'处理中',completed:'已完成',failed:'处理失败',unknown:'费用待核对',paused:'等待继续查询'};
const jobStatus=(job:CloudJob)=>job.action==='proofread'&&job.status==='paused'?'部分完成 · 校对暂停':states[job.status];
function statusLabel(job:CloudJob){
  const gaps=proofGaps(job);
  if(gaps.total)return '部分校对 · '+gaps.total+' 个片段待处理';
  if(job.status==='completed'&&job.result?.quality?.outputIncomplete)return job.adopted?'已保存 · 核验未完成':'已生成 · 待采用';
  return job.status==='completed'&&!job.adopted?'已完成 · 待采用':jobStatus(job);
}
function RepairProof({job,onRepair,working}:{job:CloudJob;onRepair:()=>void;working:boolean}){
  if(job.action!=='proofread')return null;
  const {total,missing,manual}=proofGaps(job);
  const paused=job.status==='paused';
  if(!paused&&!total)return null;
  return <div className="warning">
    {missing>0&&<p>{missing} 个片段未完整返回，已保留原文。补校只发送缺失部分。</p>}
    {manual>0&&<p>{manual} 个片段未通过百炼内容检查，请人工核对，不会自动重发。</p>}
    {!job.adopted&&!job.stale&&(missing>0||paused)&&<button className="small" disabled={working} onClick={onRepair}>
      {paused?'继续未处理的片段':'只补校缺失片段'} · 预览费用
    </button>}
  </div>;
}
const money=(value:number)=>value.toFixed(4);

function Dialog({title,children,onClose}:{title:string;children:ReactNode;onClose:()=>void}){
  const panel=useDialogFocus(onClose);
  return <div className="modal-backdrop cloud-backdrop"><section ref={panel} className="modal cloud-dialog" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}><div className="modal-header"><h2>{title}</h2><button className="quiet icon-button" aria-label="关闭云端窗口" onClick={onClose}><X size={18}/></button></div>{children}</section></div>;
}
export function SourceNames({ids,job}:{ids:string[];job:CloudJob}){
  return <p className="ai-sources">出处：{ids.map(id=>job.sources.find(s=>s.id===id)?.location||'出处需重新确认').join('；')}</p>;
}
function UsageDetails({job}:{job:CloudJob}){
  const usage=job.usage;if(!usage)return null;
  const blocks=job.result?.quality?.blockIncremental;
  return <details><summary>本次用量明细</summary><p className="modal-hint">输入 {usage.prompt_tokens?.toLocaleString('zh-CN')??'未回报'} token · 输出 {usage.completion_tokens?.toLocaleString('zh-CN')??'未回报'} token{usage.cached_tokens!=null&&` · 输入中缓存命中 ${usage.cached_tokens.toLocaleString('zh-CN')}`}{!!usage.reusedSourceBatches&&` · 本地复用 ${usage.reusedSourceBatches} 个阶段（未再次调用）`}{!!usage.unreportedBatches&&` · ${usage.unreportedBatches} 批用量未回报`}{usage.seconds!=null&&` · 语音计费时长 ${usage.seconds} 秒`}</p>{blocks&&<p className="modal-hint">块级复用：沿用 {blocks.reusedBlocks||0} 块（{blocks.reusedCards||0} 张卡），重写 {blocks.regeneratedBlocks||0} 块；保护人工块 {blocks.protectedManualBlocks||0} 块{!!blocks.manualBlockConflicts?.length&&`，${blocks.manualBlockConflicts.length} 个主题因人工修改保留旧卡`}。</p>}<p className="modal-hint">缓存命中仍属于输入统计；本地复用不重复计入本次用量。费用按本机标准价估算，实际扣费以阿里云账单为准。</p></details>;
}
function ProfessionalChecks({job}:{job:CloudJob}){
  const record=job.result?.professionalVerification;if(!record)return null;
  return <details className="professional-verification-record"><summary>专业疑点自动核验：已修正 {record.corrected} 处 · 原文正确 {record.retained} 处{record.remaining>0?` · 保留局部疑点 ${record.remaining} 处`:''}</summary><p className="modal-hint">{record.status==='disabled'?'本轮已关闭联网核验，专业疑点原文保留。':record.status==='not-needed'?'本轮没有检出需要额外联网核验的专业疑点。':'仅核对课堂已有断言，依据不足的内容保留局部说明，不需要逐项确认，不影响笔记保存。'}</p>{record.items.map((item,i)=><section className="proofread-item" key={i}><strong>{item.decision==='retain'?'已核实原文正确，撤销疑点':'已自动作最小修正'}</strong><p className="preserve-text">{item.decision==='correct'?<><del><FormattedText text={item.before}/></del><br/><mark><strong><FormattedText text={item.after}/></strong></mark></>:<FormattedText text={item.after}/>}</p><p>{item.reason.replace(/\bpendingExisting\s*=\s*(?:true|false)\s*[，,；;]?/g,'')}</p>{!!item.clearedPending?.length&&<p className="muted">同一问题的旧疑点提示已同步撤销。</p>}{item.webSources.map(source=><p key={source.url}><button className="quiet" onClick={()=>void api.request('cloud.open_source',{jobId:job.id,url:source.url}).catch(()=>{})}>{source.title}</button></p>)}</section>)}{!!record.failures?.length&&<details><summary>局部疑点未解决的原因（{record.failures.length}）</summary>{record.failures.map((failure,i)=><p key={i}>{failure.reason}</p>)}</details>}</details>;
}
function MajorityChecks({job}:{job:CloudJob}){
  const reviews=(job.result?.quality?.unitReviews||job.candidate?.quality?.unitReviews||[]).filter(r=>r.checked&&r.majority?.overrides.length);
  if(!reviews.length)return null;
  return <details><summary>多数核验通过：{reviews.reduce((n,r)=>n+(r.majority?.overrides.length||0),0)} 项</summary><p className="modal-hint">同一正文和资料版本的有效判断支持严格过半；原始判断与少数意见已保留，没有为凑票增加请求。</p>{reviews.map((r,i)=><section key={i}>{r.majority?.overrides.map((d,j)=><p key={j}>支持 {d.support} / {d.total} 份有效回执，存疑 {d.uncertain} 份，已按多数通过。</p>)}{r.majority?.minorityBlockers?.map((b,j)=><p className="muted" key={j}>保留的少数意见：{b.reason}</p>)}</section>)}</details>;
}
import {AssistPreview} from './ReviewAssist';
function Preview({job}:{job:CloudJob}){
  if(!job.result&&job.candidate){const c=job.candidate;return <div className="review-blocked-candidate"><MajorityChecks job={job}/><p className="warning">候选稿已保留，审校尚未通过。下列内容供查看，尚未作为最终笔记采用，也不会自动追加收费核验。</p>{c.quality?.unitReviews?.filter(r=>!['passed','passed-majority'].includes(r.reviewState?.code||'')).map((r,i)=><details key={i}><summary>{r.reviewState?.code==='unlocalized-global-conflict'?'模型整卡结论与逐项结果不一致，未定位具体冲突':'待解决的审校问题'}</summary>{r.reviewState?.reasons?.map((reason,j)=><p key={j}>{reason}</p>)}{r.reviewState?.blockers?.map((b,j)=><p key={j}>{b.reason}</p>)}</details>)}{c.blocks.map((b,i)=><section className="ai-preview-item" key={i}><h3>{b.title}</h3><p className="preserve-text"><FormattedText text={b.text}/></p></section>)}<details><summary>与当前候选稿同步的摘要（未核实卡片不提取确定结论）</summary>{c.summary.map((s,i)=><section key={i}><h4>{s.title}</h4><p className="preserve-text"><FormattedText text={s.text}/></p></section>)}</details></div>;}
  if(!job.result)return null;
  if(job.assistVersion)return <AssistPreview plan={job.result as unknown as Parameters<typeof AssistPreview>[0]['plan']}/>;
  if(job.reviewClip)return <section><h3>{job.reviewClip.page} · 局部重听</h3><p>仅用作复核依据，不替换整课转写。</p>{job.result.segments?.map((s,i)=><p key={i}>{s.text}</p>)}</section>;
  if(job.action==='proofread')return <ProofPreview job={job}/>;
  if(job.action==='test')return <p>百炼已返回有效响应，文字接口可以使用。图片和录音权限需要分别通过实际处理验证。</p>;
  if(job.action==='quiz')return <p>已生成 {job.result.questions?.length} 道题。采用后在复习测试页作答。</p>;
  if(job.action==='grade')return <div>{job.result.points?.map((point,i)=><p key={i}>得分点 {i+1}：{point.earned} / 1<br/>{point.reason}</p>)}<p>{job.result.feedback}</p></div>;
  if(job.result.segments)return <div>{job.result.segments.map((span,i)=><section className="ai-preview-item" key={i}><h3>{span.page}</h3><p className="preserve-text"><FormattedText text={span.text}/></p></section>)}</div>;
  const items=job.result.blocks||job.result.summary||job.result.nodes||job.result.assignments||job.result.focus||[];
  return <div><MajorityChecks job={job}/><ProfessionalChecks job={job}/>{job.result.quality?.outputIncomplete&&!job.result.warnings?.length&&<p className="warning">笔记已生成，部分检查尚未完成。可以继续阅读和编辑。</p>}{job.result.warnings?.map((warning,i)=><p className="warning" key={i}>{warning}</p>)}{!items.length&&<p>资料中没有找到可确认的作业或重点线索。结果为空，不会添加记录。</p>}{items.map((item,i)=><section className="ai-preview-item" key={i}><h3>{item.title}</h3><p className="preserve-text"><FormattedText text={item.text}/></p>{item.quote&&<blockquote>老师原话：{item.quote}</blockquote>}{item.detail&&<p className="preserve-text">{item.detail}</p>}<SourceNames ids={item.sourceIds} job={job}/></section>)}{job.action==='focus'&&<p className="modal-hint">已定位 {job.result.highlights?.length||0} 处卡片文字。采用后只添加蓝色高亮，不新增、不修改卡片正文；老师原话和判断理由只在本次预览中显示。</p>}{job.result.blocks&&job.result.summary&&<p className="muted">另含 {job.result.summary.length} 条复习摘要，采用后可在摘要页查看。</p>}</div>;
}
export function useCloud({flush,refresh,onError}:{flush:()=>Promise<boolean>;refresh:(job:CloudJob)=>Promise<void>;onError:(value:unknown)=>void}){
  const [quote,setQuote]=useState<CloudQuote|null>(null),[job,setJob]=useState<CloudJob|null>(null);
  const [open,setOpen]=useState(false),[working,setWorking]=useState(false);
  const callbacks=useRef({flush,refresh,onError});callbacks.current={flush,refresh,onError};
  useEffect(()=>{
    if(job?.status!=='running')return;
    let cancelled=false,busy=false;
    // Status polling never needs the large snapshot/result columns. Fetch the
    // full record once the job settles, when the preview actually needs it.
    const timer=setInterval(async()=>{
      if(cancelled||busy)return;busy=true;
      try{
        const value=await api.request<CloudJob>('cloud.job',{id:job.id,light:true});
        if(cancelled)return;
        if(value.status==='running')setJob(current=>current?{...current,...value,result:current.result,candidate:current.candidate,sources:current.sources,responses:current.responses}:value);
        else{const full=await api.request<CloudJob>('cloud.job',{id:job.id});if(!cancelled)setJob(full);}
      }catch(value){if(!cancelled)callbacks.current.onError(value);}
      finally{busy=false;}
    },2000);
    return()=>{cancelled=true;clearInterval(timer);};
  },[job?.id,job?.status]);
  async function launch(params:Record<string,unknown>){
    if(!await callbacks.current.flush())return;
    setWorking(true);
    try{if(params.action==='notes'){const result=await api.request<{quote?:CloudQuote;job?:CloudJob}>('notes.request',{lessonId:params.lessonId,preview:true});setQuote(result.quote||null);setJob(result.job||null);setOpen(!!(result.quote||result.job));}else{setQuote(await api.prepareCloud(params));setJob(null);setOpen(true);}}catch(value){callbacks.current.onError(value);}finally{setWorking(false);}
  }
  async function show(item:CloudJob){if(!await callbacks.current.flush())return;setQuote(null);setJob(await api.request<CloudJob>('cloud.job',{id:item.id}));setOpen(true);}
  async function start(){
    if(!quote)return;setWorking(true);
    try{await api.startCloud(quote.id);setJob(await api.request<CloudJob>('cloud.job',{id:quote.id}));setQuote(null);}catch(value){callbacks.current.onError(value);}finally{setWorking(false);}
  }
  async function adopt(){
    if(!job||!await callbacks.current.flush())return;setWorking(true);
    try{const adopted=await api.request<CloudJob>('cloud.adopt',{id:job.id});setJob(adopted);await callbacks.current.refresh(adopted);setOpen(false);}catch(value){callbacks.current.onError(value);}finally{setWorking(false);}
  }
  async function resume(){
    if(!job)return;setWorking(true);
    try{await api.resumeCloud(job.id);setJob(await api.request<CloudJob>('cloud.job',{id:job.id}));}catch(value){callbacks.current.onError(value);}finally{setWorking(false);}
  }
  async function close(){
    const id=quote?.id;setOpen(false);setQuote(null);
    // Closing a preview is a cancellation, not a background task. Remove the
    // quoted row so repeated previews do not accumulate unreferenced jobs.
    if(id)await api.request('cloud.quote_cancel',{id}).catch(()=>{});
  }
  return {launch,show,working,isOpen:open,dialog:open&&<Dialog title={actionNames[quote?.action||job?.action||'']||'云端处理'} onClose={()=>void close()}>
    {quote?<><p>{quote.name||`使用 ${quote.sourceCount} 段确认资料`}{quote.seconds>0&&`，录音约 ${Math.ceil(quote.seconds/60)} 分钟`}{['organize','proofread','focus'].includes(quote.action)&&`，${quote.sourceCount} 段文字，分 ${quote.batchCount} 批${quote.action==='organize'?'整理':quote.action==='focus'?'分析重点':'校对'}`}</p><div className="budget-preview"><span>本次费用估算上限<strong>¥{money(quote.reserved)}</strong></span><span>本月已返回用量估算<strong>¥{(quote.budget.standardEstimate??quote.budget.used).toFixed(2)}</strong></span></div><p className="modal-hint">按标准价与本次最大输出估算，完成后根据服务返回的用量更新；未扣除免费额度，也不会限制任务开始。实际账单以百炼控制台为准。</p><div className="warning">{quote.warning}</div>{quote.action==='focus'&&<p className="modal-hint">采用后会在现有知识卡片中高亮对应原句（蓝色），不会新建卡片；老师原话和判断理由只在本次预览中显示。{quote.cardCount?`可对应 ${quote.cardCount} 张现有卡片。`:''}</p>}<div className="modal-footer"><button onClick={()=>void close()}>取消</button><button className="primary" disabled={working} onClick={()=>void start()}>发送资料并开始</button></div></>:job&&<><p className={'job-status'+(job.status==='completed'&&!job.adopted?' pending-adoption':'')}>{statusLabel(job)}{job.adopted?' · 已采用':''} · 用量估算 {job.cost===null?'待核对':`¥${money(job.cost)}`}</p>{<><CloudProgress job={job} compact={!!job.candidate}/><UsageDetails job={job}/></>} {job.action==='organize'&&<p className="modal-hint">按知识点分点，保留各页或时间片段的出处。采用后还需对照原文校对，不会自动确认为资料。</p>}{job.error&&<div className="warning">{job.error}</div>}{job.status==='running'&&<p className="muted">结果将保存为草稿。可以关闭这个窗口，在“设置 → 处理记录”中查看进度。长录音完成前请保持软件运行。</p>}{job.stale&&!job.adopted&&<div className="warning">资料或笔记已发生变化，这份草稿不能采用，请重新生成。</div>}<RepairProof job={job} working={working} onRepair={()=>void launch({action:'proofread',repairJobId:job.id})}/><div className="ai-preview"><Preview job={job}/>{job.result?.onlineVerification&&<details><summary>联网核验时参考的网页（{job.result.verificationSources?.length||0}）</summary><p className="modal-hint">网页仅用于核验已有内容，不作为新增知识来源；返回来源不代表每条建议均已得到证实。</p>{job.result.verificationSources?.map(source=><p key={source.url}><button className="quiet" onClick={()=>void api.request('cloud.open_source',{jobId:job.id,url:source.url}).catch(onError)}>{source.title}</button></p>)}{!job.result.verificationSources?.length&&<p>本次服务未返回可追溯的搜索来源。</p>}</details>}</div><div className="modal-footer"><button onClick={()=>setOpen(false)}>关闭</button>{job.canResume&&<button disabled={working} onClick={()=>void resume()}>继续查询</button>}{job.status==='completed'&&job.action!=='test'&&!job.adopted&&<button className="primary" disabled={working||job.stale} onClick={()=>void adopt()}><Check size={15}/>{job.assistVersion?'应用复核并确认低风险段落':job.reviewClip?'保存为重听依据':job.action==='proofread'?'采用建议，进入校对':job.action==='organize'?'采用分点稿，进入校对':job.action==='image'||job.action==='audio'?'采用结果，进入校对':'采用这份草稿'}</button>}</div></>}
  </Dialog>};
}

export function CloudHistory({onOpen,onError}:{onOpen:(job:CloudJob)=>Promise<void>;onError:(value:unknown)=>void}){
  const [budget,setBudget]=useState<Budget|null>(null),[jobs,setJobs]=useState<CloudJob[]>([]);
  const [values,setValues]=useState<Record<string,string>>({});
  async function load(){const [next,list]=await Promise.all([api.request<Budget>('cloud.budget'),api.request<CloudJob[]>('cloud.list')]);setBudget(next);setJobs(list);}
  useEffect(()=>{void load().catch(onError);const timer=setInterval(()=>void load().catch(onError),3000);return()=>clearInterval(timer);},[]);
  async function reconcile(job:CloudJob){try{const value=values[job.id];if(value===undefined||value.trim()==='')throw new Error('请填写控制台中此任务的费用，免费调用填写0');await api.request('cloud.reconcile',{id:job.id,cost:Number(value)});await load();}catch(value){onError(value);}}
  return <section className="settings-section"><h3>本月用量与处理记录</h3>{budget&&<BillingSummary budget={budget} reload={load} onError={onError}/>}<p className="modal-hint">这里统计本软件调用的标准价估算和未完成任务的费用上限。任务状态为“已完成”但标有“待采用”的，还需要打开该任务点“采用结果”；采用不会重复扣费。账号其他消费、免费额度和优惠以控制台为准。</p><div className="job-list">{jobs.length?jobs.map(job=><div className={'job-entry'+(job.status==='completed'&&!job.adopted?' pending-adoption':'')} key={job.id}><button className="quiet" onClick={()=>void onOpen(job).catch(onError)}><span>{actionNames[job.action]}<small>{new Date(job.created).toLocaleString('zh-CN')} · {statusLabel(job)}</small></span><span>{job.cost===null?'费用未确定 · 上限估算':'用量估算 ¥'+money(job.cost)}</span></button>{job.progress&&<><CloudProgress job={job}/><UsageDetails job={job}/></>} {job.cost===null&&job.status!=='running'&&<div className="reconcile"><label>控制台对应费用（元）<input type="number" min="0" step="0.0001" value={values[job.id]??''} onChange={e=>setValues({...values,[job.id]:e.target.value})}/></label><button className="small" onClick={()=>void reconcile(job)}>按账单确认</button></div>}</div>):<p className="muted">还没有发送云端任务。</p>}</div></section>;
}



export function CloudActivity({hidden,excludeAudioId,onOpen,onError}:{hidden:boolean;excludeAudioId?:string;onOpen:(job:CloudJob)=>Promise<void>;onError:(e:unknown)=>void}){
  const [jobs,setJobs]=useState<CloudJob[]>([]),[pending,setPending]=useState<CloudJob[]>([]);
  const callbacks=useRef({onOpen,onError});callbacks.current={onOpen,onError};
  useEffect(()=>{let active=true,pending=false,timer:ReturnType<typeof setTimeout>|undefined,hasWork=false;async function load(){if(pending)return;pending=true;try{const list=await api.request<CloudJob[]>('cloud.list',{light:true});if(active){const now=Date.now();const running=list.filter(job=>job.status==='running');const waiting=list.filter(job=>job.status==='completed'&&!job.adopted&&job.action!=='test'&&now-new Date(job.created).getTime()<48*3600*1000).slice(0,3);setJobs(running);setPending(waiting);hasWork=!!(running.length||waiting.length);}}catch(e){if(active)callbacks.current.onError(e);}finally{pending=false;if(active)timer=setTimeout(()=>void load(),hasWork?2000:10000);}}void load();return()=>{active=false;if(timer)clearTimeout(timer);};},[]);
  if(hidden||(!jobs.length&&!pending.length))return null;
  const open=(job:CloudJob)=>void callbacks.current.onOpen(job).catch(callbacks.current.onError);
  return <aside className="cloud-activity" aria-label="AI 任务状态">
    {!!pending.length&&<div className="pending-adoption-strip"><strong>识别结果待采用</strong>{pending.map(job=><div key={job.id} className="compact-task-row"><strong>{actionNames[job.action]}</strong><span className="pending-adoption-label">已完成 · 待采用</span><button className="small" onClick={()=>open(job)}>查看并采用</button></div>)}</div>}
    {jobs.filter(j=>j.action!=='audio'||j.materialId!==excludeAudioId).map(job=><div key={job.id} className="compact-task-row"><strong>{actionNames[job.action]}</strong><CloudProgress job={job} compact/><button className="small" onClick={()=>open(job)}>查看任务</button></div>)}
  </aside>;
}
