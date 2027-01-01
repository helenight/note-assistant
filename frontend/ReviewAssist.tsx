import {useEffect,useState} from 'react';
import type {Material,ProofReview,ProofSpan,ProofEdit,LessonData} from './types';
import {suggestedText} from './ProofreadUI';
import './review-assist.css';

type Decision={segmentId:string;page:string;text:string;confirm:boolean;edits:{editId:string;before:string;after:string;firstProposal?:string;independentText?:string|null;decision:string;reason:string;modelReason?:string;evidence?:{sourceId:string;quote:string}[]}[]};
type Plan={signature:string;counts:{confirmed:number;accepted:number;kept:number;manual:number};decisions:Decision[];memory?:{before:string;after:string}[];paid?:{independent:number;second:number}};
const api=window.noteAssistant;
export function AssistPreview({plan,local=false}:{plan:Plan;local?:boolean}){
  const {counts:c}=plan;
  const independent=plan.decisions.some(d=>d.edits.some(e=>e.firstProposal!==undefined));
  const disagrees=(d:Decision)=>d.edits.some(e=>e.firstProposal!==undefined&&e.firstProposal!==e.independentText);
  const visible=plan.decisions.filter(d=>!local||d.edits.some(e=>e.decision!=='manual'));
  if(independent)visible.sort((a,b)=>Number(disagrees(b))-Number(disagrees(a)));
  const partial=visible.filter(d=>!d.confirm).reduce((n,d)=>n+d.edits.filter(e=>e.decision!=='manual').length,0);
  return <div className="assist-preview"><p>{c.accepted+c.kept?<><strong>可完成 {c.confirmed} 段</strong>，采用 {c.accepted} 条修改，保留原文 {c.kept} 条。{partial>0&&<>其中 {partial} 条所在段落还有其他疑点。</>}</>:'没有能直接处理的建议。请逐句对照，或勾选已核对的原文。'}</p>
    {independent&&<p>本次只复核单疑点段落。两轮写法不同或未明确作答的 {visible.filter(disagrees).length} 段排在前面，采用时不改动这些段落。</p>}
    {visible.map(d=><details key={d.segmentId}><summary>{d.page}　{d.confirm?'可完成':disagrees(d)?'需对照':'需人工核对'}　{d.text.slice(0,40)}</summary>
      <p>{d.text}</p>{d.edits.map(e=><div key={e.editId}><b>{e.decision==='accept'?'采用':e.decision==='keep'?'保留':'待核对'}</b>　{e.firstProposal!==undefined?<><p>原文：{e.before}</p><p>初校：{e.firstProposal}</p><p>独立复核：{e.independentText??'未明确作答'}</p></>:e.decision==='keep'?e.before:e.before!==e.after?<><del>{e.before}</del> → <ins>{e.after}</ins></>:e.before}
      <p>{e.reason}{!local&&e.modelReason&&e.modelReason!==e.reason?' · '+e.modelReason:''}</p>
      {(independent||e.decision!=='manual')&&e.evidence?.map((r,i)=><blockquote key={i}>{r.quote}</blockquote>)}</div>)}</details>)}</div>;
}
type Item={span:ProofSpan;edit:ProofEdit};
function Repeat({items,disabled,decide}:{items:Item[];disabled:boolean;decide:(choices:{editId:string;decision:string}[],finishSelected?:boolean)=>Promise<void>}){
  const [except,setExcept]=useState<string[]>([]);
  const first=items[0].edit;
  const selected=items.filter(({edit})=>!except.includes(edit.id!));
  const affected=new Set(selected.map(x=>x.edit.id));
  const complete=new Set(selected.filter(({span})=>span.edits.every(e=>e.state!=='flagged'&&(e.state!=='pending'||affected.has(e.id)))).map(x=>x.span.segmentId)).size;
  return <details><summary>{first.before} → {first.after||'删除'}（{items.length} 处）</summary>
    {items.map(({span,edit})=>{
      const chars=Array.from(span.baseText);
      return <label key={edit.id}><input type="checkbox" disabled={disabled} checked={!except.includes(edit.id!)} onChange={e=>setExcept(e.target.checked?except.filter(id=>id!==edit.id):[...except,edit.id!])}/>
        <span>{span.page}　{chars.slice(0,edit.start).join('')}<del>{edit.before}</del><ins>{edit.after}</ins>{chars.slice(edit.end).join('')}</span></label>;
    })}
    <button disabled={disabled||!selected.length} onClick={()=>void decide(selected.map(({edit})=>({editId:edit.id!,decision:'accept'})))}>采用所选 {selected.length} 处</button>
    {complete>0&&<button disabled={disabled||!selected.length} onClick={()=>void decide(selected.map(({edit})=>({editId:edit.id!,decision:'accept'})),true)}>采用所选并确认 {complete} 段</button>}
    <small>有其他待办的段落不会确认。</small></details>;
}
type Comparisons=Record<string,{answer:string|null;reason:string}>;
type Unchanged={span:ProofSpan;text:string;pending:ProofEdit[]};
function ConfirmUnchanged({items,disabled,decide}:{items:Unchanged[];disabled:boolean;decide:(choices:{editId:string;decision:string}[],finishSelected?:boolean)=>Promise<void>}){
  const [picked,setPicked]=useState<string[]>([]);
  const selected=items.filter(item=>picked.includes(item.span.segmentId));
  return <details className="assist-quick"><summary>核对并保留原文（{items.length} 段）</summary>
    <p>这些段落只有疑问，没有明确替换建议。请读完或回听后逐段勾选，确认后记为人工校对，不改文字。</p>
    <div className="assist-selection"><button disabled={disabled||!selected.length} onClick={()=>void decide(selected.flatMap(item=>item.pending.map(e=>({editId:e.id!,decision:'confirmUnchanged'}))),true)}>保留原文并确认已选 {selected.length} 段</button>
      <button disabled={disabled||!selected.length} onClick={()=>setPicked([])}>清空选择</button></div>
    {items.map(({span,text,pending})=><div className="assist-line" key={span.segmentId}><label>
      <input type="checkbox" aria-label={span.page+' 已核对原文'} disabled={disabled} checked={picked.includes(span.segmentId)}
        onChange={event=>setPicked(event.target.checked?[...picked,span.segmentId]:picked.filter(id=>id!==span.segmentId))}/>
      <span><small>{span.page}</small><br/>{text}{pending.map(e=><span key={e.id}><br/><small>「{e.before}」{e.reason}</small></span>)}</span>
    </label></div>)}
  </details>;
}
function QuickCheck({items,disabled,decide,comparisons}:{items:Item[];disabled:boolean;comparisons:Comparisons;decide:(choices:{editId:string;decision:string}[],finishSelected?:boolean)=>Promise<void>}){
  const [chosen,setChosen]=useState<Record<string,string>>({});
  const selected=items.filter(({edit})=>chosen[edit.id!]);
  const kept=selected.filter(({edit})=>chosen[edit.id!]==='keepOriginal').length;
  function toggle(id:string,choice:string){
    setChosen(prev=>({...prev,[id]:prev[id]===choice?'':choice}));
  }
  return <details className="assist-quick"><summary>单条建议逐句对照（{items.length} 段）</summary>
    <p>每段可选采用建议或保留原文，再一起确认。未选的段落不变，无需调用模型。</p>
    <div className="assist-selection"><button disabled={disabled||!selected.length} onClick={()=>void decide(selected.map(({edit})=>({editId:edit.id!,decision:chosen[edit.id!]})),true)}>{kept?`确认已选 ${selected.length} 段（采用 ${selected.length-kept}，保留 ${kept}）`:`采用并确认已选 ${selected.length} 段`}</button>
    <button disabled={!selected.length||disabled} onClick={()=>setChosen({})}>清空选择</button></div>
    {items.map(({span,edit})=>{
      const chars=Array.from(span.baseText);
      const render=span.edits.filter(e=>e.state==='accepted'||e.id===edit.id);
      const id=edit.id!,second=comparisons[id];
      let cursor=0;
      return <div key={id} className="assist-line"><label><input type="checkbox" aria-label={span.page+' 采用建议'} checked={chosen[id]==='accept'} disabled={disabled}
        onChange={()=>toggle(id,'accept')}/>
        <span><small>{span.page} · {edit.kind} · {edit.confidence}</small><br/>
        {render.map(e=>{
          const prefix=chars.slice(cursor,e.start).join('');cursor=e.end;
          return <span key={e.id}>{prefix}{e.id===edit.id?<><del>{e.before}</del> <ins>{e.after||'删除'}</ins></>:e.after}</span>;
        })}{chars.slice(cursor).join('')}<br/><small>{edit.reason}</small>
        {second&&<><br/><strong>独立复核：{second.answer===edit.after?'与初校一致':second.answer===edit.before?'倾向保留原文':second.answer??'未明确作答'}</strong>　{second.reason}</>}
        <br/>采用建议</span>
      </label><label><input type="checkbox" checked={chosen[id]==='keepOriginal'} disabled={disabled}
        onChange={()=>toggle(id,'keepOriginal')}/>保留原文</label></div>;
    })}
  </details>;
}
export function ReviewAssist({material,review,disabled,decide,onLaunch,onSaved,onError,lessonId,refresh}:{material:Material;review:ProofReview;disabled:boolean;decide:(choices:{editId:string;decision:string}[],finishSelected?:boolean)=>Promise<void>;onLaunch:(p:Record<string,unknown>)=>Promise<void>;onSaved:(data:LessonData)=>void;onError:(e:unknown)=>void;lessonId:string;refresh:()=>Promise<void>}){
  const [preview,setPreview]=useState<Plan|null>(null),[busy,setBusy]=useState(false),[undo,setUndo]=useState(''),[message,setMessage]=useState('');
  const groups=new Map<string,Item[]>(),clips:ProofSpan[]=[];
  const singles:Item[]=[];
  const unchanged:Unchanged[]=[];
  const [comparisons,setComparisons]=useState<Comparisons>({});
  const active=new Map(material.segments.filter(s=>!s.reviewed).map(s=>[s.id,s]));
  for(const span of review.segments){
    const segment=active.get(span.segmentId);
    if(!segment||span.stale)continue;
    const pending=span.edits.filter(e=>e.state==='pending');
    if(pending.length&&!span.edits.some(e=>e.state==='flagged')&&!/〔\?〕|待确认/.test(segment.text)
        &&pending.every(e=>e.id&&e.kind==='待确认'&&!e.separateReview&&!e.localSeedSources&&suggestedText(e)===undefined)){
      unchanged.push({span,text:segment.text,pending});
    }
    if(pending.length===1&&pending[0].kind!=='待确认'&&pending[0].before!==pending[0].after&&!span.edits.some(e=>e.state==='flagged')&&!/〔\?〕|待确认/.test(segment.text)){
      singles.push({span,edit:pending[0]});
    }
    if(material.linkedAudioId&&segment.start!==undefined&&segment.end!==undefined&&pending.some(e=>e.kind==='待确认'))clips.push(span);
    for(const edit of pending){
      if(edit.kind==='待确认'||edit.after===edit.before)continue;
      const key=JSON.stringify([edit.before,edit.after,edit.kind]);
      const entries=groups.get(key)||[];entries.push({span,edit});groups.set(key,entries);
    }
  }
  const repeated=[...groups.entries()].filter(([,items])=>items.length>1).sort((a,b)=>b[1].length-a[1].length);
  const pending=review.segments.some(s=>!s.stale&&active.has(s.segmentId)&&s.edits.some(e=>e.state==='pending'));
  useEffect(()=>{
    let live=true;setPreview(null);setUndo('');setComparisons({});
    void api.request<Comparisons>('review.assist_comparison',{materialId:material.id,jobId:review.jobId}).then(rows=>{if(live)setComparisons(rows);}).catch(onError);
    void api.request<{job_id:string;undone:number}[]>('review.assist_history',{materialId:material.id}).then(rows=>{if(live)setUndo(rows.find(r=>!r.undone)?.job_id||'');}).catch(onError);
    return ()=>{live=false;};
  },[review,material.id]);
  async function run(action:'preview'|'local'|'undo'){
    setBusy(true);setMessage('');
    try{
      const params={materialId:material.id,signature:preview?.signature,jobId:undo};
      if(action==='preview'){
        const plan=await api.request<Plan>('review.assist_preview',params);
        setPreview(plan);return;
      }
      await api.request('review.assist_'+action,params);
      setPreview(null);await refresh();onSaved(await api.request<LessonData>('lesson.get',{lessonId}));
      setMessage(action==='undo'?'已恢复复核前的文字和待办。':`已处理 ${preview!.counts.accepted+preview!.counts.kept} 条建议，完成 ${preview!.counts.confirmed} 段。`);
    }catch(e){onError(e);}finally{setBusy(false);}
  }
  const lock=disabled||busy;
  if(!pending&&!undo&&!message)return null;
  return <section className="assist-review" aria-label="校对减负">
    <div className="review-buttons">{pending&&!preview&&<><button className="primary" disabled={lock} onClick={()=>void run('preview')}>免费筛查</button>
    <span className="muted">一次检查口语重复、规范写法和有资料依据的错词</span></>}
    {undo&&<button disabled={lock} onClick={()=>void run('undo')}>撤销上次复核</button>}</div>
    {message&&<p role="status">{message}</p>}
    {preview&&<div><AssistPreview plan={preview} local/>
      {!!preview.memory?.length&&<details><summary>本课程已确认的术语记忆（{preview.memory.length} 组）</summary>{preview.memory.map(m=><p key={m.before}>{m.before} → {m.after}</p>)}</details>}
      <div className="review-buttons">{preview.counts.accepted+preview.counts.kept>0&&<button className="primary" disabled={lock} onClick={()=>void run('local')}>{preview.counts.confirmed?`应用并确认 ${preview.counts.confirmed} 段`:`只处理 ${preview.counts.accepted+preview.counts.kept} 条建议，不确认整段`}</button>}
      <button disabled={lock} onClick={()=>setPreview(null)}>收起</button></div>
      {preview.paid&&(preview.paid.independent||preview.paid.second?<details><summary>可选 AI 复核（按用量付费）</summary>
        <p>只发送有机会整段完成的候选。两种方式可能重复，选一种即可；结果仍可能为 0 段。</p>
        <div className="review-buttons">{preview.paid.independent>0&&<button disabled={lock} onClick={()=>void onLaunch({action:'proofread',materialId:material.id,assist:true,reduceOnly:true,independentReview:true})}>独立复核 {preview.paid.independent} 段 · 预览费用</button>}
        {preview.paid.second>0&&<button disabled={lock} onClick={()=>void onLaunch({action:'proofread',materialId:material.id,assist:true,reduceOnly:true})}>二次复核 {preview.paid.second} 段 · 预览费用</button>}</div></details>
        :<p className="muted">没有新的整段复核候选，无需付费复核。</p>)}
    </div>}
    {unchanged.length>0&&<ConfirmUnchanged key={JSON.stringify(unchanged.map(({span,pending})=>[span.expectedVersion,pending.map(e=>e.id)]))} items={unchanged} disabled={lock} decide={decide}/>}
    {singles.length>0&&<QuickCheck key={JSON.stringify(singles.map(({span,edit})=>[edit.id,span.expectedVersion]))} items={singles} comparisons={comparisons} disabled={lock} decide={decide}/>}
    {repeated.length>0&&<details><summary>合并处理相同建议（{repeated.length} 组）</summary>{repeated.map(([key,items])=><Repeat key={key} items={items} disabled={lock} decide={decide}/>)}</details>}
    {clips.length>0&&<details><summary>疑难片段局部重听（{clips.length} 段）</summary><p>仅重识别所选片段及前后各约 2 秒。采用后供二次复核参考，原转写不变。需要 FFmpeg。</p>
      {clips.map(s=><div className="assist-clip" key={s.segmentId}><span>{s.page}　{active.get(s.segmentId)?.text.slice(0,70)}</span><button disabled={lock} onClick={()=>void onLaunch({action:'audio',materialId:material.id,reviewSegmentId:s.segmentId})}>预览重听费用</button></div>)}</details>}
  </section>;
}
