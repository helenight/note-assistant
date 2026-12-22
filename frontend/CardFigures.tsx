import {Node,mergeAttributes} from '@tiptap/core';
import {useEditorState,type Editor} from '@tiptap/react';
import {useEffect,useState} from 'react';
import {Lightbox,useDialogFocus} from './UI';
import type {LessonData,RichNode} from './types';

const api=window.noteAssistant;
const imageUrl=(id:unknown)=>/^[a-f0-9]{32}$/.test(String(id))?'study-asset://note-image/'+id:'';
export const NoteFigure=Node.create({
  name:'noteFigure',group:'block',atom:true,draggable:true,
  addAttributes:()=>({imageId:{default:''},caption:{default:''},sourceLabel:{default:''}}),
  parseHTML:()=>[{tag:'figure[data-note-image]',getAttrs:(element)=>({imageId:element.getAttribute('data-note-image'),caption:element.querySelector('figcaption span')?.textContent||'',sourceLabel:element.querySelector('small')?.textContent||''})}],
  renderHTML:({HTMLAttributes:a})=>['figure',{'data-note-image':a.imageId,class:'note-figure'},['img',{src:imageUrl(a.imageId),alt:a.caption||'资料配图',draggable:'false'}],['figcaption',{},['span',{},a.caption],['small',{},a.sourceLabel]]]
});
export const NoteDetails=Node.create({
  name:'noteDetails',group:'block',content:'block+',defining:true,
  addAttributes:()=>({title:{default:'详细说明'}}),
  parseHTML:()=>[{tag:'details[data-note-details]',contentElement:'.note-details-content',getAttrs:e=>({title:e.querySelector('summary')?.textContent||'详细说明'})}],
  renderHTML:({HTMLAttributes:a})=>['details',mergeAttributes({'data-note-details':'true',class:'note-details',open:''}),['summary',{},a.title],['div',{class:'note-details-content'},0]]
});

export function CardFigure({node}:{node:RichNode}){
  const [zoom,setZoom]=useState(false),[failed,setFailed]=useState(false);const a=node.attrs||{},src=imageUrl(a.imageId);
  return <figure className="note-figure">{failed?<p className="muted">配图暂时无法读取，请从备份恢复或在编辑中重新附图。</p>:<button type="button" className="figure-open" aria-label="放大资料配图" onClick={()=>setZoom(true)}><img loading="lazy" src={src} alt={String(a.caption||'资料配图')} onError={()=>setFailed(true)}/><span>点击放大</span></button>}<figcaption><span>{String(a.caption||'资料配图')}</span><small>{String(a.sourceLabel||'')}</small></figcaption>{zoom&&<Lightbox label="资料配图原尺寸" src={src} alt={String(a.caption||'资料配图')} onClose={()=>setZoom(false)}/>}</figure>;
}

