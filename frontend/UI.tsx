import {useEffect,useRef,type ReactNode} from 'react';
import {FileText,Headphones,Image,X} from 'lucide-react';

export function FileIcon({kind}:{kind:string}){
  return kind==='audio'?<Headphones size={16}/>:kind==='image'?<Image size={16}/>:<FileText size={16}/>;
}

export function Empty({icon,title,text,children}:{icon:ReactNode;title:string;text:string;children?:ReactNode}){
  return <div className="empty"><div className="empty-icon">{icon}</div><h1>{title}</h1><p>{text}</p>{children}</div>;
}

const focusable='button:not([disabled]),a[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

export function useDialogFocus<T extends HTMLElement=HTMLElement>(onClose:()=>void){
  const panel=useRef<T|null>(null),closeRef=useRef(onClose);closeRef.current=onClose;
  useEffect(()=>{
    const previous=document.activeElement instanceof HTMLElement?document.activeElement:null;
    const node=panel.current;
    const items=()=>node?Array.from(node.querySelectorAll<HTMLElement>(focusable)).filter(item=>item.offsetParent!==null||item===document.activeElement):[];
    const first=items()[0];(first||node)?.focus();
    const onKey=(event:KeyboardEvent)=>{
      if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeRef.current();return;}
      if(event.key!=='Tab'||!node)return;
      const list=items();
      if(!list.length){event.preventDefault();node.focus();return;}
      const start=list[0],end=list[list.length-1];
      if(event.shiftKey&&(document.activeElement===start||document.activeElement===node)){event.preventDefault();end.focus();}
      else if(!event.shiftKey&&document.activeElement===end){event.preventDefault();start.focus();}
    };
    document.addEventListener('keydown',onKey);
    return()=>{document.removeEventListener('keydown',onKey);previous?.focus();};
  },[]);
  return panel;
}

export function Lightbox({label,src,alt,onClose,children}:{label:string;src:string;alt:string;onClose:()=>void;children?:ReactNode}){
  const panel=useDialogFocus<HTMLDivElement>(onClose);
  return <div className="figure-lightbox" ref={panel} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} onClick={event=>{if(event.target===event.currentTarget)onClose();}}>
    <button onClick={onClose}>关闭 ×</button>
    <img src={src} alt={alt}/>
    {children}
  </div>;
}

export function Modal({title,children,onClose,footer}:{title:string;children:ReactNode;onClose:()=>void;footer?:ReactNode}){
  const panel=useDialogFocus(onClose),closeRef=useRef(onClose);closeRef.current=onClose;
  return <div className="modal-backdrop" onMouseDown={event=>{if(event.target===event.currentTarget)closeRef.current();}}>
    <section ref={panel} className="modal" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}>
      <div className="modal-header"><h2>{title}</h2><button className="quiet icon-button" aria-label="关闭对话框" onClick={()=>closeRef.current()}><X size={18}/></button></div>
      <div className="modal-body">{children}</div>
      {footer&&<div className="modal-footer">{footer}</div>}
    </section>
  </div>;
}
