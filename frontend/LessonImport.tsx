import {useState} from 'react';
import type {LessonData} from './types';
import {FileText,Headphones,Image as ImageIcon,Presentation,Plus} from 'lucide-react';
import {useDialogFocus} from './UI';

const api=window.noteAssistant;
const roles=[
  {key:'textbook',title:'教材',text:'教材 PDF 或扫描件，按需导入。导入后用途为“教材”，提供章节层级和术语。',icon:FileText},
  {key:'lecture',title:'录音',text:'课堂录音或文字稿（如转写稿 TXT）。导入后用途为“课堂主源”；录音可在开始预校对时再转写。',icon:Headphones},
  {key:'courseware',title:'课件',text:'PPT 或课件 PDF，按需导入。导入后用途为“正式课件”，只补充术语、图表和页内细节。',icon:Presentation},
  {key:'image',title:'照片',text:'板书或资料照片，按需导入。导入后可识别图片文字，再逐段校对。',icon:ImageIcon},
] as const;

function names(data:LessonData,key:string){
  return data.materials.filter(material=>{
    const role=material.materialRole;
    if(!role)return false;
    if(key==='textbook')return role.role==='textbook'||role.contentAuthority==='textbook';
    if(key==='lecture')return role.role==='lecture';
    if(key==='image')return material.kind==='image';
    return role.displayRole==='courseware'||role.contentAuthority==='courseware';
  });
}

export function LessonImport({data,disabled,onClose,onData,onError,onStartPrep}:{
  data:LessonData;disabled:boolean;onClose:()=>void;onData:(data:LessonData)=>void;onError:(error:unknown)=>void;onStartPrep:()=>void;
}){
  const panel=useDialogFocus(onClose);
  const [busy,setBusy]=useState<string|null>(null),[notice,setNotice]=useState('');
  const lecture=names(data,'lecture');
  async function choose(key:'textbook'|'lecture'|'courseware'|'image'){
    setBusy(key);setNotice('');
    try{
      const result=await api.importFiles(data.lesson.id,key);
      if(!result)return;
      onData(result);
      const summary=result.importSummary;
      if(summary){
        setNotice(summary.failures?.length?`已导入 ${summary.imported} 份，${summary.failures.length} 份失败`:`已导入 ${summary.imported} 份${summary.reusedFiles?`（其中复用 ${summary.reusedFiles} 份）`:''}。资料用途已设为“${roles.find(role=>role.key===key)?.title}”。`);
      }
    }catch(error){onError(error);}
    finally{setBusy(null);}
  }
  return <div className="modal-backdrop" onMouseDown={event=>{if(event.target===event.currentTarget)onClose();}}>
    <section ref={panel} className="modal import-modal" role="dialog" aria-modal="true" aria-label="导入本课资料" tabIndex={-1}>
      <div className="modal-header"><h2>导入本课资料</h2><button className="quiet icon-button" aria-label="关闭导入窗口" onClick={onClose}>×</button></div>
      <div className="modal-body">
        <p className="modal-hint">录音或转写稿可开始预校对，教材、课件和照片按需导入。导入只保存文件，不会自动转写、识别或预校对；确认后在下方点“开始预校对”。</p>
        <div className="import-slots">
          {roles.map(({key,title,text,icon:Icon})=>{
            const rows=names(data,key);
            return <section className="import-slot" key={key}>
              <div className="import-slot-heading"><Icon size={18}/><div><strong>{title}</strong><p>{text}</p></div><button className="small" disabled={disabled||!!busy} onClick={()=>void choose(key)}>{busy===key?'导入中…':<><Plus size={13}/>选择{title}文件</>}</button></div>
              <div className="import-slot-files">{rows.length?rows.map(material=><span key={material.id} title={material.name}>{material.name}</span>):<span className="muted">还没有导入{title}</span>}</div>
            </section>;
          })}
        </div>
        {notice&&<p role="status" className="modal-hint">{notice}</p>}
      </div>
      <div className="modal-footer">
        <span className="muted">{lecture.length?'资料已准备好，点“开始预校对”后才会调用 AI。':'请先在“录音”区域导入课堂录音或文字稿。'}</span>
        <button onClick={onClose}>关闭</button>
        <button className="primary" disabled={disabled||!!busy||!lecture.length} onClick={onStartPrep}>开始预校对</button>
      </div>
    </section>
  </div>;
}