type Preview={images:{dataUrl?:string;label:string;error?:string;warnings?:string[]}[];sourceLabel:string};
export function FigureTools({editor,data,onSource,onError}:{editor:Editor|null;data:LessonData;onSource:(id:string)=>void;onError:(error:unknown)=>void}){
  const selected=useEditorState({editor,selector:({editor:e})=>e?.isActive('noteFigure')?e.getAttributes('noteFigure'):null});
  const [open,setOpen]=useState(false),[source,setSource]=useState(''),[preview,setPreview]=useState<Preview|null>(null),[index,setIndex]=useState(0),[busy,setBusy]=useState(false),[caption,setCaption]=useState(''),[region,setRegion]=useState<number[]>([0,0,1,1]),[drag,setDrag]=useState<number[]|null>(null);
  const panel=useDialogFocus(()=>{if(!busy)setOpen(false);});
  const sources=data.materials.filter(m=>['pdf','slides','image'].includes(m.kind)).flatMap(m=>m.segments.map(s=>({id:s.id,label:m.name+' · '+s.page})));
  useEffect(()=>{if(!open||!source)return;let active=true;setPreview(null);setBusy(true);setIndex(0);setRegion([0,0,1,1]);api.request<Preview>('note.figure_preview',{segmentId:source}).then(p=>{if(active)setPreview(p);}).catch(e=>{if(active)onError(e);}).finally(()=>{if(active)setBusy(false);});return()=>{active=false;};},[source,open]);
  const image=preview?.images[index];
  async function insert(){
    if(!editor||busy||!image?.dataUrl)return;setBusy(true);
    try{const asset=await api.request<{imageId:string;sourceLabel:string}>('note.figure_create',{lessonId:data.lesson.id,segmentId:source,imageIndex:index,region});onSource(source);editor.chain().focus().insertContent({type:'noteFigure',attrs:{imageId:asset.imageId,sourceLabel:asset.sourceLabel,caption:caption.trim()||'资料原图'}}).run();setOpen(false);setCaption('');}catch(e){onError(e);}finally{setBusy(false);}
  }
  return <><button type="button" onClick={()=>{setOpen(true);if(!source)setSource(sources[0]?.id||'');}}>添加资料截图</button>{selected&&<><input className="figure-caption-input" aria-label="配图图注" defaultValue={String(selected.caption||'')} key={String(selected.imageId)} onChange={e=>editor?.chain().updateAttributes('noteFigure',{caption:e.target.value}).run()}/><button onClick={()=>editor?.chain().focus().deleteSelection().run()}>删除选中配图</button></>}{open&&<div className="modal-backdrop"><section ref={panel} className="modal figure-picker" role="dialog" aria-modal="true" aria-label="添加资料截图" tabIndex={-1}><div className="modal-header"><h2>添加资料截图</h2><button disabled={busy} aria-label="关闭截图选择" onClick={()=>setOpen(false)}>×</button></div><div className="modal-body"><p className="muted">选择本课资料页，拖动框选需要的图表。请保留坐标、图例和关键标注；也可以直接附整页。此操作不调用 AI。</p><label>资料与页码<select aria-label="截图资料页" value={source} onChange={e=>setSource(e.target.value)}>{sources.map(s=><option key={s.id} value={s.id}>{s.label}</option>)}</select></label>{!sources.length&&<p>请先导入 PDF、PPTX 或图片资料。</p>}{busy&&<p role="status">正在读取本机资料…</p>}{preview&&<>{preview.images.length>1&&<label>本页图片<select value={index} onChange={e=>{setIndex(Number(e.target.value));setRegion([0,0,1,1]);}}>{preview.images.map((x,i)=><option key={i} value={i}>{x.label}</option>)}</select></label>}{image?.dataUrl?<div className="figure-crop-stage"><div className="figure-crop-image" onPointerDown={e=>{e.preventDefault();e.currentTarget.setPointerCapture(e.pointerId);const r=e.currentTarget.getBoundingClientRect(),x=(e.clientX-r.left)/r.width,y=(e.clientY-r.top)/r.height;setDrag([x,y]);setRegion([x,y,x,y]);}} onPointerMove={e=>{if(!drag)return;const r=e.currentTarget.getBoundingClientRect(),x=Math.min(1,Math.max(0,(e.clientX-r.left)/r.width)),y=Math.min(1,Math.max(0,(e.clientY-r.top)/r.height));setRegion([Math.min(drag[0],x),Math.min(drag[1],y),Math.max(drag[0],x),Math.max(drag[1],y)]);}} onPointerUp={()=>{setDrag(null);if(region[2]-region[0]<.02||region[3]-region[1]<.02)setRegion([0,0,1,1]);}} onPointerCancel={()=>{setDrag(null);setRegion([0,0,1,1]);}}><img src={image.dataUrl} alt="拖动框选资料截图" draggable={false}/><div className="figure-crop-box" style={{left:region[0]*100+'%',top:region[1]*100+'%',width:(region[2]-region[0])*100+'%',height:(region[3]-region[1])*100+'%'}}/></div></div>:<p>{image?.error||'此页没有可读取图片，请补充同页 PDF。'}</p>}{image?.warnings?.length?<p className="muted">{image.warnings.join('；')}</p>:null}<button onClick={()=>setRegion([0,0,1,1])}>使用整页</button></>}<label>简短图注<input aria-label="新配图图注" maxLength={500} value={caption} onChange={e=>setCaption(e.target.value)} placeholder="说明这张图帮助理解什么"/></label></div><div className="modal-footer"><button disabled={busy} onClick={()=>setOpen(false)}>取消</button><button className="primary" disabled={busy||!image?.dataUrl} onClick={()=>void insert()}>插入卡片</button></div></section></div>}</>;
}
