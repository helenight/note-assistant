import {useEffect,useMemo,useRef,useState} from 'react';
import {Lightbox,useDialogFocus} from './UI';
import type {Block,CardContext,CardPage,LessonData} from './types';

const api=window.noteAssistant;
const clock=(value:number)=>{const total=Math.max(0,Math.floor(value));return String(Math.floor(total/60)).padStart(2,'0')+':'+String(total%60).padStart(2,'0');};
function parse(value:string){const fields=value.trim().replace(',','.').split(':').map(Number);if(!fields.length||fields.some(x=>!Number.isFinite(x)||x<0)||fields.slice(1).some(x=>x>=60))throw new Error('请填写 分:秒');return fields.reduce((sum,n)=>sum*60+n,0);}

// Only one card recording plays at a time, even though each card owns its
// own audio element (preload=none, so nothing is fetched until it is used).
let active:HTMLAudioElement|null=null;

export function CardLinks({block,context,audioId,data,onOpenPage,onEdit,onSaved,onError}:{block:Block;context?:CardContext;audioId?:string;data:LessonData;onOpenPage:(page:CardPage)=>void;onEdit:()=>void;onSaved:(data:LessonData)=>void;onError:(error:unknown)=>void}){
  const element=useRef<HTMLAudioElement|null>(null),queue=useRef<[number,number][]>([]),stop=useRef<number|null>(null);
  const [playing,setPlaying]=useState(false),[error,setError]=useState(''),[page,setPage]=useState<CardPage|null>(null),[feedback,setFeedback]=useState(false);
  const ranges=context?.ranges||[],pages=context?.pages||[];
  useEffect(()=>{setPage(null);setError('');setPlaying(false);},[block.id]);
  function play(list:[number,number][],label:string){
    const el=element.current;
    if(!list.length){setError(label+'没有可回听的时间段');return;}
    if(!el){setError('本课还没有绑定录音');return;}
    if(active&&active!==el)active.pause();
    active=el;queue.current=list.slice(1);stop.current=list[0][1];
    const start=()=>{el.currentTime=list[0][0];void el.play().then(()=>setPlaying(true)).catch(()=>setError('录音无法播放，请检查文件是否还在'));};
    setError('');
    if(el.readyState>=1)start();
    else{el.addEventListener('loadedmetadata',start,{once:true});el.load();}
  }
  if(!ranges.length&&!pages.length)return null;
  return <div className="card-context">
    <div className="card-context-row">
      {!!ranges.length&&<span className="card-time">课堂 {clock(ranges[0][0])}–{clock(ranges[ranges.length-1][1])}</span>}
      {!!ranges.length&&<button type="button" className="small" onClick={()=>play(ranges,'整块')}>{playing?'播放中…':'回听本卡'}</button>}
      {!!pages.length&&<span className="card-pages">相关课件：{pages.slice(0,4).map(item=><button type="button" key={item.segmentId} className={'page-chip'+(page?.segmentId===item.segmentId?' active':'')} onClick={()=>setPage(page?.segmentId===item.segmentId?null:item)} title={item.title}>{item.page}</button>)}{pages.length>4&&<span className="muted">还有 {pages.length-4} 页</span>}</span>}
      <button type="button" className="small quiet card-context-edit" onClick={onEdit}>调整关联</button>
      {audioId&&<audio ref={element} preload="none" src={'study-asset://material/'+audioId} onTimeUpdate={()=>{const el=element.current;if(!el)return;if(stop.current!==null&&el.currentTime>=stop.current){const next=queue.current.shift();if(next){el.currentTime=next[0];stop.current=next[1];void el.play();return;}el.pause();stop.current=null;setPlaying(false);}}} onPause={()=>setPlaying(false)} onEnded={()=>setPlaying(false)}/>}
    </div>
    {error&&<p role="alert" className="warning">{error}</p>}
    {feedback&&<PageFeedbackModal block={block} context={context} data={data} onClose={()=>setFeedback(false)} onSaved={onSaved} onError={onError}/>}
    {page&&<div className="card-page-panel"><div><strong>{page.page}</strong><span>{page.title}</span></div><div className="card-page-actions"><button type="button" className="small" onClick={()=>onOpenPage(page)}>打开课件页</button><button type="button" className="small quiet" onClick={()=>setFeedback(true)}>这几页不对</button>{context?.manual&&<span className="muted">手动关联</span>}</div></div>}
  </div>;
}

export function coursewarePages(data:LessonData){
  return data.materials.filter(material=>['pdf','slides','image'].includes(material.kind)&&(material.materialRole?.contentAuthority==='courseware'||material.materialRole?.displayRole==='courseware'))
    .flatMap(material=>material.segments.filter(segment=>segment.text.trim()).map(segment=>({segmentId:segment.id,materialId:material.id,page:segment.page,title:(segment.text.split('\n')[0]||segment.page).slice(0,70),score:0})));
}

