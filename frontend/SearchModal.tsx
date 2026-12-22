import {useEffect,useRef,useState} from 'react';
import {Search,FileText,BookOpen} from 'lucide-react';
import {useDialogFocus} from './UI';
import type {LessonData} from './types';

const api=window.noteAssistant;
export type SearchHit={kind:'segment'|'block';ref_id:string;lesson_id:string;material_id:string;page:string;title:string;lessonTitle:string;snippet:string};

function safeSnippet(value:string){
  return value.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
    .replace(/&lt;mark&gt;/g,'<mark>').replace(/&lt;\/mark&gt;/g,'</mark>');
}

export function SearchModal({open,onClose,onOpen}:{open:boolean;onClose:()=>void;onOpen:(hit:SearchHit,data?:LessonData)=>void}){
  const panel=useDialogFocus(onClose);
  const [text,setText]=useState(''),[results,setResults]=useState<SearchHit[]>([]),[busy,setBusy]=useState(false),[error,setError]=useState(''),[searched,setSearched]=useState(false);
  const input=useRef<HTMLInputElement>(null);
  useEffect(()=>{if(!open)return;setText('');setResults([]);setError('');setSearched(false);setTimeout(()=>input.current?.focus(),30);},[open]);
  async function run(){
    const value=text.trim();
    if(value.length<2){setError('请输入至少 2 个字');return;}
    setBusy(true);setError('');
    try{setResults(await api.request<SearchHit[]>('search.query',{text:value,limit:40}));setSearched(true);}
    catch(e){setError(String((e as Error)?.message||'搜索失败'));}
    finally{setBusy(false);}
  }
  async function openHit(hit:SearchHit){
    if(hit.kind==='block'){onOpen(hit);onClose();return;}
    try{
      const data=await api.request<LessonData>('lesson.get',{lessonId:hit.lesson_id});
      onOpen(hit,data);onClose();
    }catch(e){setError(String((e as Error)?.message||'无法打开这一课'));}
  }
  if(!open)return null;
  return <div className="modal-backdrop" onClick={onClose}><section ref={panel} className="modal search-modal" role="dialog" aria-modal="true" aria-label="搜索本机资料" tabIndex={-1} onClick={e=>e.stopPropagation()}>
    <div className="modal-header"><h2><Search size={17}/>搜索本机资料</h2><button aria-label="关闭搜索" onClick={onClose}>×</button></div>
    <div className="modal-body">
      <div className="search-input-row"><input ref={input} value={text} onChange={e=>setText(e.target.value)} onKeyDown={e=>{if(e.key==='Enter')void run();}} placeholder="输入术语、句子或卡片标题（至少 2 字）" aria-label="搜索关键词"/><button className="primary" disabled={busy} onClick={()=>void run()}>{busy?'搜索中…':'搜索'}</button></div>
      <p className="modal-hint">搜索课堂转写、课件页和知识卡片；结果只来自本机资料，不调用模型。</p>
      {error&&<p role="alert" className="warning">{error}</p>}
      {searched&&!results.length&&!busy&&<p className="muted">没有找到匹配内容。</p>}
      <div className="search-results">{results.map(hit=><button key={hit.kind+hit.ref_id} className="search-hit" onClick={()=>void openHit(hit)}>
        <span className="search-kind">{hit.kind==='block'?<BookOpen size={14}/>:<FileText size={14}/>}{hit.kind==='block'?'知识卡':'资料'}</span>
        <span className="search-hit-main"><strong>{hit.kind==='block'?hit.title:hit.page}</strong><small>{hit.lessonTitle}{hit.kind==='block'?'':' · '+hit.title}</small><span className="search-snippet" dangerouslySetInnerHTML={{__html:safeSnippet(hit.snippet)}}/></span>
      </button>)}</div>
    </div>
  </section></div>;
}
