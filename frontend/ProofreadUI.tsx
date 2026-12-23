import {useEffect,useState,type ReactNode} from 'react';
import type {CloudJob,LessonData,Material,ProofEdit,ProofReview,ProofSpan} from './types';
import {FormattedText} from './MathUI';

// Some suggestions arrive as "待确认" with after==before and the proposed
// wording only inside the explanation. Recover that wording so the person can
// see what they would accept instead of a bare "[待核验，原文保留]".
export function suggestedText(edit:ProofEdit){
  if(edit.suggestedAfter)return edit.suggestedAfter;
  if(edit.after!==edit.before)return edit.after;
  const found=String(edit.reason||'').match(/(?:疑为|应为|改为|建议(?:改为|核对为))\s*[“"]([^”"]{1,40})[”"]/);
  return found?.[1];
}
export function ProofDiff({edit}:{edit:ProofEdit}){
  const proposal=suggestedText(edit);
  const hasProposal=proposal!==undefined&&proposal!==edit.before;
  const label=edit.state==='accepted'?'已采用':edit.state==='flagged'||edit.kind==='待确认'?'AI 建议 · 待核验':'AI 建议';
  return <span className={'proofread-diff'+(edit.state==='accepted'?' proofread-applied':'')}>
    {hasProposal?<><del title="AI 认为原表述可能有误">{edit.before}</del><ins><FormattedText text={proposal||'［建议删除］'}/></ins><span className="proofread-label">{label}</span></>:<><span>{edit.before}</span><span className="proofread-uncertain">［待核验，原文保留］</span></>}
  </span>;
}
export function ProofSourceText({text,span}:{text:string;span?:ProofSpan}){
  if(!span)return <>{text}</>;
  if(span.baseText!==text){
    if(!span.edits.some(edit=>edit.state!=='ignored'))return <>{text}</>;
    return <><span className="proofread-source-label">本次校对时的文字</span><ProofSourceText text={span.baseText} span={span}/><details className="proofread-original"><summary>查看最初导入原文</summary><div className="preserve-text">{text}</div></details></>;
  }
  const chars=Array.from(text),nodes:ReactNode[]=[];let cursor=0;
  for(const edit of [...span.edits].sort((a,b)=>a.start-b.start)){
    if(edit.start<cursor||edit.end>chars.length||chars.slice(edit.start,edit.end).join('')!==edit.before)continue;
    nodes.push(chars.slice(cursor,edit.start).join(''));
    nodes.push(edit.state==='ignored'?edit.before:<ProofDiff key={edit.id||edit.start} edit={edit}/>);cursor=edit.end;
  }
  nodes.push(chars.slice(cursor).join(''));return <>{nodes}</>;
}
export function ProofPreview({job}:{job:CloudJob}){
  const result=job.result as unknown as {segments:{segmentId:string;page:string;edits:ProofEdit[]}[]};
  return <div>{result?.segments?.map(span=><section className="ai-preview-item" key={span.segmentId}><h3>{span.page}</h3>{span.edits.length?span.edits.map((edit,i)=><div className="proofread-item" key={i}><ProofDiff edit={edit}/><p>{edit.kind} · {edit.confidence} · {edit.reason}</p>{edit.sourceIds.length>0&&<p className="ai-sources">参考：{edit.sourceIds.map(id=>job.sources.find(s=>s.id===id)?.location||'待核对出处').join('；')}</p>}</div>):<p className="muted">AI 未提出修改建议，仍需人工校对。</p>}</section>)}</div>;
}

export function useProofread({material,data,revision=0,onSaved,onError}:{material:Material|undefined;data:LessonData;revision?:number;onSaved:(data:LessonData)=>void;onError:(e:unknown)=>void}){
  const [review,setReview]=useState<ProofReview|null>(null),[working,setWorking]=useState(false);
  const signature=material?.segments.map(s=>s.id+':'+s.version+':'+s.reviewed).join('|');
  useEffect(()=>{let active=true;setReview(null);if(material)void window.noteAssistant.request<ProofReview|null>('proofread.list',{materialId:material.id}).then(value=>{if(active)setReview(value);}).catch(error=>{if(active)onError(error);});return()=>{active=false;};},[material?.id,signature,revision]);
  async function decide(choices:{editId:string;decision:string}[]){
    if(!review||!choices.length)return;setWorking(true);
    try{const result=await window.noteAssistant.request<ProofReview>('proofread.decide',{jobId:review.jobId,choices,expectedVersions:Object.fromEntries(review.segments.map(s=>[s.segmentId,s.expectedVersion]))});setReview(result);onSaved(await window.noteAssistant.request<LessonData>('lesson.get',{lessonId:data.lesson.id}));}catch(error){onError(error);}finally{setWorking(false);}
  }
  async function refresh(){if(!material)return;setReview(await window.noteAssistant.request<ProofReview|null>('proofread.list',{materialId:material.id}));}
  return {review,working,decide,refresh};
}
export function ProofSuggestions({span,disabled,onDecide,onAcceptReview}:{span:ProofSpan|undefined;disabled:boolean;onDecide:(choices:{editId:string;decision:string}[])=>Promise<void>;onAcceptReview:(edit:ProofEdit,span:ProofSpan,finish:boolean)=>Promise<void>}){
  if(!span)return null;
  const pending=span.edits.filter(e=>e.state==='pending');
  const history=span.edits.filter(e=>e.state!=='ignored');
  if(!history.length)return null;
  // Text that the person has already rewritten keeps no actionable old
  // suggestion. The worker retires those rows; while the page is open, just do
  // not present them as work.
  const textStale=span.textStale??span.stale;
  const fresh=textStale?[]:pending;
  const finish=pending.length===1&&!span.edits.some(e=>e.state==='flagged');
  if(!fresh.length)return <>
    {textStale&&pending.length?<p className="muted">这段文字在 AI 校对后改过，旧建议已失效。</p>:null}
    {history.length?<details open={history.some(e=>e.state==='flagged')||undefined} className="proofread-history"><summary>本段 AI 校对标注（{history.length} 处）</summary><p className="muted">已采用的修改已写入可编辑文字；待核验的建议仅供参考，原文保留。{span.stale&&'当前文字或参考资料已有变化，以下是上次校对记录。'}</p>{history.map(edit=><div key={edit.id} className="proofread-item"><ProofDiff edit={edit}/><p>{edit.reason}</p></div>)}<p className="muted">需要重新检查时，点上方“重新预校对”。</p></details>:null}
  </>;
  return <section className="proofread-suggestions" aria-label={span.page+' AI 校对建议'}>
    <h3>AI 修改建议</h3><div className="proofread-inline preserve-text"><ProofSourceText text={span.baseText} span={span}/></div>{fresh.map(edit=>{const proposal=suggestedText(edit);return <div key={edit.id} className="proofread-item"><ProofDiff edit={edit}/><p>{edit.kind} · {edit.confidence} · {edit.reason}</p><div className="review-buttons">{(finish||proposal!==undefined&&proposal!==edit.before)&&<button className="small primary" disabled={disabled} onClick={()=>void onAcceptReview(edit,span,finish)}>{!finish?'仅采用此条':proposal!==undefined&&proposal!==edit.before?'采用建议并完成':'校对完成（原文保留）'}</button>}{edit.kind==='待确认'&&<button className="small" disabled={disabled} onClick={()=>void onDecide([{editId:edit.id!,decision:'flag'}])}>标记待确认</button>}<button className="small" disabled={disabled} onClick={()=>void onDecide([{editId:edit.id!,decision:'ignore'}])}>忽略</button></div></div>;})}
  </section>;
}
export function ProofBatch({review,disabled,onDecide}:{review:ProofReview|null;disabled:boolean;onDecide:(choices:{editId:string;decision:string}[])=>Promise<void>}){
  if(!review)return null;
  const pending=review.segments.filter(s=>!s.stale).flatMap(s=>s.edits).filter(e=>e.state==='pending'),certain=pending.filter(e=>e.confidence==='较确定'&&e.kind!=='待确认');
  if(!pending.length)return null;
  return <div className="proofread-batch"><span>还有 {pending.length} 条建议待处理 · 批量处理后仍需人工确认</span><button disabled={disabled||!certain.length} onClick={()=>void onDecide(certain.map(e=>({editId:e.id!,decision:'accept'})))}>接受较确定建议（{certain.length}）</button><button disabled={disabled} onClick={()=>void onDecide(pending.map(e=>({editId:e.id!,decision:'ignore'})))}>忽略全部未处理建议</button></div>;
}