function PageFeedbackModal({block,context,data,onClose,onSaved,onError}:{block:Block;context?:CardContext;data:LessonData;onClose:()=>void;onSaved:(data:LessonData)=>void;onError:(error:unknown)=>void}){
  const panel=useDialogFocus(onClose);
  const [selected,setSelected]=useState<CardPage[]>(context?.pages||[]);
  const [search,setSearch]=useState(''),[busy,setBusy]=useState(false);
  const pages=coursewarePages(data);
  const filtered=pages.filter(page=>!search.trim()||(page.page+' '+page.title).toLowerCase().includes(search.trim().toLowerCase())).slice(0,60);
  const current=new Set((context?.pages||[]).map(page=>page.segmentId));
  async function save(){
    if(!selected.length)return;
    setBusy(true);
    try{
      const rejected=(context?.pages||[]).filter(page=>!selected.some(item=>item.segmentId===page.segmentId)).map(page=>page.segmentId);
      await api.request('cardctx.feedback',{blockId:block.id,rejected});
      await api.request('cardctx.save',{blockId:block.id,ranges:context?.ranges||[],pages:selected});
      onSaved(await api.request<LessonData>('lesson.get',{lessonId:data.lesson.id}));
      onClose();
    }catch(error){onError(error);}
    finally{setBusy(false);}
  }
  return <div className="modal-backdrop" onClick={onClose}><section ref={panel} className="modal page-feedback" role="dialog" aria-modal="true" aria-label="修正本卡课件页" tabIndex={-1} onClick={e=>e.stopPropagation()}>
    <div className="modal-header"><h2>修正《{block.title}》的课件页</h2><button onClick={onClose} aria-label="关闭">×</button></div>
    <div className="modal-body">
      <p className="modal-hint">勾选 1–3 页真正与这张卡对应的课件页；保存后会记下原页不准确，并向后续页匹配提供人工样本。</p>
      <label>查找课件页<input value={search} onChange={e=>setSearch(e.target.value)} placeholder="输入页号或标题"/></label>
      <div className="card-page-options page-feedback-list">{filtered.map(page=>{const checked=selected.some(item=>item.segmentId===page.segmentId);return <label key={page.segmentId} className="checkbox-row"><input type="checkbox" checked={checked} disabled={!checked&&selected.length>=3} onChange={e=>setSelected(e.target.checked?[...selected,page].slice(0,3):selected.filter(item=>item.segmentId!==page.segmentId))}/><span>{page.page} · {page.title}{current.has(page.segmentId)?'（当前）':''}</span></label>;})}</div>
      {!filtered.length&&<p className="muted">没有匹配的课件页。</p>}
      <div className="modal-footer"><span className="muted">已选 {selected.length} / 3 页</span><button onClick={onClose}>取消</button><button className="primary" disabled={busy||!selected.length} onClick={()=>void save()}>{busy?'保存中…':'保存并记录反馈'}</button></div>
    </div>
  </section></div>;
}

type ThumbState={dataUrl?:string;error?:string};
// Data URLs are large; keep only recently viewed cards. The worker also caches
// the rendered JPEG on disk, so eviction costs one IPC round-trip, not a render.
const thumbCache=new Map<string,ThumbState>();
function rememberThumb(key:string,value:ThumbState){
  thumbCache.delete(key);thumbCache.set(key,value);
  while(thumbCache.size>120){const first=thumbCache.keys().next().value;if(first===undefined)break;thumbCache.delete(first);}
}
function CardPageThumb({page,busy,onOpen}:{page:CardPage;busy:boolean;onOpen:(page:CardPage)=>void}){
  const [state,setState]=useState<ThumbState>(()=>thumbCache.get(page.segmentId)||{});
  const figure=useRef<HTMLElement|null>(null),started=useRef(false);
  useEffect(()=>{
    if(started.current||state.dataUrl||state.error)return;
    const node=figure.current;if(!node)return;
    const load=()=>{
      if(started.current)return;started.current=true;
      const cached=thumbCache.get(page.segmentId);
      if(cached){setState(cached);return;}
      void api.request<{dataUrl:string}>('note.page_thumb',{segmentId:page.segmentId,width:640})
        .then(result=>{const next={dataUrl:result.dataUrl};rememberThumb(page.segmentId,next);setState(next);})
        .catch(error=>{const next={error:String((error as Error)?.message||'无法渲染')};rememberThumb(page.segmentId,next);setState(next);});
    };
    if(!('IntersectionObserver' in window)){load();return;}
    const observer=new IntersectionObserver(entries=>{
      if(!entries.some(entry=>entry.isIntersecting))return;
      observer.disconnect();load();
    },{rootMargin:'240px'});
    observer.observe(node);
    return()=>observer.disconnect();
  },[page.segmentId,state.dataUrl,state.error]);
  return <figure ref={figure} className="card-page-thumb">
    {state.dataUrl?<button type="button" className="thumb-open" disabled={busy} onClick={()=>void onOpen(page)} aria-label={'放大 '+page.page}><img loading="lazy" src={state.dataUrl} alt={page.page+' '+page.title}/><span>点击放大</span></button>
      :<div className="thumb-placeholder">{state.error?<span title={state.error}>无法渲染<br/><small>{page.page}</small></span>:<span>正在渲染…<br/><small>{page.page}</small></span>}</div>}
    <figcaption>{page.page}{page.title && page.title!==page.page && <span title={page.title}>{page.title}</span>}</figcaption>
  </figure>;
}
export function CardPageThumbs({pages,title}:{pages:CardPage[];title:string}){
  const [zoom,setZoom]=useState<{src:string;page:string}|null>(null);
  const [busy,setBusy]=useState(false);
  async function open(page:CardPage){
    setBusy(true);
    try{const result=await api.request<{dataUrl:string}>('note.page_thumb',{segmentId:page.segmentId,width:1600});setZoom({src:result.dataUrl,page:page.page});}
    catch(error){rememberThumb(page.segmentId,{error:String((error as Error)?.message||'无法渲染')});}
    finally{setBusy(false);}
  }
  if(!pages.length)return null;
  const visible=pages.slice(0,4),extra=pages.slice(4);
  return <aside className="card-page-thumbs" aria-label={'课件对照：'+title}>
    {visible.map(page=><CardPageThumb key={page.segmentId} page={page} busy={busy} onOpen={open}/>)}
    {!!extra.length&&<details className="card-page-more"><summary>还有 {extra.length} 页相关课件</summary>{extra.map(page=><CardPageThumb key={page.segmentId} page={page} busy={busy} onOpen={open}/>)}</details>}
    {zoom&&<Lightbox label="课件页原图" src={zoom.src} alt={zoom.page} onClose={()=>setZoom(null)}><p>{zoom.page}</p></Lightbox>}
  </aside>;
}

