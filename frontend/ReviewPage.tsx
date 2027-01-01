import {useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {useVirtualizer} from '@tanstack/react-virtual';
import {Check,FileCheck,Pencil,Trash2} from 'lucide-react';
import {AudioTaskStatus} from './AudioProgress';
import {AutomationReview,automationBusy} from './AutomationUI';
import {learningMaterials} from './materials';
import {MaterialPurpose} from './MaterialPurpose';
import {ReviewAssist} from './ReviewAssist';
import {SelectedProofBatch,ProofBatch,ProofSuggestions,ProofSourceText,suggestedText,useProofread} from './ProofreadUI';
import {formatTime} from './TimeLabel';
import {AudioLink,SegmentTiming,useTranscriptAudio} from './TranscriptAudio';
import {materialState} from './LessonWorkflow';
import {Empty,FileIcon,Modal} from './UI';
import type {CloudJob,LessonData,ProofEdit,ProofSpan,Segment} from './types';

const api=window.noteAssistant;

export function ReviewPage({data,revision=0,onSaved,onError,onCopied,materialId,focusSegment,registerFlush,registerBackground,onLaunch,onShowJob,onDelete}:{data:LessonData;revision?:number;onSaved:(data:LessonData)=>void;onError:(error:unknown)=>void;onCopied:(segment:Segment)=>Promise<void>;materialId?:string;focusSegment?:string;registerBackground:(allowed:boolean)=>void;registerFlush:(flush:()=>Promise<boolean>)=>void;onLaunch:(p:Record<string,unknown>)=>Promise<void>;onShowJob:(job:CloudJob)=>Promise<void>;onDelete:(params:Record<string,unknown>)=>Promise<void>}) {
  const materials=learningMaterials(data);
  const [audioDock,setAudioDock]=useState<HTMLElement|null>(null),[actionsDock,setActionsDock]=useState<HTMLElement|null>(null);
  useEffect(()=>{setAudioDock(document.getElementById('review-audio-dock'));setActionsDock(document.getElementById('review-actions-dock'));},[]);
  const [selected,setSelected]=useState(materialId||materials[0]?.id||'');
  const [onlyIssues,setOnlyIssues]=useState(true);
  const [segmentId,setSegmentId]=useState('');
  const [jumpRequest,setJumpRequest]=useState(0);
  const [segmentDraft,setSegmentDraft]=useState<{id:string;version:number;text:string}|null>(null);
  const [busy,setBusy]=useState(false);
  const [comparison,setComparison]=useState('');
  const [reviewMode,setReviewMode]=useState<'all'|'single'>('all');
  const [slideDrafts,setSlideDrafts]=useState<Record<string,string>>({});
  const [slideSearch,setSlideSearch]=useState('');
  const [slideNotice,setSlideNotice]=useState('');
  const [onlyConfirm,setOnlyConfirm]=useState(false);
  const [removed,setRemoved]=useState<{id:string;page:string;text:string;version:number}[]>([]);
  const [pendingRemoval,setPendingRemoval]=useState<Segment|null>(null);
  const material=materials.find(m=>m.id===selected)||materials[0];
  useEffect(()=>{setSelected(materialId||learningMaterials(data)[0]?.id||'');setPendingRemoval(null);},[materialId,data.lesson.id]);
  useEffect(()=>{let active=true;setRemoved([]);setPendingRemoval(null);if(!material)return;void api.request<{id:string;page:string;text:string;version:number}[]>('review.removed',{materialId:material.id}).then(rows=>{if(active)setRemoved(rows);}).catch(()=>{});return()=>{active=false;};},[material?.id,material?.segments.length]);
  useEffect(()=>{setSlideDrafts({});setSlideSearch('');setSlideNotice('');setReviewMode('all');setOnlyIssues(true);const referenceIssues=!!material?.materialRole&&material.materialRole.role!=='lecture'&&(material?.segments||[]).some(span=>span.text.includes('〔?〕')||span.text.split('【图片与图表识别】')[0].includes('待确认'));setOnlyConfirm((material?.segments.length||0)>200||referenceIssues);},[material?.id]);
  const batchSupported=!!material&&['slides','audio','text','pdf'].includes(material.kind)&&material.segments.length>0;
  const bulk=batchSupported&&reviewMode==='all'&&(material?.kind==='slides'||(material?.segments.length||0)>1);
  useEffect(()=>{if(!focusSegment)return;setOnlyIssues(false);setOnlyConfirm(false);setSegmentId(focusSegment);},[focusSegment,material?.id]);
  const isSlides=material?.kind==='slides',unit=isSlides?'页':'段';
  const proof=useProofread({material,data,revision,onSaved,onError});
  const proofSpans=useMemo(()=>new Map((proof.review?.segments||[]).map(span=>[span.segmentId,span])),[proof.review]);
  async function acceptReview(edit:ProofEdit,span:ProofSpan,finish:boolean){
    if(!proof.review)return;
    setBusy(true);
    try{
      await api.request('proofread.accept_review',{jobId:proof.review.jobId,segmentId:span.segmentId,editId:edit.id,expectedVersion:span.expectedVersion,expectedSuggestion:edit.suggestedAfter??null,finish});
      await proof.refresh();
      onSaved(await refreshScoped());
    }catch(error){onError(error);}finally{setBusy(false);}
  }
  const playback=useTranscriptAudio(material,data);
  const blocked=busy||proof.working||automationBusy(material);
  const recording=material?.linkedAudioId?data.materials.find(m=>m.id===material.linkedAudioId&&m.kind==='audio'):undefined;
  const lectureMaterial=material?.materialRole?.role==='lecture';
  const slideText=(span:Segment)=>slideDrafts[span.id]??span.text;
  const hasSlideText=(span:Segment)=>!!slideText(span).replace(/^备注[：:]\s*$/gm,'').trim();
  const rowDone=(span:Segment)=>!!span.reviewed&&slideText(span)===span.text&&hasSlideText(span);
  const doubtful=(value:string)=>value.includes('〔?〕')||value.split('【图片与图表识别】')[0].includes('待确认');
  const referencePending=(span:Segment)=>doubtful(slideText(span))||!!proofSpans.get(span.id)?.edits.some(e=>e.state==='pending');
  const needsConfirm=(span:Segment)=>lectureMaterial?(!span.reviewed||doubtful(slideText(span))||!!proofSpans.get(span.id)?.edits.some(e=>e.state==='pending')):referencePending(span);
  const matchingSegments=(material?.segments||[]).filter(span=>!onlyConfirm||needsConfirm(span));
  const rawSegment=material?.segments.find(s=>s.id===segmentId)||material?.segments[0];
  const segment=rawSegment&&(!onlyConfirm||needsConfirm(rawSegment))?rawSegment:matchingSegments[0];
  const draft=segment&&segmentDraft?.id===segment.id&&segmentDraft.version===segment.version?segmentDraft.text:segment?.text||'';
  const setDraft=(text:string)=>{if(segment)setSegmentDraft({id:segment.id,version:segment.version,text});};
  const dirty=bulk?!!material?.segments.some(span=>slideText(span)!==span.text):!!segment&&draft!==segment.text;
  const isTextMaterial=!!material&&material.kind==='text';
  const isTxtMaterial=isTextMaterial&&material?.sourceKind!=='audio';
  const pageScoped=!!material&&(material.kind==='slides'||material.kind==='pdf');
  const wholeText=isTextMaterial&&(material?.segments.length||0)===1;
  const deleteLabel=wholeText?'移除全文':`删除本${pageScoped?'页':'段'}`;
  const emptyText=isTxtMaterial&&!(material?.segments.length);
  const emptyTextHint='这份文字当前没有可校对片段，可能已全部移除。可在上方“已移除的全文”中恢复，恢复后需要重新确认。';
  const removedKind=isTextMaterial&&!(material?.segments.length)?'全文':pageScoped?'页面':'片段';
  const noMatch=!!material&&!bulk&&onlyConfirm&&material.segments.length>0&&!matchingSegments.length;
  const hasAiMarks=!!proof.review?.segments.some(span=>span.edits.some(edit=>edit.state!=='ignored'));
  async function groupByTextbook(){
    if(!material)return;
    setBusy(true);
    try{
      const result=await api.request<{units:number}>('review.group_sections',{materialId:material.id});
      onSaved(await api.request<LessonData>('lesson.get',{lessonId:data.lesson.id}));
      setSlideNotice('已按教材结构重新划分为 '+result.units+' 个单元，请重新确认文字。');
    }catch(error){onError(error);}finally{setBusy(false);}
  }
  async function removeSegment(span:Segment){
    if(dirty){onError(new Error('有未保存修改，请先保存后再移除'));return;}
    if(wholeText){setPendingRemoval(span);return;}
    await performRemove(span);
  }
  async function performRemove(span:{id:string;version:number}){
    if(dirty){onError(new Error('有未保存修改，请先保存后再移除'));return;}
    setBusy(true);
    try{onSaved(await api.request<LessonData>('review.segment_remove',{segmentId:span.id,expectedVersion:span.version}));setRemoved(await api.request('review.removed',{materialId:material!.id}));}
    catch(error){onError(error);}finally{setBusy(false);}
  }
  async function confirmRemove(){
    if(!pendingRemoval||busy)return;
    await performRemove(pendingRemoval);
    setPendingRemoval(null);
  }
  async function restoreSegment(span:{id:string;version:number}){
    setBusy(true);
    try{onSaved(await api.request<LessonData>('review.segment_restore',{segmentId:span.id,expectedVersion:span.version}));setRemoved(await api.request('review.removed',{materialId:material!.id}));}
    catch(error){onError(error);}finally{setBusy(false);}
  }
  const unitRanges=(title:string)=>{
    const spans=(material?.segments||[]).filter(span=>span.sectionTitle===title&&span.start!==undefined&&span.end!==undefined).sort((a,b)=>(a.start!-b.start!));
    const ranges:{start:number;end:number}[]=[];
    for(const span of spans){const last=ranges[ranges.length-1];if(last&&span.start!-last.end<1.5)last.end=Math.max(last.end,span.end!);else ranges.push({start:span.start!,end:span.end!});}
    return ranges;
  };
  async function refreshScoped(){
    if(!material)return data;
    const next=await api.request<LessonData>('lesson.get',{lessonId:data.lesson.id,segmentsFor:material.id});
    return mergeScoped(next);
  }
  function mergeScoped(next:LessonData):LessonData{
    return {...data,lesson:next.lesson,automaticNotes:next.automaticNotes,blocks:next.blocks,materials:data.materials.map(old=>{
      const fresh=next.materials.find(item=>item.id===old.id);if(!fresh)return old;
      return fresh.segments.length?fresh:{...fresh,segments:old.segments,archivedSegments:old.archivedSegments};
    })};
  }
  async function saveBeforeLeaving(){
    if(busy||proof.working){onError(new Error('正在保存修改，请稍后再切换'));return false;}
    if(!dirty||!material)return true;
    setBusy(true);
    try{
      if(bulk){const next=await api.request<LessonData>('material.review',{materialId:material.id,confirm:false,segments:material.segments.map(span=>({segmentId:span.id,text:slideText(span),expectedVersion:span.version}))});onSaved(mergeScoped(next));setSlideDrafts({});}
      else if(segment){await api.request('segment.save',{segmentId:segment.id,text:draft,expectedVersion:segment.version});onSaved(await refreshScoped());}
      return true;
    }catch(e){onError(e);return false;}finally{setBusy(false);}
  }
  useEffect(()=>{registerFlush(saveBeforeLeaving);return()=>registerFlush(async()=>true);},[dirty,busy,proof.working,material,segment,draft,bulk,slideDrafts]);
  useEffect(()=>{registerBackground(!dirty&&!busy&&!proof.working);return()=>registerBackground(true);},[dirty,busy,proof.working]);
  async function save(confirm=false) {
    if(!segment)return;
    setBusy(true);
    try {
      let current=segment;
      if(dirty)current=await api.request<Segment>('segment.save',{segmentId:segment.id,text:draft,expectedVersion:segment.version});
      if(confirm)await api.request('segment.confirm',{segmentId:segment.id,expectedVersion:current.version});
      onSaved(await refreshScoped());
    } catch(error){onError(error);}finally{setBusy(false);}
  }
  async function selectMaterial(id:string) {
    if(!await saveBeforeLeaving())return;
    setSelected(id);setSegmentId('');
  }
  async function saveSlides(confirm=false){
    if(!material)return;setBusy(true);
    try{
      const result=await api.request<LessonData>('material.review',{materialId:material.id,confirm,segments:material.segments.map(span=>({segmentId:span.id,text:slideText(span),expectedVersion:span.version}))});
      const updated=result.materials.find(item=>item.id===material.id)!;
      const pending=updated.segments.filter(span=>!span.reviewed).length;
      onSaved(result);setSlideDrafts({});setSlideNotice(confirm?`已确认 ${updated.segments.length-pending} ${unit}文字${pending?`；另有 ${pending} ${unit}待补充或校对`:''}。`:`整份${isSlides?'课件':'资料'}的修改已保存。`);
    }catch(error){onError(error);}finally{setBusy(false);}
  }
  async function finishSlide(span:Segment){
    if(busy||proof.working)return;
    const text=slideText(span);
    if(!text.trim()){onError(new Error('空白内容不能标为已校对'));return;}
    setBusy(true);
    try{
      let current=span;
      if(text!==span.text)current=await api.request<Segment>('segment.save',{segmentId:span.id,text,expectedVersion:span.version});
      await api.request('segment.confirm',{segmentId:span.id,expectedVersion:current.version});
      setSlideDrafts(prev=>{const next={...prev};delete next[span.id];return next;});
      setSlideNotice('这一段已校对');
      onSaved(await refreshScoped());
    }catch(error){onError(error);}finally{setBusy(false);}
  }
  const referenceToCheck=(material?.segments||[]).filter(referencePending).length;
  const pendingEditsExist=!!proof.review?.segments.some(s=>s.edits.some(e=>e.state==='pending'));
  async function changeReviewMode(mode:'all'|'single'){
    if(!await saveBeforeLeaving())return;
    setReviewMode(mode);setSlideDrafts({});setSlideNotice('');
  }
  async function toggleOnlyConfirm(on:boolean){
    if(!material)return;
    if(bulk){setOnlyConfirm(on);return;}
    const candidates=material.segments.filter(span=>!on||needsConfirm(span));
    const target=candidates.find(span=>span.id===segmentId)||candidates[0];
    if((target?.id||'')!==(segment?.id||'')){
      if(!await saveBeforeLeaving())return;
      setOnlyConfirm(on);
      setSegmentId(target?.id||'');
      return;
    }
    setOnlyConfirm(on);
    if(target&&target.id!==segmentId)setSegmentId(target.id);
  }
  const sectionRanges=useMemo(()=>{const map=new Map<string,{start:number;end:number;count:number}>();for(const span of material?.segments||[]){const title=span.sectionTitle;if(!title||span.start===undefined)continue;const item=map.get(title)||{start:span.start,end:span.end??span.start,count:0};item.start=Math.min(item.start,span.start);item.end=Math.max(item.end,span.end??item.end);item.count++;map.set(title,item);}return map;},[material?.segments]);
  const visibleSegments=useMemo(()=>(material?.segments||[]).filter(span=>(!onlyConfirm||needsConfirm(span))&&(!onlyIssues||!pendingEditsExist||lectureMaterial&&!span.reviewed||proofSpans.get(span.id)?.edits.some(e=>e.state==='pending'))&&(!slideSearch||[span.page,span.original,slideText(span)].some(value=>value.toLocaleLowerCase().includes(slideSearch.toLocaleLowerCase())))),[material?.segments,lectureMaterial,onlyConfirm,onlyIssues,pendingEditsExist,proofSpans,slideSearch,slideDrafts]);
  const listRef=useRef<HTMLDivElement>(null);
  const pageElement=()=>listRef.current?.closest<HTMLElement>('.page')??null;
  const [margin,setMargin]=useState(0);
  useLayoutEffect(()=>{
    const list=listRef.current,page=pageElement();
    if(!bulk||!list||!page)return;
    // The workflow, search and AI tools can all expand above the first row.
    const measure=()=>setMargin(Math.round(list.getBoundingClientRect().top-page.getBoundingClientRect().top+page.scrollTop));
    const observer=new ResizeObserver(measure);
    measure();
    for(let el:HTMLElement|null=list;el&&el!==page;el=el.parentElement){
      for(let prev=el.previousElementSibling;prev;prev=prev.previousElementSibling)observer.observe(prev);
    }
    observer.observe(page);
    return ()=>observer.disconnect();
  },[bulk,material?.id,proof.review,removed.length,slideNotice]);
  const rowVirtualizer=useVirtualizer({count:bulk?visibleSegments.length:0,getScrollElement:pageElement,scrollMargin:margin,estimateSize:()=>360,overscan:3,getItemKey:index=>visibleSegments[index]?.id||index});
  // A virtual row can be taller than the viewport. Its recycled pixel offset
  // is not a reading position: it can put the next suggestion above the fold.
  const anchor=useRef<{id:string;next?:string;inset:number;scroll:number}|null>(null);
  function rememberRow(target:EventTarget){
    if(!(target instanceof Element)||!target.closest('button'))return;
    const row=target.closest<HTMLElement>('[data-index]'),list=pageElement();
    if(!row||!list)return;
    const index=Number(row.dataset.index),top=list.getBoundingClientRect().top;
    anchor.current={id:visibleSegments[index].id,next:visibleSegments[index+1]?.id,
      inset:Math.max(0,row.getBoundingClientRect().top-top),scroll:list.scrollTop};
  }
  useLayoutEffect(()=>{
    const a=anchor.current,list=pageElement();
    if(!a||!list)return;
    if(!blocked)anchor.current=null;
    if(visibleSegments.some(s=>s.id===a.id))return;
    anchor.current=null;
    const index=visibleSegments.findIndex(s=>s.id===a.next);
    if(index<0||Math.abs(list.scrollTop-a.scroll)>2&&list.scrollTop+list.clientHeight<list.scrollHeight-2)return;
    const next=document.getElementById('slide-review-'+a.next);
    if(next)list.scrollTop+=next.getBoundingClientRect().top-list.getBoundingClientRect().top-a.inset;
    else rowVirtualizer.scrollToIndex(index,{align:'start'});
  },[visibleSegments,blocked]);
  // Only explicit navigation should jump. A shorter queue isn't navigation.
  useEffect(()=>{
    if(!bulk||!segmentId)return;
    const index=visibleSegments.findIndex(span=>span.id===segmentId);
    if(index>=0){
      rowVirtualizer.scrollToIndex(index,{align:'start'});
    }
  },[segmentId,bulk,material?.id,focusSegment,jumpRequest]);
  const todo=material?.segments.filter(needsConfirm)||[];
  const [picks,setPicks]=useState<Map<string,string>>(new Map());
  const scope=bulk?visibleSegments:segment?[segment]:[];
  const ready:ProofSpan[]=[];
  const candidates=scope.flatMap(s=>{
    const span=proofSpans.get(s.id);
    if(!span||span.stale||s.reviewed||s.version!==span.expectedVersion)return [];
    if(span.acceptedOnly)ready.push(span);
    return span.edits.flatMap(edit=>{
      if(!edit.id||edit.state!=='pending')return [];
      const replacement=suggestedText(edit);
      if(replacement===undefined||replacement===edit.before)return [];
      const choice={editId:edit.id,segmentId:s.id,expectedVersion:s.version,expectedSuggestion:edit.suggestedAfter??null,replacement};
      return [{choice,token:JSON.stringify(choice),format:edit.formatOnly}];
    });
  });
  const tokens=new Map(candidates.map(r=>[r.choice.editId,r.token]));
  const picked=candidates.filter(r=>picks.get(r.choice.editId)===r.token);
  const formats=candidates.filter(r=>r.format);
  // Virtual rows unmount when scrolled off screen. Only forget selections
  // that actually left the filtered scope or whose proposal changed.
  useEffect(()=>{
    if(picks.size!==picked.length)setPicks(new Map(picked.map(r=>[r.choice.editId,r.token])));
  },[picks,picked.length]);
  const selection={available:new Set(tokens.keys()),picked:new Set(picked.map(r=>r.choice.editId)),toggle:(id:string)=>{
    setPicks(prev=>{
      const next=new Map(prev);
      if(next.has(id))next.delete(id);else if(tokens.has(id))next.set(id,tokens.get(id)!);
      return next;
    });
  }};
  async function acceptMany(mode:'picked'|'formats'|'ready'){
    if(!proof.review||blocked||dirty)return;
    const rows=mode==='formats'?formats:picked;
    const params=mode==='ready'?{finishAccepted:Object.fromEntries(ready.map(s=>[s.segmentId,s.expectedVersion]))}
      :{selected:rows.map(r=>r.choice)};
    setBusy(true);
    try{
      await api.request('proofread.accept_review',{jobId:proof.review.jobId,...params});
      setPicks(new Map());
      await proof.refresh();
      onSaved(await refreshScoped());
      setSlideNotice(mode==='ready'?'已完成 '+ready.length+' 段，文字未改':'已接受 '+rows.length+' 条建议');
    }catch(error){onError(error);}finally{setBusy(false);}
  }
  function firstPending(){
    setSlideSearch('');setOnlyConfirm(true);setOnlyIssues(false);
    requestAnimationFrame(()=>{
      listRef.current?.scrollIntoView({block:'start'});
    });
  }
  if(!material)return <Empty icon={<FileCheck size={29}/>} title="先导入本课资料" text="支持录音、转写文字、课件和照片。文字提取后可在这里左右对照校对。"/>;
  const asset='study-asset://material/'+material.id;
  const batchSpans=bulk?visibleSegments.flatMap(s=>{
    const span=proofSpans.get(s.id);
    return !s.reviewed&&span&&!doubtful(s.text)?[span]:[];
  }):[];
  const selectionBar=picked.length>0?<div className="slide-bulk-footer inline-selection">
    <span aria-live="polite"><strong>已选 {picked.length} 条</strong>　{dirty?'请先保存文字或取消选择':'仅完成没有其他疑问的段落'}</span>
    <div className="review-buttons">
      <button disabled={blocked} onClick={()=>setPicks(new Map())}>取消选择</button>
      <button className="primary" disabled={blocked||dirty} onClick={()=>void acceptMany('picked')}><Check size={15}/>接受所选（{picked.length}）</button>
    </div>
  </div>:null;
  const quickActions=<>
    {formats.length>0&&<button className="small" disabled={blocked||dirty} onClick={()=>void acceptMany('formats')} title="只处理当前范围内可确定的规范大小写和全角字母">直接接受规范写法（{formats.length}）</button>}
    {ready.length>0&&<button className="small" disabled={blocked||dirty} onClick={()=>void acceptMany('ready')} title="只确认当前范围内建议已全部采用、没有疑问的段落，文字不变">完成已采用段落（{ready.length}）</button>}
  </>;
  const bulkBar=selectionBar??<div className="slide-bulk-footer"><span className="muted" title={isSlides?'包括搜索时未显示的全部课件页；空白页不会自动确认。':'包括搜索时未显示的全部片段；未处理的 AI 建议需先接受、忽略或标记待确认。'}>{lectureMaterial?<><strong aria-live="polite">剩余 {todo.length} 段</strong>　<button className="small" disabled={blocked||!todo.length} onClick={firstPending}>首个待确认</button></>:'整份资料操作'}{slideNotice&&<span role="status" className="review-status"> · {slideNotice}</span>}</span>{quickActions}{proof.review&&<SelectedProofBatch key={material.id+proof.review.jobId} spans={batchSpans} disabled={blocked||dirty} decide={proof.decide}/>}<div className="review-buttons"><button disabled={blocked||!dirty} onClick={()=>void saveSlides()}>保存整份修改</button><button className="primary" disabled={blocked||!material.segments.some(hasSlideText)} onClick={()=>void saveSlides(true)}><Check size={15}/>{isSlides?'确认整份文字页':'确认整份文字片段'}</button></div></div>;
  return <div>
    {!bulk&&selectionBar&&(actionsDock?createPortal(selectionBar,actionsDock):selectionBar)}
    {!bulk&&!selectionBar&&(ready.length>0||formats.length>0)&&<div className="review-buttons">{quickActions}</div>}
    <div className="review-heading"><h1>资料校对</h1><select className="material-picker" aria-label="选择校对资料" value={material.id} onChange={e=>void selectMaterial(e.target.value)}>{materials.map(m=><option key={m.id} value={m.id}>{m.name}</option>)}</select><span className="file-state">{materialState(material)}</span><span className="import-time">导入于 {formatTime(material.created)}</span><button className="small danger-text" disabled={busy||proof.working} onClick={()=>void onDelete({kind:'material',materialId:material.id})}><Trash2 size={15}/>删除资料</button></div>
    <details className="review-purpose"><summary>资料用途与使用范围（一般不用改）</summary><MaterialPurpose key={material.id} material={material} disabled={blocked||dirty} onSaved={onSaved} onError={onError}/></details>
    {(material.kind==='pdf'||material.kind==='slides')&&<div className="pdf-recognition-hint"><span>{material.kind==='pdf'?`PDF 中有 ${material.pdfInfo?.visualPages||0} 页图形，${material.pdfInfo?.needsRecognition||0} 页待识别。`:`已直接提取 ${material.visualInfo?.nativeCharts||0} 个原生图表；课件含 ${material.visualInfo?.imageCount||0} 个图片或图形识别对象（含 ${material.visualInfo?.vectorPages||0} 页曲线与图形快照），${material.visualInfo?.needsRecognition||0} 页待识别。`}{!!material.visualInfo?.warningCount&&`另有 ${material.visualInfo.warningCount} 处图示无法完整提取，已在原页文字中标记。`}图表说明会参与后续校对与笔记生成。</span>{!!(material.pdfInfo?.pages||material.visualInfo?.imageCount)&&!automationBusy(material)&&<button className="primary small" disabled={busy||dirty} onClick={()=>void onLaunch({action:'image',materialId:material.id})}>{material.pdfInfo?.needsRecognition||material.visualInfo?.needsRecognition?'补充图片与图表识别':'重新读取图片与图表'}</button>}</div>}
    {lectureMaterial&&!material.pipeline&&!proof.review&&material.segments.some(span=>span.text.trim())&&<section className="automation-review" aria-label="AI 预校对入口"><div className="automation-heading"><strong>还没有 AI 预校对</strong><span>先让软件清理一遍文字，再人工确认剩余疑点</span></div><div className="review-buttons"><button className="small" disabled={blocked||dirty} onClick={()=>void onLaunch({action:'proofread',materialId:material.id})}>开始 AI 预校对</button></div></section>}
    <AutomationReview material={material} review={proof.review} onlyIssues={onlyIssues} onToggle={()=>setOnlyIssues(v=>!v)} disabled={blocked||dirty} onRetry={()=>void onLaunch({action:'proofread',materialId:material.id})}/>
    <details className="review-tools" open={material.sourceKind==='audio'&&!material.segments.length||undefined}><summary>录音与 AI 处理选项</summary><div className="review-tool-actions">{(recording||material.kind==='image'||material.kind==='pdf'||material.kind==='slides'&&!!material.visualInfo?.imageCount)&&!material.original_cleared&&<button disabled={blocked||dirty} onClick={()=>void onLaunch({action:recording?'audio':'image',materialId:material.id})}>{recording?'重新转写录音':material.kind==='pdf'?'重新识别PDF文字与图表':material.kind==='slides'?'重新识别课件图片':'识别图片'}</button>}{material.kind==='text'&&material.segments.length===1&&<button disabled={blocked||dirty} onClick={()=>void api.request<LessonData>('review.split',{materialId:material.id,expectedVersion:material.segments[0].version}).then(onSaved).catch(onError)}>按换行或句号拆为多段</button>}</div><AudioLink onDelete={onDelete} material={material} data={data} disabled={blocked||dirty} onSaved={onSaved} onError={onError}/></details>
    {audioDock?createPortal(playback.controls,audioDock):playback.controls}
    {!lectureMaterial&&material&&<p className="review-message">这是参考文字（课件或教材），文字基本是对的，不需要逐字校对；这里只列出可能有识别问题的片段{referenceToCheck?`（${referenceToCheck} 处）`:'（当前没有）'}，其余保持原文。生成笔记只要求课堂转写全部确认。</p>}{!!removed.length&&<details className="removed-segments" open={emptyText&&removed.length>0||undefined}><summary>已移除的{removedKind}（{removed.length}，可恢复）</summary><p className="muted">恢复后会重新回到正文，并需要重新确认。</p>{removed.map(span=><div className="removed-row" key={span.id}><span>{span.page} · {(span.text||'').slice(0,60)||'（无文字）'}</span><button className="small" disabled={busy} onClick={()=>void restoreSegment(span)}>恢复</button></div>)}</details>}{hasAiMarks&&<div className="proofread-legend" aria-label="AI 校对标注说明"><del>原表述</del><strong>AI 更改建议</strong><span>删除线标原词；加粗底色标建议。待核验建议保留原文。</span></div>}<ProofBatch review={proof.review} disabled={blocked||dirty} onDecide={proof.decide}/>
    {lectureMaterial&&material&&proof.review&&<ReviewAssist key={material.id} material={material} review={proof.review} disabled={blocked||dirty||proof.working} decide={proof.decide} onLaunch={onLaunch} onSaved={onSaved} onError={onError} lessonId={data.lesson.id} refresh={proof.refresh}/>}
    {material.error&&<div className="warning">{material.error}</div>}
    {recording&&<AudioTaskStatus material={material} onShow={onShowJob} onError={onError}/>}
    {batchSupported&&material.segments.length>1||isSlides?<div className="slide-review-toolbar"><div className="side-tabs"><button className={bulk?'active':''} disabled={busy||proof.working} onClick={()=>void changeReviewMode('all')}>整份校对</button><button className={!bulk?'active':''} disabled={busy||proof.working} onClick={()=>void changeReviewMode('single')}>{isSlides?'逐页校对':'逐段校对'}</button></div><label className="checkbox-row compact"><input type="checkbox" checked={onlyConfirm} onChange={e=>void toggleOnlyConfirm(e.target.checked)}/>只看需确认（{material.segments.filter(needsConfirm).length}）</label><span className="muted">共 {material.segments.length} {unit} · {material.segments.filter(span=>span.reviewed).length} {unit}已确认</span><span className="muted proofread-howto">勾选修改建议，点击顶部“接受所选”。没有具体改法的疑问请核对原话。</span></div>:null}
    {bulk?<>
      <p className="review-message">{isSlides?'一次浏览整份课件，集中修改后确认全部文字页。未提取出文字的图表页保留待校对；每页仍保留独立出处。':playback.audio?'逐段集中校对，保存或确认全部片段；回听使用本段起止时间，尚未对齐的段落需补充时间。':'逐段集中校对，保存或确认全部片段；未处理的 AI 建议需先接受、忽略或标记待确认。'}</p>
      <div className="slide-bulk-controls"><input aria-label={isSlides?'查找课件文字':'查找资料文字'} placeholder={isSlides?'查找课件文字':'查找资料文字'} value={slideSearch} onChange={e=>setSlideSearch(e.target.value)}/><select aria-label={isSlides?'跳转课件页':'跳转资料片段'} value="" onChange={e=>{setSlideSearch('');setOnlyIssues(false);setOnlyConfirm(false);setSegmentId(e.target.value);setJumpRequest(n=>n+1);}}><option value="">{isSlides?'跳转到某页…':'跳转到某段…'}</option>{material.segments.map(span=><option value={span.id} key={span.id}>{span.page}{!hasSlideText(span)?' · 待补充文字':''}</option>)}</select></div>
      <div className={'slide-bulk-list'+(lectureMaterial?' lecture-queue':'')} ref={listRef} onClickCapture={e=>rememberRow(e.target)}><div style={{height:rowVirtualizer.getTotalSize(),position:'relative'}}>{rowVirtualizer.getVirtualItems().map(virtualRow=>{const span=visibleSegments[virtualRow.index];return <div key={span.id} data-index={virtualRow.index} ref={rowVirtualizer.measureElement} style={{position:'absolute',top:0,left:0,width:'100%',transform:'translateY('+(virtualRow.start-margin)+'px)'}}><section className={'slide-review-row'+(playback.current===span.id?' playing-segment':'')} key={span.id} id={'slide-review-'+span.id}><div className="slide-row-heading"><h2>{span.page}</h2>{span.sectionTitle&&<span className="section-tag" title={'本单元共 '+((sectionRanges.get(span.sectionTitle)||{count:0}).count)+' 段'}>{span.sectionTitle}</span>}{playback.audio&&span.sectionTitle&&sectionRanges.get(span.sectionTitle)&&<button className="small section-play" onClick={()=>void playback.playSequence(unitRanges(span.sectionTitle!))}>回听本单元</button>}<button className="small danger-text" disabled={blocked||dirty} onClick={()=>void removeSegment(span)}>{deleteLabel}</button><button className="small" style={rowDone(span)?{opacity:.6}:undefined} disabled={busy||proof.working} onClick={()=>void finishSlide(span)}>校对完成</button><span className={'review-status '+(span.reviewed&&slideText(span)===span.text&&hasSlideText(span)?'ok':'todo')}>{span.reviewed&&slideText(span)===span.text?(span.reviewMode==='automatic'?'软件已处理':'已校对'):!hasSlideText(span)?'未提取出文字 · 待补充':proofSpans.get(span.id)?.acceptedOnly?'建议已全部采用 · 待完成':'待校对'}</span></div><div className="review-grid"><div className="slide-original">{material.kind==='pdf'&&<img className="pdf-page-preview" loading="lazy" src={'study-asset://pdf-page/'+span.id} alt={span.page+' 原PDF页面'}/>}<span className="muted">{isSlides?'提取原文与备注':'输入原文'}</span><div className="preserve-text"><ProofSourceText span={proofSpans.get(span.id)} text={span.original||'本页没有可提取的文字，可能是图片或图表。请对照原课件补充可确认的内容。'}/>
</div></div><label className="slide-edit">可编辑文字<textarea aria-label={span.page+' 校对文字'} value={slideText(span)} disabled={blocked} onChange={e=>{const next={...slideDrafts};if(e.target.value===span.text)delete next[span.id];else next[span.id]=e.target.value;setSlideDrafts(next);setSlideNotice('');}} placeholder="在这里集中修订本段文字"/></label></div>{playback.audio&&['audio','text'].includes(material.kind)&&<SegmentTiming span={span} enabled disabled={blocked||dirty} playDisabled={blocked} onPlay={playback.play} onSaved={onSaved} onError={onError} lessonId={data.lesson.id}/>}<ProofSuggestions selection={selection} span={proofSpans.get(span.id)} disabled={blocked||dirty} onDecide={proof.decide} onAcceptReview={acceptReview}/></section></div>;})}</div>{!visibleSegments.length&&<p className="muted">{slideSearch?'没有找到匹配的文字。':`当前筛选下没有可显示的${unit}。`}</p>}</div>
      {actionsDock?createPortal(bulkBar,actionsDock):bulkBar}
    </>:<div className="review-grid"><section className="review-panel"><div className="panel-title"><span>参考资料</span><FileIcon kind={material.kind}/></div>
      {material.kind==='image'?(material.original_cleared?<div className="reference-text muted">原照片的本机副本已在校对后清除，用户原文件保留。<p className="preserve-text">{segment?.original}</p></div>:<img className="reference-image" src={asset} alt={material.name}/> ) : material.kind==='pdf'?<img className="pdf-page-preview" src={'study-asset://pdf-page/'+segment?.id} alt={'原 PDF 页面 · '+segment?.page}/>:material.kind==='audio'?<><label className="audio-comparison">对照上传文字<select aria-label="对照上传文字" value={comparison} onChange={e=>setComparison(e.target.value)}><option value="">新转写原文</option>{data.materials.filter(m=>m.kind==='text').map(m=><option key={m.id} value={m.id}>{m.name}</option>)}</select></label>{comparison?<div className="reference-text">{data.materials.find(m=>m.id===comparison)?.segments.map(s=>s.text).join('\n')}</div>:segment?<div className="reference-text"><ProofSourceText text={segment.original} span={proofSpans.get(segment.id)}/></div>:<div className="reference-text muted">录音保存在本机。每次点击重新转写都会提交新任务；采用后按时间片段校对。</div>}</>:noMatch?<div className="reference-text muted">当前筛选没有需确认的{unit}。</div>:emptyText?<div className="reference-text muted">{emptyTextHint}</div>:<div className="reference-text"><ProofSourceText text={segment?.original||'本页未提取到可用文字，需要图片识别或人工填写。'} span={proofSpans.get(segment?.id||'')}/></div>}
      {material.kind==='slides'&&<div className="review-message">这里展示从 PPTX 提取的文字及备注。完整原页对照可导入课件的 PDF 副本。</div>}
    </section><section className="review-panel"><div className="panel-title"><span>可编辑结果</span><span className={'review-status '+(segment?.reviewed&&!dirty?'ok':'todo')}>{segment?.reviewed&&!dirty?<><Check size={14}/>已校对</>:<><Pencil size={14}/>待校对</>}</span></div>
      <div className="review-editor">{material.segments.length>1&&<select className="segment-picker" aria-label="选择资料页" value={segment?.id||''} disabled={!matchingSegments.length} onChange={e=>{const id=e.target.value;void saveBeforeLeaving().then(ok=>{if(ok)setSegmentId(id);});}}>{!matchingSegments.length&&<option value="">当前筛选没有需确认的{unit}</option>}{matchingSegments.map(s=><option key={s.id} value={s.id}>{s.page}{s.reviewed?' · 已校对':''}</option>)}</select>}
        {segment?<>{playback.audio&&['audio','text'].includes(material.kind)&&<SegmentTiming span={segment} enabled={!!playback.audio} disabled={blocked||dirty} playDisabled={blocked} onPlay={playback.play} onSaved={onSaved} onError={onError} lessonId={data.lesson.id}/>}<ProofSuggestions selection={selection} span={proofSpans.get(segment.id)} disabled={blocked||dirty} onDecide={proof.decide} onAcceptReview={acceptReview}/><textarea aria-label="校对文字" disabled={blocked} value={draft} onChange={e=>setDraft(e.target.value)} placeholder={material.kind==='image'?'可以识别图片，也可手动填写照片中的文字。':'检查并修改识别文字'}/><div className="review-buttons"><button className={segment.reviewed&&!dirty?undefined:'primary'} style={segment.reviewed&&!dirty?{opacity:.6}:undefined} disabled={blocked||!draft.trim()} onClick={()=>void save(true)}><Check size={15}/>校对完成</button><button disabled={blocked||!segment.reviewed||dirty} onClick={()=>void onCopied(segment)}>复制到笔记</button><button className="small danger-text" disabled={blocked||dirty} onClick={()=>void removeSegment(segment)}>{deleteLabel}</button></div></>:<p className="muted">{emptyText?emptyTextHint:noMatch?`当前筛选没有需确认的${unit}，取消勾选“只看需确认”可查看全部内容。`:material.sourceKind==='audio'?'点击重新转写录音，预览费用后开始；结果先保存为待采用草稿。':'当前没有可校对片段，可在上方恢复入口中找到已移除的内容；恢复后需要重新确认。'}</p>}
      </div><div className="review-message">修改已确认文字后，需要重新确认；与它关联的知识块会标记出处需更新。</div>
    </section></div>}
    {pendingRemoval&&<Modal title="确认移除全文" onClose={()=>{if(!busy)setPendingRemoval(null);}} footer={<><button disabled={busy} onClick={()=>setPendingRemoval(null)}>取消</button><button className="danger" disabled={busy||dirty} onClick={()=>void confirmRemove()}>确认移除全文</button></>}><p>将移除这份文字的全部内容，移除后这里不再有可校对片段。</p><p className="modal-hint">移除后可在“已移除的全文”中恢复，恢复后需要重新确认。已有笔记正文保留，相关出处将标记待核对。</p></Modal>}
  </div>;
}
