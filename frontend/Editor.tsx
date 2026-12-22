import {useEffect,useRef,useState} from 'react';
import {EditorContent,useEditor} from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import {Extension,Mark,Node,mergeAttributes} from '@tiptap/core';
import {Bold,Italic,List,Save,Star} from 'lucide-react';
import {CardContextEditor} from './CardLinks';
import {FigureTools,NoteDetails,NoteFigure} from './CardFigures';
import {noteTables} from './NoteTables';
import {normalizeRichContent} from './Formatting';
import {BlockMath,InlineMath,Subscript,Superscript} from './MathUI';
import type {Block,LessonData,RichNode} from './types';

const api=window.noteAssistant;
const Highlight=Mark.create({name:'highlight',parseHTML:()=>[{tag:'mark:not([data-ai])'}],renderHTML:()=>['mark',{},0]});
const AIHighlight=Mark.create({name:'aiHighlight',parseHTML:()=>[{tag:'mark[data-ai]'}],renderHTML:()=>['mark',{'data-ai':'true'},0]});
const NoteBlockMeta=Extension.create({
  name:'noteBlockMeta',
  addGlobalAttributes(){return [{
    types:['heading','paragraph','bulletList','orderedList','listItem','blockquote','codeBlock','table','tableRow','tableCell','tableHeader','noteDetails','noteFigure','blockMath'],
    attributes:{
      blockId:{default:null,parseHTML:element=>element.getAttribute('data-block-id'),renderHTML:attrs=>attrs.blockId?{'data-block-id':attrs.blockId}:{}},
      contentHash:{default:null,parseHTML:element=>element.getAttribute('data-content-hash'),renderHTML:attrs=>attrs.contentHash?{'data-content-hash':attrs.contentHash}:{}},
      sourceRefs:{
        default:null,
        parseHTML:element=>{try{return JSON.parse(element.getAttribute('data-source-refs')||'null');}catch{return null;}},
        renderHTML:attrs=>attrs.sourceRefs?{'data-source-refs':JSON.stringify(attrs.sourceRefs)}:{},
      },
    },
  },{
    types:['heading','paragraph','bulletList','orderedList'],
    attributes:{
      field:{default:null,parseHTML:element=>element.getAttribute('data-field'),renderHTML:attrs=>attrs.field?{'data-field':attrs.field}:{}},
    },
  }];},
});
const NoteCues=Node.create({
  name:'noteCues',group:'block',content:'bulletList+',defining:true,
  addAttributes:()=>({title:{default:'回忆线索'}}),
  parseHTML:()=>[{tag:'aside[data-note-cues]',contentElement:'.note-cue-content',getAttrs:element=>({title:element.querySelector('h3')?.textContent||'回忆线索'})}],
  renderHTML:({HTMLAttributes:attrs})=>['aside',mergeAttributes({'data-note-cues':'true',class:'note-cue'}),['h3',{},attrs.title],['div',{class:'note-cue-content'},0]],
});
const kinds=['概念','结构','功能','机制','比较','实验','推导','例题','待确认'];