export function CardContextEditor({block,data,onSaved,onError}:{block:Block;data:LessonData;onSaved:(data:LessonData)=>void;onError:(error:unknown)=>void}){
  const context=data.cardContext?.[block.id];
  const [mode,setMode]=useState<'unit'|'cited'|'custom'>(context?.manual?'custom':'unit');
  const [start,setStart]=useState(context?.ranges[0]?clock(context.ranges[0][0]):'');
  const [end,setEnd]=useState(context?.ranges.length?clock(context.ranges[context.ranges.length-1][1]):'');
  const [selected,setSelected]=useState<CardPage[]>(context?.pages||[]);
  const [search,setSearch]=useState(''),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
  const pages=useMemo(()=>coursewarePages(data),[data]);
  const filtered=pages.filter(page=>!search.trim()||(page.page+' '+page.title).toLowerCase().includes(search.trim().toLowerCase())).slice(0,40);
  async function save(){
    setBusy(true);setNotice('');
    try{
      const ranges=mode==='unit'?(context?.ranges||[]):mode==='cited'?(context?.cited||[]):[[parse(start),parse(end)]];
      await api.request('cardctx.save',{blockId:block.id,ranges,pages:selected});
      onSaved(await api.request<LessonData>('lesson.get',{lessonId:data.lesson.id}));
      setNotice('已保存');
    }catch(error){onError(error);}
    finally{setBusy(false);}
  }
  return <details className="source-selector card-context-editor">
    <summary>本卡关联的录音与课件（{selected.length} 页）</summary>
    <div className="card-context-controls">
      <label>回听范围<select value={mode} onChange={e=>setMode(e.target.value as typeof mode)}><option value="unit">整个教学块（推荐）</option><option value="cited">只播引用句</option><option value="custom">自定义时间段</option></select></label>
      {mode==='custom'&&<div className="card-context-time"><label>开始<input aria-label="回听开始时间" value={start} onChange={e=>setStart(e.target.value)} placeholder="00:00"/></label><label>结束<input aria-label="回听结束时间" value={end} onChange={e=>setEnd(e.target.value)} placeholder="04:00"/></label></div>}
      <p className="muted">整块：{context?.ranges.length?`${clock(context.ranges[0][0])}–${clock(context.ranges[context.ranges.length-1][1])}`:'暂无'}；引用句：{context?.cited.length?context.cited.map(item=>clock(item[0])+'-'+clock(item[1])).join('、'):'暂无'}。</p>
      <label>查找课件页<input value={search} onChange={e=>setSearch(e.target.value)} placeholder="输入页号或标题"/></label>
      <div className="card-page-options">{filtered.map(page=>{const checked=selected.some(item=>item.segmentId===page.segmentId);return <label key={page.segmentId} className="checkbox-row"><input type="checkbox" checked={checked} disabled={!checked&&selected.length>=3} onChange={e=>setSelected(e.target.checked?[...selected,page].slice(0,3):selected.filter(item=>item.segmentId!==page.segmentId))}/><span>{page.page} · {page.title}</span></label>;})}</div>
      {!filtered.length&&<p className="muted">没有匹配的课件页。</p>}
      <div className="card-context-editor-footer"><span className="muted">{notice||'最多选 3 页；保存后重新生成笔记也不会覆盖。'}</span><button className="small" disabled={busy} onClick={()=>void save()}>{busy?'保存中…':'保存关联'}</button></div>
    </div>
  </details>;
}
