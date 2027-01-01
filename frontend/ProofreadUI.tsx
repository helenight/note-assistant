import {useEffect,useState,type ReactNode} from 'react';
import type {CloudJob,LessonData,Material,ProofEdit,ProofReview,ProofSpan} from './types';
import {FormattedText} from './MathUI';
import {Modal} from './UI';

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
  const label=edit.state==='accepted'?'已采用':edit.localSeedSources?'课件提示 · 待核验':edit.state==='flagged'||edit.kind==='待确认'?'AI 建议 · 待核验':'AI 建议';
  return <span className={'proofread-diff'+(edit.state==='accepted'?' proofread-applied':'')}>
    {hasProposal?<><del title="AI 认为原表述可能有误">{edit.before}</del><ins><FormattedText text={proposal||'［建议删除］'}/></ins><span className="proofread-label">{label}</span></>:<span className="proof-question" title="这里只提示疑问，AI 没有改写原文">{edit.before}<span className="proofread-uncertain">{edit.state==='flagged'?'已标记':'待核验'}</span></span>}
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
  // A same-material save must not momentarily unmount the whole suggestions
  // panel (and its measured rows) while the worker reloads the edition.
  useEffect(()=>{setReview(null);},[material?.id]);
  useEffect(()=>{let active=true;if(material)void window.noteAssistant.request<ProofReview|null>('proofread.list',{materialId:material.id}).then(value=>{if(active)setReview(value);}).catch(error=>{if(active){setReview(null);onError(error);}});return()=>{active=false;};},[material?.id,signature,revision]);
  async function decide(choices:{editId:string;decision:string}[],finishSelected=false){
    if(!review||!choices.length)return;setWorking(true);
    try{const result=await window.noteAssistant.request<ProofReview>('proofread.decide',{jobId:review.jobId,choices,finishSelected,expectedVersions:Object.fromEntries(review.segments.map(s=>[s.segmentId,s.expectedVersion]))});setReview(result);onSaved(await window.noteAssistant.request<LessonData>('lesson.get',{lessonId:data.lesson.id}));}catch(error){onError(error);}finally{setWorking(false);}
  }
  async function refresh(){if(!material)return;setReview(await window.noteAssistant.request<ProofReview|null>('proofread.list',{materialId:material.id}));}
  return {review,working,decide,refresh};
}
export type InlineSelection={available:ReadonlySet<string>;picked:ReadonlySet<string>;toggle:(id:string)=>void};
export function ProofSuggestions({span,disabled,onDecide,onAcceptReview,selection}:{span:ProofSpan|undefined;disabled:boolean;onDecide:(choices:{editId:string;decision:string}[])=>Promise<void>;onAcceptReview:(edit:ProofEdit,span:ProofSpan,finish:boolean)=>Promise<void>;selection:InlineSelection}){
  if(!span)return null;
  const pending=span.edits.filter(e=>e.state==='pending');
  const history=span.edits.filter(e=>e.state!=='ignored');
  if(!history.length)return null;
  // Text that the person has already rewritten keeps no actionable old
  // suggestion. The worker retires those rows; while the page is open, just do
  // not present them as work.
  const textStale=span.textStale??span.stale;
  const fresh=textStale?[]:pending;
  const finish=pending.length===1&&!pending[0].separateReview&&!span.edits.some(e=>e.state==='flagged');
  if(!fresh.length)return <>
    {textStale&&pending.length?<p className="muted">这段文字在 AI 校对后改过，旧建议已失效。</p>:null}
    {history.length?<details open={history.some(e=>e.state==='flagged')||undefined} className="proofread-history"><summary>本段 AI 校对标注（{history.length} 处）</summary><p className="muted">已采用的修改已写入可编辑文字；待核验的建议仅供参考，原文保留。{span.stale&&'当前文字或参考资料已有变化，以下是上次校对记录。'}</p>{history.map(edit=><div key={edit.id} className="proofread-item"><ProofDiff edit={edit}/><p>{edit.reason}</p></div>)}<p className="muted">需要重新检查时，点上方“重新预校对”。</p></details>:null}
  </>;
  return <section className="proofread-suggestions" aria-label={span.page+' AI 校对建议'}>
    <h3>{fresh.every(isQuestion)?'请核对原话':fresh.some(isQuestion)?'修改建议与疑问':'AI 修改建议'}</h3>
    <div className="proofread-inline preserve-text"><ProofSourceText text={span.baseText} span={span}/></div>
    {fresh.map(edit=>{
      const question=isQuestion(edit);
      const ignore=()=>void onDecide([{editId:edit.id!,decision:'ignore'}]);
      const selectable=!!edit.id&&selection.available.has(edit.id);
      return <div key={edit.id} className="proofread-item">
        {question?<div className="question-note">
          <strong>仅提示疑问，原文未改</strong>
          <blockquote>{edit.before}</blockquote>
          <p>{edit.reason||'请对照录音或课件核实这句话。'}</p>
          <small>原话正确就保留；有误请直接修改可编辑文字。暂时拿不准可标记，稍后回听。</small>
        </div>:<>{selectable?<label className="inline-suggestion">
          <input type="checkbox" aria-label={span.page+' 选中建议：'+edit.before+' → '+(suggestedText(edit)||'删除')}
            checked={selection.picked.has(edit.id!)} disabled={disabled} onChange={()=>selection.toggle(edit.id!)}/>
          <ProofDiff edit={edit}/>
        </label>:<ProofDiff edit={edit}/>}<p>{edit.kind} · {edit.confidence} · {edit.reason}</p></>}
        <div className="review-buttons">
          <button className="small primary" disabled={disabled} onClick={()=>question&&!finish?ignore():void onAcceptReview(edit,span,finish)}>
            {question?(finish?'保留原文并完成':'此处保留原文'):(finish?'采用建议并完成':'仅采用此条')}
          </button>
          {edit.kind==='待确认'&&<button className="small" title="保留标记，稍后回听；不修改原文" disabled={disabled} onClick={()=>void onDecide([{editId:edit.id!,decision:'flag'}])}>标记待确认</button>}
          {!question&&<button className="small" disabled={disabled} onClick={ignore}>忽略</button>}
        </div>
      </div>;
    })}
  </section>;
}
function isQuestion(edit:ProofEdit){
  const candidate=suggestedText(edit);
  return candidate===undefined||candidate===edit.before;
}
function batchable(e:ProofEdit){
  return !!e.id&&e.state==='pending'&&e.kind!=='待确认'&&!e.separateReview&&!e.localSeedSources
    &&e.after!==e.before&&suggestedText(e)===e.after;
}
type Decide=(choices:{editId:string;decision:string}[],finishSelected?:boolean)=>Promise<void>;
export function SelectedProofBatch({spans,disabled,decide}:{spans:ProofSpan[];disabled:boolean;decide:Decide}){
  const [open,setOpen]=useState(false);
  const [selected,setSelected]=useState<Set<string>>(new Set());
  const [certainOnly,setCertainOnly]=useState(false);
  const rows=spans.filter(s=>!s.stale).flatMap(span=>span.edits.filter(batchable).map(edit=>({span,edit})));
  if(!rows.length)return null;
  const shown=rows.filter(r=>!certainOnly||r.edit.confidence==='较确定');
  const chosen=shown.filter(r=>selected.has(r.edit.id!));
  const complete=new Set(chosen.filter(({span})=>span.edits.every(e=>e.state!=='flagged'&&
    (e.state!=='pending'||selected.has(e.id!)))).map(r=>r.span.segmentId));
  const all=chosen.length===shown.length&&shown.length>0;
  function close(){setOpen(false);setSelected(new Set());setCertainOnly(false);}
  async function submit(finish:boolean){
    if(!chosen.length||disabled)return;
    await decide(chosen.map(r=>({editId:r.edit.id!,decision:'accept'})),finish);
    close();
  }
  return <>
    <button className="small" disabled={disabled} onClick={()=>setOpen(true)}>批量采用建议（{rows.length}）</button>
    {open&&<Modal title="批量采用建议" onClose={close} footer={<>
      <span aria-live="polite">已选 {chosen.length} 条</span>
      <button onClick={close}>取消</button>
      <button disabled={disabled||!chosen.length} onClick={()=>void submit(false)}>仅采用所选</button>
      <button className="primary" disabled={disabled||!complete.size} onClick={()=>void submit(true)}>采用所选并完成 {complete.size} 段</button>
    </>}>
      <div className="batch-review">
        <p>仅列出当前筛选范围内有明确改法的建议，包含屏幕外的段落。待核验项不参与，仍有疑点的段落不会完成。</p>
        <div className="batch-filter">
          <label><input type="checkbox" checked={all} disabled={!shown.length||disabled} onChange={()=>setSelected(new Set(all?[]:shown.map(r=>r.edit.id!)))}/>全选当前结果（{shown.length}）</label>
          <label><input type="checkbox" checked={certainOnly} disabled={disabled} onChange={e=>{setCertainOnly(e.target.checked);setSelected(new Set());}}/>只看较确定</label>
        </div>
        {!shown.length&&<p>没有较确定的建议。</p>}
        {shown.map(({span,edit})=>{
          const id=edit.id!,text=Array.from(span.baseText);
          return <label className="batch-line" key={id}>
            <input type="checkbox" checked={selected.has(id)} disabled={disabled} aria-label={span.page+' 采用：'+edit.before}
              onChange={()=>setSelected(prev=>{const next=new Set(prev);if(next.has(id))next.delete(id);else next.add(id);return next;})}/>
            <span><small>{span.page} · {edit.kind} · {edit.confidence}</small><br/>
              {edit.start>25?'…':''}{text.slice(Math.max(0,edit.start-25),edit.start).join('')}<ProofDiff edit={edit}/>
              {text.slice(edit.end,edit.end+25).join('')}{edit.end+25<text.length?'…':''}
              <br/><small>{edit.reason}</small></span>
          </label>;
        })}
      </div>
    </Modal>}
  </>;
}
export function ProofBatch({review,disabled,onDecide}:{review:ProofReview|null;disabled:boolean;onDecide:(choices:{editId:string;decision:string}[])=>Promise<void>}){
  if(!review)return null;
  const pending=review.segments.filter(s=>!s.stale).flatMap(s=>s.edits).filter(e=>e.state==='pending'),certain=pending.filter(e=>e.confidence==='较确定'&&batchable(e));
  if(!pending.length)return null;
  return <div className="proofread-batch"><span>整份资料共 {pending.length} 条待办 · 以下两个操作不确认段落</span><button disabled={disabled||!certain.length} onClick={()=>void onDecide(certain.map(e=>({editId:e.id!,decision:'accept'})))}>接受较确定建议（{certain.length}）</button><button disabled={disabled} onClick={()=>void onDecide(pending.map(e=>({editId:e.id!,decision:'ignore'})))} title="作用于整份资料，包含筛选外的疑问">忽略全部未处理建议</button></div>;
}