type EditorProps={block:Block;data:LessonData;onSaved:(data:LessonData)=>void;onError:(error:unknown)=>void;onStatus:(value:string)=>void;registerFlush:(flush:()=>Promise<boolean>)=>void};
export function BlockEditor({block,data,onSaved,onError,onStatus,registerFlush}:EditorProps){
  const cached=useRef<{title:string;kind:string;content:RichNode;sources:string[];version:number}|null>(null);
  if(cached.current===null){
    try{const item=JSON.parse(localStorage.getItem('draft:'+block.id)||'null');if(item?.version===block.version)cached.current=item;}catch{/* invalid cache does not replace saved notes */}
  }
  const [title,setTitle]=useState(cached.current?.title||block.title);
  const [formulaSource,setFormulaSource]=useState('');
  const [kind,setKind]=useState(cached.current?.kind||block.kind);
  const [sources,setSources]=useState(cached.current?.sources||block.sources.map(source=>source.segmentId));
  const draft=useRef({title,kind,content:cached.current?.content||block.content,sources});
  const generation=useRef(0);
  const savedGeneration=useRef(cached.current?-1:0);
  const version=useRef(block.version);
  const timer=useRef<ReturnType<typeof setTimeout>|null>(null);
  const cacheTimer=useRef<ReturnType<typeof setTimeout>|null>(null);
  const sequence=useRef(Promise.resolve(true));
  const callback=useRef({onSaved,onError,onStatus});callback.current={onSaved,onError,onStatus};
  const [localStatus,setLocalStatus]=useState(cached.current?'已恢复未保存草稿':'已保存到本机');
  const editor=useEditor({extensions:[StarterKit.configure({heading:{levels:[2,3]},link:false}),NoteBlockMeta,Highlight,AIHighlight,InlineMath,BlockMath,Subscript,Superscript,NoteFigure,NoteDetails,NoteCues,...noteTables],content:normalizeRichContent(draft.current.content),editorProps:{attributes:{'aria-label':'知识块正文'}},onSelectionUpdate:({editor})=>{const attrs=editor.getAttributes(editor.isActive('blockMath')?'blockMath':'inlineMath');if(attrs.latex)setFormulaSource(attrs.latex);},onUpdate:({editor})=>update({content:editor.getJSON() as RichNode})});
  function writeCache(){
    if(cacheTimer.current){clearTimeout(cacheTimer.current);cacheTimer.current=null;}
    try{localStorage.setItem('draft:'+block.id,JSON.stringify({...draft.current,version:version.current}));}
    catch{/* quota or private mode: keep the in-memory draft and keep editing */}
  }
  function update(patch:Partial<typeof draft.current>){
    draft.current={...draft.current,...patch};generation.current++;
    if(cacheTimer.current)clearTimeout(cacheTimer.current);
    cacheTimer.current=setTimeout(writeCache,300);
    setLocalStatus('等待保存');callback.current.onStatus('等待保存');
    if(timer.current)clearTimeout(timer.current);
    timer.current=setTimeout(()=>{void flush();},600);
  }
  function flush():Promise<boolean>{
    if(timer.current)clearTimeout(timer.current);
    if(cacheTimer.current)writeCache();
    sequence.current=sequence.current.then(async()=>{
      while(savedGeneration.current!==generation.current){
        const capturedGeneration=generation.current;
        const captured={...draft.current};
        if(!captured.title.trim()){setLocalStatus('请输入标题后保存');callback.current.onStatus('标题尚未填写');return false;}
        setLocalStatus('正在保存');callback.current.onStatus('正在保存');
        try{
          const result=await api.request<LessonData>('block.save',{blockId:block.id,...captured,expectedVersion:version.current});
          version.current=result.blocks.find(value=>value.id===block.id)!.version;
          savedGeneration.current=capturedGeneration;
          callback.current.onSaved(result);
          if(capturedGeneration===generation.current){try{localStorage.removeItem('draft:'+block.id);}catch{}}
          else writeCache();
        }catch(error){setLocalStatus('保存失败，草稿已保留');callback.current.onStatus('保存失败');callback.current.onError(error);return false;}
      }
      setLocalStatus('已保存到本机');callback.current.onStatus('已保存到本机');return true;
    });
    return sequence.current;
  }
  useEffect(()=>{registerFlush(flush);return()=>{if(timer.current)clearTimeout(timer.current);if(cacheTimer.current)writeCache();registerFlush(async()=>true);};},[block.id]);
  const available=data.materials.flatMap(material=>[...material.segments,...(material.archivedSegments||[])].filter(segment=>segment.reviewed||sources.includes(segment.id)).map(segment=>({segment,name:material.name})));
  const missingSources=sources.filter(id=>!available.some(item=>item.segment.id===id));
  return <div>
    <div className="editor-top"><input className="title-editor" aria-label="知识块标题" value={title} onChange={event=>{setTitle(event.target.value);update({title:event.target.value});}}/><select aria-label="知识块类型" value={kind} onChange={event=>{setKind(event.target.value);update({kind:event.target.value});}}>{kinds.map(value=><option key={value}>{value}</option>)}</select></div>
    <div className="format-toolbar"><button aria-label="高亮重点" className={editor?.isActive('highlight')?'active':''} onClick={()=>editor?.chain().focus().unsetMark('aiHighlight').toggleMark('highlight').run()}><Star size={15}/></button><button aria-label="加粗" className={editor?.isActive('bold')?'active':''} onClick={()=>editor?.chain().focus().toggleBold().run()}><Bold size={15}/></button><button aria-label="斜体" onClick={()=>editor?.chain().focus().toggleItalic().run()}><Italic size={15}/></button><button aria-label="项目列表" onClick={()=>editor?.chain().focus().toggleBulletList().run()}><List size={15}/></button><button onClick={()=>editor?.chain().focus().toggleHeading({level:3}).run()}>小标题</button><button onClick={()=>editor?.chain().focus().undo().run()}>撤销</button></div>
    <div className="math-toolbar"><button className="small" aria-label="上标" onClick={()=>editor?.chain().focus().toggleMark('superscript').run()}>x² 上标</button><button className="small" aria-label="下标" onClick={()=>editor?.chain().focus().toggleMark('subscript').run()}>x₂ 下标</button><input aria-label="LaTeX 公式" value={formulaSource} placeholder="例如 E_{K}=\frac{RT}{zF}\ln\frac{[K^+]_o}{[K^+]_i}" onChange={event=>setFormulaSource(event.target.value)}/><button className="small" disabled={!formulaSource.trim()} onClick={()=>{if(!editor)return;const type=editor.isActive('blockMath')?'blockMath':'inlineMath';if(editor.isActive(type))editor.chain().focus().updateAttributes(type,{latex:formulaSource}).run();else editor.chain().focus().insertContent({type:'inlineMath',attrs:{latex:formulaSource}}).run();}}>插入或更新公式</button></div>
    <div className="format-toolbar figure-toolbar"><FigureTools editor={editor} data={data} onError={onError} onSource={id=>{if(!draft.current.sources.includes(id)&&data.materials.some(material=>material.segments.some(segment=>segment.id===id&&segment.reviewed))){const next=[...draft.current.sources,id];setSources(next);update({sources:next});}}}/><span className="muted">选中配图可修改图注或删除；详细说明在编辑时完整展开。</span></div>
    <EditorContent editor={editor}/>
    <details className="source-selector"><summary>关联已校对出处（{sources.length}）</summary>{missingSources.map((id,index)=><label key={id} className="source-choice"><input type="checkbox" checked onChange={()=>{const next=sources.filter(key=>key!==id);setSources(next);update({sources:next});}}/><span>已删除的资料出处 {index+1}（取消勾选可解除关联）</span></label>)}{available.length?available.map(({segment,name})=><label key={segment.id} className="source-choice"><input type="checkbox" checked={sources.includes(segment.id)} onChange={event=>{const next=event.target.checked?[...sources,segment.id]:sources.filter(id=>id!==segment.id);setSources(next);update({sources:next});}}/><span>{name} / {segment.page}{!segment.reviewed&&'（需重新校对，可取消关联）'}</span></label>):<p className="muted">先在资料校对页确认可用文字，再关联出处。</p>}</details>
    <CardContextEditor block={block} data={data} onSaved={onSaved} onError={onError}/>
    <div className="editor-bottom"><span>{localStatus}</span><button className="small" onClick={()=>void flush()}><Save size={14}/>立即保存</button></div>
  </div>;
}
