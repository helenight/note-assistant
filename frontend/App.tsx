import {CardLinks,CardPageThumbs} from './CardLinks';
import {CardReviewNotices} from './CardReviewNotices';
import {formatTime} from './TimeLabel';
import {learningMaterials} from './materials';
import {LessonWorkflow,materialState} from './LessonWorkflow';
import {KnowledgeCardExtras} from './KnowledgeCards';
import {InlineText} from './Formatting';
import {purposeName} from './MaterialPurpose';
import {MaterialUsageReport} from './MaterialUsageReport';
import {CloudActivity} from './CloudUI';
import type {SearchHit} from './SearchModal';
import {lazy,Suspense,useEffect,useRef,useState,type ComponentType} from 'react';
import {BookOpen,Plus,Upload,Settings as SettingsIcon,FileText,ChevronRight,Check,X,Download,Pencil,ArrowUp,ArrowDown,Link,History,FolderOpen,Library,FileCheck,Search,Star,Trash2} from 'lucide-react';
import type {Block,Course,LessonData,Segment,Settings,Revision,RichNode} from './types';
import {useCloud,CloudHistory} from './CloudUI';
import {contentText,makeDocument,OutlineBlocks,RichContent} from './NoteContent';
import {Empty,FileIcon,Modal} from './UI';
import './workspace-nav.css';

import appIcon from '../resources/icon.svg';

const lazyPage=<T extends Record<string,unknown>>(loader:()=>Promise<T>,name:keyof T)=>lazy(()=>loader().then(module=>({default:module[name] as ComponentType<any>})));
const BlockEditor=lazyPage(()=>import('./Editor'),'BlockEditor');
const ReviewWorkspacePage=lazyPage(()=>import('./ReviewPage'),'ReviewPage');
const KnowledgeMapPage=lazyPage(()=>import('./KnowledgeMapPage'),'KnowledgeMapPage');
const ReviewCards=lazyPage(()=>import('./ReviewCards'),'ReviewCards');
const LessonImport=lazyPage(()=>import('./LessonImport'),'LessonImport');
const PrepScope=lazyPage(()=>import('./PrepScope'),'PrepScope');
const BillingSettings=lazyPage(()=>import('./BillingSettings'),'BillingSettings');
const Maintenance=lazyPage(()=>import('./LearningUI'),'Maintenance');
const SearchModal=lazyPage(()=>import('./SearchModal'),'SearchModal');
const Summary=lazyPage(()=>import('./RevisionPages'),'Summary');
const ReviewPage=lazyPage(()=>import('./RevisionPages'),'ReviewPage');
const api=window.noteAssistant;
function message(error:unknown){return error instanceof Error?error.message.replace(/^Error invoking remote method '[^']+': Error: /,''):String(error);}
function CardBody({node}:{node:RichNode}){
  const children=node.content||[];
  const cues=children.filter(child=>child.type==='noteCues');
  if(!cues.length)return <div className="block-body"><RichContent node={node}/></div>;
  return <div className="note-card-grid"><div className="note-card-main block-body">{children.filter(child=>child.type!=='noteCues').map((child,index)=><RichContent key={index} node={child}/>)}</div><div className="note-card-cues">{cues.map((child,index)=><RichContent key={index} node={child}/>)}</div></div>;
}
export function App() {
  const [courses,setCourses]=useState<Course[]>([]);
  const [courseId,setCourseId]=useState('');
  const [lessonId,setLessonId]=useState('');
  const [data,setData]=useState<LessonData|null>(null);
  const [loading,setLoading]=useState(true);
  const [busy,setBusy]=useState(false);
  const [view,setView]=useState('notes');
  const [sideTab,setSideTab]=useState('outline');
  const [selectedBlock,setSelectedBlock]=useState('');
  const [editing,setEditing]=useState('');
  const [drawer,setDrawer]=useState('');
  const [reviewMaterial,setReviewMaterial]=useState('');
  const [focusSegment,setFocusSegment]=useState('');
  const [searchOpen,setSearchOpen]=useState(false);
  const [notice,setNotice]=useState<{text:string;error:boolean;details?:{name:string;message:string}[]}|null>(null);
  const [modal,setModal]=useState('');
  const [importOpen,setImportOpen]=useState(false);
  const [prepOpen,setPrepOpen]=useState(false);
  const [prepBusy,setPrepBusy]=useState(false);
  const [maintenanceTab,setMaintenanceTab]=useState('versions');
  const [newName,setNewName]=useState('');
  const [newChapter,setNewChapter]=useState('');
  const [saveStatus,setSaveStatus]=useState('已保存到本机');
  const [settings,setSettings]=useState<Settings|null>(null);
  const [appVersion,setAppVersion]=useState('');
  useEffect(()=>{let active=true;void api.versionInfo().then(info=>{if(active)setAppVersion(info.version);}).catch(()=>{});return()=>{active=false;};},[]);
  const [keyDraft,setKeyDraft]=useState('');
  const [history,setHistory]=useState<Revision[]>([]);
  const [historyBlock,setHistoryBlock]=useState<Block|null>(null);
  const [deletion,setDeletion]=useState<{params:Record<string,unknown>;kind:string;title:string;lessons:number;blocks:number;materials:number;attached?:string[];recording?:boolean;running?:boolean;signature:string}|null>(null);
  const [undoDelete,setUndoDelete]=useState<string|null>(null);
  const flush=useRef<()=>Promise<boolean>>(async()=>true);
  const figureAuditInput=useRef<HTMLInputElement>(null);
  async function importFigureAudit(file:File){
    if(!data||file.size>500000){error(new Error('请选择有效的配图调整方案，文件应小于500KB。'));return;}
    await operation(async()=>{
      if(!await flush.current())return;
      const result=await api.request<{data:LessonData;report:{changedCards:number;skipped:unknown[]}}>('note.figure_audit',{lessonId:data.lesson.id,plan:JSON.parse(await file.text())});
      setData(result.data);setNotice({text:`已更新 ${result.report.changedCards} 张配图${result.report.skipped.length?`；保留 ${result.report.skipped.length} 张已编辑或原资料改变的卡片`:''}。正文与摘要未改写，新增费用 0 元。`,error:false});
    });
  }
  const [backgroundReady,setBackgroundReady]=useState(true);
  const busyRef=useRef(busy);busyRef.current=busy;
  const editingRef=useRef(editing);editingRef.current=editing;
  const backgroundReadyRef=useRef(backgroundReady);backgroundReadyRef.current=backgroundReady;
  const pendingBackgroundRefresh=useRef(false);
  const backgroundRefreshBusy=useRef(false);
  const dataRef=useRef(data);dataRef.current=data;
  async function refreshLessonFromBackground(){
    if(!dataRef.current||!lessonId||dataRef.current.lesson.id!==lessonId)return;
    if(!backgroundReadyRef.current||busyRef.current||editingRef.current||backgroundRefreshBusy.current){
      if(!backgroundReadyRef.current||busyRef.current||editingRef.current){
        if(!pendingBackgroundRefresh.current)setNotice({text:'后台资料有更新，保存当前校对或完成编辑后会自动载入。',error:false});
        pendingBackgroundRefresh.current=true;
      }
      return;
    }
    backgroundRefreshBusy.current=true;
    try{
      const next=await api.request<LessonData>('lesson.get',{lessonId});
      if(dataRef.current?.lesson.id===lessonId){
        const completed=next.automaticNotes?.state==='ready'&&['running','finish_notes'].includes(dataRef.current.automaticNotes?.state||'');
        setData(next);
        setNotice(current=>current?.text?.startsWith('后台资料有更新')?null:current);
        if(completed)setView(current=>current==='review'?'notes':current);
      }
    }catch(e){error(e);}finally{backgroundRefreshBusy.current=false;}
  }
  const [cloudRevision,setCloudRevision]=useState(0);
  // Notes run in the background; watch only the running-job count and reload
  // this lesson once it drops to zero. Polling every pipeline row (with a full
  // lesson payload) was the main source of jank.
  useEffect(()=>{let active=true,pending=false,wasRunning=false;const timer=setInterval(()=>{void(async()=>{if(pending||!lessonId)return;pending=true;try{const running=await api.request<unknown[]>('cloud.list',{running:true,light:true});const activeJobs=running.length>0;if(wasRunning&&!activeJobs&&active){await refreshLessonFromBackground();setCloudRevision(value=>value+1);}wasRunning=activeJobs;}catch(e){if(active)error(e);}finally{pending=false;}})();},3000);return()=>{active=false;clearInterval(timer);};},[lessonId]);
  useEffect(()=>{if(!pendingBackgroundRefresh.current||!backgroundReady||busy||editing||!lessonId)return;pendingBackgroundRefresh.current=false;void refreshLessonFromBackground();},[backgroundReady,busy,editing,lessonId]);
  useEffect(()=>{pendingBackgroundRefresh.current=false;},[lessonId]);
  const cloud=useCloud({flush:()=>flush.current(),onError:error,refresh:async job=>{
    const all=await reloadOverview();
    if(['notes','summary','audio','image','organize','proofread','assignments','focus'].includes(job.action)){
      const latest=await api.request<LessonData>('lesson.get',{lessonId:job.target});
      setData(latest);setCourseId(latest.lesson.course_id);setLessonId(latest.lesson.id);
      if(job.materialId)setReviewMaterial(job.materialId);
    }else{
      const target=all.find(c=>c.id===job.target);
      if(target){setCourseId(target.id);const next=target.lessons.find(l=>l.id===lessonId)||target.lessons[0];setLessonId(next?.id||'');if(next)setData(await api.request<LessonData>('lesson.get',{lessonId:next.id}));}
    }
    setEditing('');setCloudRevision(value=>value+1);
    if(['image','audio','organize','proofread'].includes(job.action)){setView('review');setSideTab('materials');}
    else setView(({notes:'notes',summary:'summary',map:'map',quiz:'tests',grade:'tests',assignments:'notes',focus:'notes'} as Record<string,string>)[job.action]||view);
    setModal('');setNotice({text:job.reviewClip?'已保存局部重听依据，转写内容不变。可继续 AI 二次复核。':job.assistVersion?'已应用复核结果，保留未通过核验的建议供人工处理。':job.action==='proofread'?'已采用修改建议，请逐条核对或批量处理，再确认文字。':job.action==='organize'?'已采用分点稿，请对照原文校对后确认。':'已采用云端草稿，已有人工笔记保留。',error:false});
  }});
  useEffect(()=>api.onCloseRequest(()=>flush.current()),[]);
  const course=courses.find(c=>c.id===courseId);
  function error(value:unknown){setNotice({text:message(value),error:true});}
  async function operation(task:()=>Promise<void>){setBusy(true);try{await task();}catch(value){error(value);}finally{setBusy(false);}}
  async function reloadOverview(){const result=await api.request<{courses:Course[]}>('overview');setCourses(result.courses);return result.courses;}
  useEffect(()=>{void api.request<{courses:Course[]}>('overview').then(result=>{setCourses(result.courses);const first=result.courses[0];if(first){setCourseId(first.id);setLessonId(first.lessons[0]?.id||'');}}).catch(error).finally(()=>setLoading(false));},[]);
  useEffect(()=>{let active=true;if(!lessonId){setData(null);return;}void api.request<LessonData>('lesson.get',{lessonId,prepareFigures:true}).then(result=>{if(active)setData(result);}).catch(error);return()=>{active=false;};},[lessonId]);
  async function navigate(next:string){if(!await flush.current())return;setEditing('');setDrawer('');setView(next);}
  async function switchLesson(id:string){setEditing('');setDrawer('');setSelectedBlock('');setReviewMaterial('');setFocusSegment('');if(id===lessonId&&id)setData(await api.request<LessonData>('lesson.get',{lessonId:id}));else{setData(null);setLessonId(id);}setView('notes');}
  async function chooseLesson(id:string){if(!await flush.current())return;await switchLesson(id);}
  async function chooseCourse(id:string){if(!await flush.current())return;setCourseId(id);await switchLesson(courses.find(c=>c.id===id)?.lessons[0]?.id||'');}
  async function createCourse(name:string){await operation(async()=>{if(!await flush.current())return;const result=await api.request<Course>('course.create',{name});await reloadOverview();setCourseId(result.id);setLessonId('');setData(null);setModal('');setView('notes');});}
  async function createLesson(){if(!course)return;await operation(async()=>{if(!await flush.current())return;const result=await api.request<{id:string}>('lesson.create',{courseId:course.id,title:newName,chapter:newChapter});await reloadOverview();setModal('');await switchLesson(result.id);});}
  async function generateNotes(){if(!data)return;await operation(async()=>{if(!await flush.current())return;await cloud.launch({action:'notes',lessonId:data.lesson.id});});}
  async function generateCoursewareOnly(){if(!data)return;await operation(async()=>{if(!await flush.current())return;const latest=await api.request<LessonData>('lesson.mode_set',{lessonId:data.lesson.id,mode:'courseware'});setData(latest);await cloud.launch({action:'notes',lessonId:data.lesson.id});});}
  async function useClassroomMode(){if(!data)return;await operation(async()=>{if(!await flush.current())return;setData(await api.request<LessonData>('lesson.mode_set',{lessonId:data.lesson.id,mode:'classroom'}));setNotice({text:'已切回课堂模式。已有正文保留，重新生成时才会按新范围整理。',error:false});});}
  async function setPrimaryTranscript(materialId:string){if(!data)return;await operation(async()=>{if(!await flush.current())return;setData(await api.request<LessonData>('lesson.primary_set',{lessonId:data.lesson.id,materialId}));setNotice({text:'主转写已更新。之后生成按这份课堂主源确定范围；已有正文保留。',error:false});});}
  async function useHybridMode(){if(!data)return;await operation(async()=>{if(!await flush.current())return;setData(await api.request<LessonData>('lesson.mode_set',{lessonId:data.lesson.id,mode:'hybrid'}));setNotice({text:'已切换到“课件骨架 + 录音补充”。点击生成详细笔记后按新方式整理；已有正文保留。',error:false});});}
  async function setLessonDuration(minutes:number){if(!data)return;await operation(async()=>{if(!await flush.current())return;const next=await api.request<LessonData>('lesson.duration_set',{lessonId:data.lesson.id,minutes});setData(next);setNotice({text:`课时长度已设为 ${minutes} 分钟，生成目标 ${next.cardTarget?.min??''}–${next.cardTarget?.max??''} 张核心卡。`,error:false});});}
  async function addBlock(){if(!data)return;await operation(async()=>{if(!await flush.current())return;const result=await api.request<LessonData>('block.add',{lessonId:data.lesson.id});setData(result);const block=result.blocks.at(-1)!;setSelectedBlock(block.id);setEditing(block.id);setView('notes');});}
  async function importFiles(){if(!data)return;if(!await flush.current())return;setImportOpen(true);}
  async function startPrep(){if(!data)return;if(!await flush.current())return;setImportOpen(false);setPrepOpen(true);}
  async function cancelPrep(){if(!data)return;try{await api.cancelPrep(data.lesson.id);setNotice({text:'已请求取消预校对；当前批次返回后会停止，已返回的结果和原资料保留。',error:false});}catch(value){error(value);}}
  async function copied(segment:Segment){if(!data)return;await operation(async()=>{const added=await api.request<LessonData>('block.add',{lessonId:data.lesson.id});const block=added.blocks.at(-1)!;const material=data.materials.find(m=>m.id===segment.material_id)!;const result=await api.request<LessonData>('block.save',{blockId:block.id,title:material.name.replace(/\.[^.]+$/,'')+' / '+segment.page,kind:'概念',content:makeDocument(segment.text),sources:[segment.id],expectedVersion:block.version});setData(result);setView('notes');setSelectedBlock(block.id);setNotice({text:'已将这段确认文字复制为知识块，可以继续整理。',error:false});});}
  async function exportNotes(format:string){if(!data)return;await operation(async()=>{if(!await flush.current())return;const result=await api.exportFile('lesson',data.lesson.id,format);if(result){setModal('');setNotice({text:'已导出到 '+result.path,error:false});}});}
  async function showSettings(){await operation(async()=>{if(!await flush.current())return;setSettings(await api.getSettings());setKeyDraft('');setModal('settings');});}
  async function showHistory(block:Block){await operation(async()=>{if(!await flush.current())return;setHistory(await api.request<Revision[]>('block.history',{blockId:block.id}));setHistoryBlock(data?.blocks.find(b=>b.id===block.id)||block);setModal('history');});}
  async function openMaterial(id:string){if(!await flush.current())return;setEditing('');setDrawer('');setFocusSegment('');setReviewMaterial(id);setSideTab('materials');setView('review');}
  async function openCard(id:string){if(!await flush.current())return;try{const target=await api.request<{blockId:string;lessonId:string;courseId:string}>('card.location',{blockId:id});setCourseId(target.courseId);setLessonId(target.lessonId);setData(await api.request<LessonData>('lesson.get',{lessonId:target.lessonId}));setEditing('');setDrawer('');setView('notes');setSelectedBlock(target.blockId);setSideTab('outline');setTimeout(()=>document.getElementById('block-'+target.blockId)?.scrollIntoView({block:'start'}),80);}catch(e){error(e);}}
  useEffect(()=>api.onCardOpen(id=>{void openCard(id);}),[]);
  useEffect(()=>api.onDataChanged?.(payload=>{if(payload.lessonId===lessonId)void refreshLessonFromBackground();}),[lessonId]);
  useEffect(()=>{if(!data)return;const hasBlocks=!!data.blocks.length,hasMaterials=learningMaterials(data).length>0;setSideTab(!hasBlocks&&hasMaterials?'materials':'outline');},[data?.lesson.id,!!data?.blocks.length,!!data&&learningMaterials(data).length>0]);
  async function reloadWorkspace(){
    const all=await reloadOverview();const chosen=all.find(c=>c.id===courseId)||all[0];setCourseId(chosen?.id||'');
    const next=chosen?.lessons.find(l=>l.id===lessonId)||chosen?.lessons[0];setLessonId(next?.id||'');const latest=next?await api.request<LessonData>('lesson.get',{lessonId:next.id}):null;setData(latest);setReviewMaterial(previous=>latest&&learningMaterials(latest).some(m=>m.id===previous)?previous:latest?learningMaterials(latest)[0]?.id||'':'');setEditing('');setDrawer('');setSelectedBlock('');setCloudRevision(v=>v+1);
  }
  async function prepareDeletion(params:Record<string,unknown>){await operation(async()=>{if(!await flush.current())return;const preview=await api.request<Omit<NonNullable<typeof deletion>,'params'>>('trash.preview',params);setDeletion({...preview,params});setModal('delete');});}
  async function toggleImportant(block:Block){await operation(async()=>{if(!await flush.current())return;const latest=await api.request<LessonData>('lesson.get',{lessonId:block.lesson_id});const current=latest.blocks.find(b=>b.id===block.id)!;setData(await api.request('block.flag',{blockId:block.id,important:current.important!==1,expectedVersion:current.version}));setEditing('');});}
  const workflow=data?<LessonWorkflow data={data} disabled={busy||cloud.working} onImport={()=>void importFiles()} onReview={id=>void openMaterial(id)} onSettings={()=>void showSettings()} onRead={()=>void navigate('notes')} onRetryNotes={()=>void generateNotes()} onStartPrep={()=>void startPrep()} onCancelPrep={()=>void cancelPrep()} onGenerate={()=>void generateNotes()} onCoursewareMode={()=>void generateCoursewareOnly()} onClassroomMode={()=>void useClassroomMode()} onHybridMode={()=>void useHybridMode()}/>:null;
  const lectureUnreviewed=(data?.materials||[]).filter(m=>m.materialRole?.role==='lecture').reduce((n,m)=>n+m.segments.filter(s=>!s.reviewed&&s.text.trim()).length,0);
  const canGenerate=!['running','finish_notes'].includes(data?.automaticNotes?.state||'')&&!!data?.materials.some(m=>m.segments.some(s=>s.reviewed&&s.text.trim()))&&lectureUnreviewed===0;
  const sources=data?.materials.flatMap(m=>[...m.segments,...(m.archivedSegments||[])].map(s=>({material:m,segment:s})))||[];
  const lectureAudio=data?.materials.find(m=>m.kind==='audio'&&m.id===data?.materials.find(x=>x.materialRole?.role==='lecture')?.linkedAudioId)||data?.materials.find(m=>m.kind==='audio');
  const openCardPage=async (page:{materialId?:string;segmentId:string})=>{if(!await flush.current())return;setReviewMaterial(page.materialId||'');setFocusSegment(page.segmentId);setView('review');setTimeout(()=>document.getElementById('slide-review-'+page.segmentId)?.scrollIntoView({block:'start',behavior:'smooth'}),150);};
  const drawerBlock=data?.blocks.find(b=>b.id===drawer);
  const emptyLesson=!!data&&!data.blocks.length&&!learningMaterials(data).length;
  const inReview=['summary','reviewcards','map','tests'].includes(view);
  async function openSearch(){
    if(!await flush.current())return;
    setSearchOpen(true);
  }
  async function openSearchHit(hit:SearchHit){
    if(hit.kind==='block'){await openCard(hit.ref_id);return;}
    try{
      if(!await flush.current())return;
      const latest=await api.request<LessonData>('lesson.get',{lessonId:hit.lesson_id});
      setEditing('');setDrawer('');setSelectedBlock('');
      setCourseId(latest.lesson.course_id);setLessonId(hit.lesson_id);setData(latest);
      setView('review');setReviewMaterial(hit.material_id);setFocusSegment(hit.ref_id);
    }catch(e){error(e);}
  }
  return <div className="app"><header className="app-header"><div className="brand-icon"><img src={appIcon} alt=""/></div><span className="brand">学习笔记助手</span><span className="build-badge">{appVersion} 正式版</span><div className="header-spacer"/><span className="save-status"><Check size={14}/>{saveStatus}</span><button className="quiet" onClick={()=>void openSearch()}><Search size={17}/>搜索</button><button className="quiet" onClick={()=>void operation(async()=>{if(await flush.current()){setMaintenanceTab('versions');setModal('maintenance');}})}><History size={17}/>版本与升级</button><button className="quiet" onClick={()=>void showSettings()}><SettingsIcon size={17}/>设置</button></header>
    {notice&&<div role={notice.error?'alert':'status'} className={'status-banner'+(notice.error?' error':'')}><div className="status-banner-content"><span>{notice.text}</span>{!!notice.details?.length&&<details className="import-failures"><summary>查看失败明细（{notice.details.length}）</summary><ul>{notice.details.map((item,index)=><li key={index}><strong>{item.name}</strong>：{item.message}</li>)}</ul></details>}</div>{undoDelete&&!notice.error&&<button className="small" disabled={busy} onClick={()=>void operation(async()=>{if(!await flush.current())return;await api.request('trash.restore',{id:undoDelete});setUndoDelete(null);await reloadWorkspace();setNotice({text:'已撤销删除，资料已恢复。',error:false});})}>撤销删除</button>}<button className="quiet icon-button" aria-label="关闭提示" onClick={()=>setNotice(null)}><X size={14}/></button></div>}
    <div className="shell"><aside className="sidebar"><div className="course-control"><select aria-label="选择课程" value={courseId} onChange={e=>void chooseCourse(e.target.value)}><option value="" disabled>选择课程</option>{courses.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select><button aria-label="新建课程" className="icon-button" onClick={()=>{setNewName('');setModal('course');}}><Plus size={17}/></button></div>
      <div className="lesson-heading"><span>课程课次</span><button className="quiet icon-button" disabled={!course} aria-label="新建课次" onClick={()=>{setNewName('');setNewChapter('');setModal('lesson');}}><Plus size={15}/></button></div><div className="lesson-list">{course&&[...new Set(course.lessons.map(l=>l.chapter))].map(chapter=><section key={chapter} className="chapter-group"><div className="chapter-heading"><span>{chapter}</span><button className="quiet icon-button" aria-label={'删除章节 '+chapter} disabled={busy} onClick={()=>void prepareDeletion({kind:'chapter',courseId:course.id,chapter})}><Trash2 size={13}/></button></div>{course.lessons.filter(l=>l.chapter===chapter).map(l=><button key={l.id} className={'lesson-item'+(l.id===lessonId?' active':'')} onClick={()=>void chooseLesson(l.id)}><FileText size={15}/><span>{l.title}</span></button>)}</section>)}{course&&!course.lessons.length&&<div className="side-empty">添加课次，开始整理这门课程。</div>}</div>
      
      <div className="side-tabs"><button className={sideTab==='outline'?'active':''} onClick={()=>setSideTab('outline')}>笔记目录</button><button className={sideTab==='materials'?'active':''} onClick={()=>setSideTab('materials')}>本课资料</button></div><div className="side-content">{sideTab==='outline'?(data?.blocks.length?data.blocks.map((b,i)=><div className="outline-group" key={b.id}><button className={'outline-item'+(selectedBlock===b.id?' active':'')} onClick={()=>{void (async()=>{await navigate('notes');setSelectedBlock(b.id);setTimeout(()=>document.getElementById('block-'+b.id)?.scrollIntoView({behavior:'smooth',block:'start'}),50);})();}}><span className="outline-number">{String(i+1).padStart(2,'0')}</span>{b.title}</button>{selectedBlock===b.id&&<OutlineBlocks block={b} onJump={id=>document.getElementById('note-block-'+id)?.scrollIntoView({behavior:'smooth',block:'start'})}/>}</div>):<div className="side-empty">知识块的标题会出现在这里。</div>):data&&learningMaterials(data).length?learningMaterials(data).map(m=><div className="material-row" key={m.id}><button className={'material-link'+(view==='review'&&reviewMaterial===m.id?' active':'')} onClick={()=>void openMaterial(m.id)} title={m.name}><FileIcon kind={m.kind}/><span>{m.name}<br/><span className="file-state">{purposeName(m)} · {materialState(m)}</span><small className="material-time">导入 {formatTime(m.created)}</small></span></button><button className="quiet icon-button danger-text" aria-label={'删除资料 '+m.name} disabled={busy} onClick={()=>void prepareDeletion({kind:'material',materialId:m.id})}><Trash2 size={14}/></button></div>):<div className="side-empty">导入本课录音、文字、课件和照片。</div>}</div><div className="sidebar-footer"><button className="quiet trash-shortcut" onClick={()=>void operation(async()=>{if(await flush.current()){setMaintenanceTab('trash');setModal('maintenance');}})}><Trash2 size={14}/>回收站</button></div>
    </aside><main className="main"><div className="context-bar"><div className="breadcrumb"><span>{course?.name||'我的课程'}</span>{data&&<><ChevronRight size={13}/><span>{data.lesson.chapter}</span><ChevronRight size={13}/><span>{data.lesson.title}</span></>}</div><div className="context-actions"><input hidden type="file" accept=".json" ref={figureAuditInput} aria-label="配图调整方案文件" onChange={e=>{const file=e.currentTarget.files?.[0];e.currentTarget.value='';if(file)void importFigureAudit(file);}}/>{data&&<details className="lesson-menu"><summary>管理本课</summary><div><button disabled={busy||cloud.working} title="导入已经核对的配图和裁剪位置，不改正文，不调用模型" onClick={()=>figureAuditInput.current?.click()}>导入配图调整方案 · 免费</button><button disabled={busy||!data.blocks.length} onClick={()=>void prepareDeletion({kind:'notes',lessonId:data.lesson.id})}>清空本课笔记</button><button disabled={busy} onClick={()=>void prepareDeletion({kind:'lesson',lessonId:data.lesson.id})}>删除本课</button></div></details>}{!(emptyLesson&&view==='notes')&&<button disabled={!data||busy} onClick={()=>void importFiles()}><Upload size={15}/>{busy?'处理中…':'导入资料'}</button>}<button disabled={!data?.blocks.length||busy} onClick={()=>setModal('export')}><Download size={15}/>导出笔记</button></div></div>
      <nav className="view-tabs" aria-label="工作台页面">{[{id:'notes',label:'笔记'},{id:'review',label:'资料校对'},{id:'study',label:'复习'}].map(tab=>{const active=tab.id==='study'?inReview:view===tab.id;return <button key={tab.id} className={active?'active':''} aria-current={active?'page':undefined} onClick={()=>void navigate(tab.id==='study'?'summary':tab.id)}><span className="tab-label">{tab.label}</span></button>})}</nav>
      {inReview&&<nav className="review-subnav" aria-label="复习导航">{[{id:'summary',label:'复习摘要'},{id:'reviewcards',label:'复习卡片'},{id:'map',label:'课程导图'},{id:'tests',label:'考前复习'}].map(tab=><button key={tab.id} className={view===tab.id?'active':''} aria-current={view===tab.id?'page':undefined} onClick={()=>void navigate(tab.id)}>{tab.label}</button>)}</nav>}
    <div id="review-actions-dock" className="review-actions-dock"/>
    <Suspense fallback={<div className="loading">正在打开页面…</div>}>
      {loading?<div className="loading">正在打开本机课程…</div>:!course?<div className="page"><Empty icon={<Library size={29}/>} title="建立你的第一门课程" text="按课程和课次整理录音、课件与笔记。可以从常学的课程开始，也可以自定义名称。"><div className="suggestions">{['动物生理学','细胞生物学','动物繁殖学'].map(name=><button key={name} disabled={busy} onClick={()=>void createCourse(name)}>{name}</button>)}</div><button className="primary" onClick={()=>{setNewName('');setModal('course');}}><Plus size={16}/>自定义课程</button></Empty></div>:view==='map'?<KnowledgeMapPage course={course} revision={cloudRevision} onError={error} onOpenCard={openCard}/>:!data?<div className="page"><Empty icon={<FileText size={29}/>} title={course.lessons.length?'正在打开课次':'添加第一节课'} text="每节课保存对应资料、校对结果和知识块，课程导图会逐步汇集各节课的笔记。"><button className="primary" onClick={()=>{setNewName('');setNewChapter('');setModal('lesson');}}><Plus size={16}/>添加课次</button></Empty></div>:view==='reviewcards'?<ReviewCards lessonId={data.lesson.id} courseId={data.lesson.course_id} revision={cloudRevision} onOpenCard={openCard} onError={error}/>:view==='review'?<div className="page">{workflow}<MaterialUsageReport data={data} onOpen={id=>void openMaterial(id)} onSetPrimary={id=>void setPrimaryTranscript(id)} onSetDuration={minutes=>void setLessonDuration(minutes)}/><ReviewWorkspacePage onDelete={prepareDeletion} key={data.lesson.id} revision={cloudRevision} registerBackground={setBackgroundReady} data={data} onSaved={(next:LessonData)=>{setData(next);setNotice(null);}} onError={error} onCopied={copied} onLaunch={cloud.launch} onShowJob={cloud.show} materialId={reviewMaterial} focusSegment={focusSegment} registerFlush={(callback:(()=>Promise<boolean>))=>{flush.current=callback;}}/></div>:view==='notes'?<div className="page">{!emptyLesson&&workflow}<div className="note-layout"><div className="note-page">
<div className="note-heading"><div><h1>{data.lesson.title}</h1>{!emptyLesson&&<><div className="focus-legend"><span><i/>我的重点</span><span><i/>录音重点</span></div><div className="metadata-line"><span><FileText size={13}/>{learningMaterials(data).length} 份资料</span><span><FileCheck size={13}/>{sources.filter(s=>s.segment.reviewed).length} 段已校对</span><span><BookOpen size={13}/>{data.blocks.length} 个知识块</span></div></>}</div>{!emptyLesson&&<div className="context-actions"><button disabled={busy||cloud.working||!data.blocks.length} title="本机整理阅读层次，不调用 AI、不改写正文" onClick={()=>void operation(async()=>{if(!await flush.current())return;const r=await api.request<{data:LessonData;report:{changedCards:number;images:number}}>('note.figure_layout',{lessonId:data.lesson.id});setData(r.data);setNotice({text:`已整理 ${r.report.changedCards} 张卡片，附入 ${r.report.images} 张资料图；正文未改写，新增费用 0 元。`,error:false});})}>优化排版 · 免费</button><button disabled={busy||cloud.working} title="采用后高亮已有笔记，不新增卡片" onClick={()=>void cloud.launch({action:'focus',lessonId:data.lesson.id})}>根据录音标出重点</button><button className="primary" disabled={busy||cloud.working||!canGenerate} title={canGenerate?'从已处理资料生成笔记':lectureUnreviewed?`还有 ${lectureUnreviewed} 段课堂转写未校对，确认后才能生成`:'先导入资料并完成校对'} onClick={()=>void generateNotes()}>生成详细笔记与摘要</button><button disabled={busy} onClick={()=>void addBlock()}><Plus size={15}/>添加知识块</button></div>}</div>
        {data.blocks.length?data.blocks.map((block,index)=><article id={'block-'+block.id} key={block.id} tabIndex={0} role="group" aria-label={'知识块 '+block.title} onFocus={()=>{if(!editing||editing===block.id)setSelectedBlock(block.id);}} className={'knowledge-block'+(block.important===1?' important-block':'')+(selectedBlock===block.id?' selected':'')+(editing!==block.id&&(data.cardContext?.[block.id]?.pages||[]).length?' has-pages':'')} onClick={()=>{if(editing&&editing!==block.id)return;setSelectedBlock(block.id);}}>
          {editing!==block.id&&!!(data.cardContext?.[block.id]?.pages||[]).length&&<CardPageThumbs pages={data.cardContext?.[block.id]?.pages||[]} title={block.title}/>}
          <div className="card-main">{editing===block.id?<BlockEditor key={block.id} block={block} data={data} onSaved={setData} onError={error} onStatus={setSaveStatus} registerFlush={(callback:(()=>Promise<boolean>))=>{flush.current=callback;}}/>:<><div className="block-heading"><div className="card-heading-meta"><span>知识卡片 {String(index+1).padStart(2,'0')} / {data.blocks.length}</span><span>{block.section||'课堂知识'}</span></div><span className="kind">{block.kind}</span>{block.priority&&<span className="priority-badge" aria-label={'重要度 '+block.priority}>{'★'.repeat(block.priority)}</span>}{/^本单元(?:整理未完整返回|自动写作未完成)/.test(contentText(block.content))&&<span className="importance-label">生成未完成 · 可重新生成本单元</span>}{block.enrichment&&<span className="importance-label">教材补充</span>}{block.hybrid&&<span className="importance-label">课件为主 · 录音补充</span>}{block.important===1&&<span className="importance-label">★ 我标注的重点</span>}<h2><InlineText text={block.title}/></h2></div><CardBody node={block.content}/><CardLinks block={block} context={data.cardContext?.[block.id]} audioId={lectureAudio?.id} data={data} onSaved={setData} onError={error} onOpenPage={openCardPage} onEdit={()=>{void (async()=>{if(!await flush.current())return;setSelectedBlock(block.id);setEditing(block.id);})();}}/><CardReviewNotices disabled={busy} items={data.automaticNotes?.reviewNotices?.filter(n=>n.blockId===block.id)||[]} onEdit={()=>{void (async()=>{if(!await flush.current())return;setSelectedBlock(block.id);setEditing(block.id);})();}}/><div className="block-meta"><Link size={12}/>{block.sources.length?'关联 '+block.sources.length+' 处资料':'人工笔记 · 尚未关联出处'}<span>版本 {block.version}</span><span>{block.generatedAt?'生成于 ':block.timeOrigin==='legacy'?'首次记录（旧版）':'创建于 '}{formatTime(block.generatedAt||block.createdAt)}</span>{block.createdAt&&block.updated!==block.createdAt&&<span>修改于 {formatTime(block.updated)}</span>}</div></>}
          {block.source_stale>0&&<div className="warning">关联资料已修改或删除，请核对这块笔记；可恢复资料或编辑出处。<button className="small" disabled={busy||block.sources.some(ref=>!sources.find(s=>s.segment.id===ref.segmentId)?.segment.reviewed)} onClick={()=>void operation(async()=>{if(!await flush.current())return;const latest=await api.request<LessonData>('lesson.get',{lessonId:data.lesson.id});const current=latest.blocks.find(b=>b.id===block.id)!;setData(await api.request('block.save',{blockId:current.id,title:current.title,kind:current.kind,content:current.content,sources:current.sources.map(s=>s.segmentId),expectedVersion:current.version}));})}>已核对，更新出处</button></div>}
          <KnowledgeCardExtras block={block} selected={selectedBlock===block.id} onSaved={setData} onError={error} onOpenCard={openCard} renderText={text=><RichContent node={makeDocument(text)}/>}/>
          {selectedBlock===block.id&&<div className="block-actions"><button className="small" disabled={busy} onClick={()=>{void (async()=>{if(!await flush.current())return;setEditing(editing===block.id?'':block.id);})();}}><Pencil size={13}/>{editing===block.id?'完成编辑':'编辑'}</button><button className="small" disabled={busy||block.position===0} onClick={()=>void operation(async()=>{if(!await flush.current())return;setData(await api.request('block.move',{blockId:block.id,direction:'up'}));})}><ArrowUp size={13}/>上移</button><button className="small" disabled={busy||block.position===data.blocks.length-1} onClick={()=>void operation(async()=>{if(!await flush.current())return;setData(await api.request('block.move',{blockId:block.id,direction:'down'}));})}><ArrowDown size={13}/>下移</button><button className="small" onClick={()=>setDrawer(drawer===block.id?'':block.id)}><Link size={13}/>出处</button><button className="small" onClick={()=>void showHistory(block)}><History size={13}/>历史版本</button><button className="small" disabled={busy} onClick={()=>void toggleImportant(block)}><Star size={13}/>{block.important===1?'取消重点':'标为重点'}</button><button className="small danger-text" disabled={busy} onClick={()=>void prepareDeletion({kind:'block',blockId:block.id})}><Trash2 size={13}/>删除知识块</button></div>}
        </div></article>):<div className="note-empty"><Empty icon={<Pencil size={28}/>} title="把本课知识整理成块" text="先导入并校对资料，或手动添加知识块。每块都能独立编辑、调整顺序并关联出处。">{emptyLesson&&<div className="empty-actions"><button className="primary" onClick={()=>void importFiles()}><Upload size={15}/>导入资料</button><button onClick={()=>void addBlock()}><Plus size={15}/>添加知识块</button></div>}</Empty></div>}
      </div>{drawerBlock&&<aside className="source-drawer"><div className="drawer-header"><h3>知识块出处</h3><button className="quiet icon-button" aria-label="关闭出处" onClick={()=>setDrawer('')}><X size={15}/></button></div>{drawerBlock.sources.length?drawerBlock.sources.map(source=>{const item=sources.find(s=>s.segment.id===source.segmentId);return !item?<div className="citation" key={source.segmentId}><strong>这处资料已删除</strong><p className="muted">可从回收站恢复资料，或编辑知识块重新关联出处。</p></div>:<div className="citation" key={source.segmentId}><strong>{item.material.name}</strong><div className="muted">{item.segment.page} / 校对版本 {source.version}</div><p>{item.segment.text}</p>{(source.version!==item.segment.version||!item.segment.reviewed)&&<div className="warning">这里展示当前资料文字（版本 {item.segment.version}）；笔记原关联的版本 {source.version} 已失效。</div>}<button className="small" onClick={()=>{void (async()=>{if(!await flush.current())return;setEditing('');setReviewMaterial(item.material.id);setView('review');})();}}>打开校对页</button></div>;}):<p className="muted">这是人工笔记。编辑时可关联本课已经校对的资料。</p>}</aside>}</div></div>:<div className="page">{view==='summary'?<Summary lesson={data.lesson} courseName={course?.name||''} revision={cloudRevision} onLaunch={cloud.launch} onError={error}/>:<ReviewPage key={data.lesson.id} course={course} lessonId={data.lesson.id} revision={cloudRevision} onLaunch={cloud.launch} onError={error} registerFlush={(fn:()=>Promise<boolean>)=>{flush.current=fn;}}/>}</div>}

    <div id="review-audio-dock" className="review-audio-dock"/></Suspense></main></div><footer className="footer-strip">{busy&&<span className="footer-status">正在处理本机资料</span>}<CloudActivity hidden={cloud.isOpen} onOpen={cloud.show} onError={error}/></footer>
    <Suspense fallback={null}>
    {modal==='course'&&<Modal title="新建课程" onClose={()=>setModal('')} footer={<><button onClick={()=>setModal('')}>取消</button><button className="primary" disabled={!newName.trim()||busy} onClick={()=>void createCourse(newName)}>创建课程</button></>}><label>课程名称<input autoFocus value={newName} onChange={e=>setNewName(e.target.value)} placeholder="例如：动物生理学" onKeyDown={e=>{if(e.key==='Enter'&&newName.trim())void createCourse(newName);}}/></label></Modal>}
    {modal==='lesson'&&<Modal title="新建课次" onClose={()=>setModal('')} footer={<><button onClick={()=>setModal('')}>取消</button><button className="primary" disabled={!newName.trim()||busy} onClick={()=>void createLesson()}>创建课次</button></>}><label>课次标题<input autoFocus value={newName} onChange={e=>setNewName(e.target.value)} placeholder="例如：第 1 课 神经与体液调节"/></label><label>所属章节<input value={newChapter} onChange={e=>setNewChapter(e.target.value)} placeholder="例如：第一章"/></label></Modal>}
    {modal==='export'&&<Modal title="导出本课笔记" onClose={()=>setModal('')}><p className="modal-hint">从当前保存的知识块生成文件，并保留出处。导出前会保存正在编辑的内容。</p><div className="export-options">{[{format:'docx',title:'Word 文档',hint:'可编辑正文、标题和基础文字格式'},{format:'markdown',title:'Markdown 文件',hint:'保存文字、列表与出处'},{format:'pdf',title:'PDF 文档',hint:'A4 排版，便于阅读和打印'}].map(item=><button key={item.format} disabled={busy} onClick={()=>void exportNotes(item.format)}><FileText size={20}/><span>{item.title}<small>{item.hint}</small></span></button>)}</div></Modal>}
    {modal==='settings'&&settings&&<Modal title="软件设置" onClose={()=>setModal('')} footer={<><button onClick={()=>setModal('')}>关闭</button><button className="primary" disabled={busy} onClick={()=>void operation(async()=>{setSettings(await api.saveSettings({...settings,apiKey:keyDraft}));setKeyDraft('');setNotice({text:'百炼配置已保存，密钥使用本机加密保存。',error:false});setModal('');})}>保存设置</button></>}>
      <section><h3>本机资料</h3><p className="modal-hint">{settings.dataDirectory}</p><button className="small" onClick={()=>void api.openDataDirectory().catch(error)}><FolderOpen size={15}/>打开数据目录</button></section>
      <details className="settings-section advanced-settings"><summary>高级设置：联网核验（一般不用改）</summary><label className="checkbox-row"><input type="checkbox" checked={settings.onlineVerification!==false} onChange={e=>setSettings({...settings,onlineVerification:e.target.checked})}/>允许联网核验已有内容，保留来源</label><p className="modal-hint">只核验本课已有术语、图名及专业疑点，不添加课外知识。笔记生成不自动添加课外知识；只有校对和已有内容的疑点核对会按此设置查找来源（DeepSeek 与千问文本模型均可）。网页与修改依据在处理记录中保留；搜索按 3 元/千次估算（北京标准价，前 2000 次免费及优惠未抵扣），额外模型输入也会产生费用，实际账单以新版百炼控制台「模型 &gt; 管理及费用 &gt; 费用用量」为准。</p><p className="modal-hint">生成笔记时先拟提纲、分组写作，再检查课堂内容、补漏并分批核查，最后生成复习包。每张卡带回忆提示、自测和折叠详情，已有卡片优先复用，人工改写内容不会被自动覆盖。</p></details>
      <section className="settings-section"><h3>阿里云百炼 · 华北2（北京）</h3><p className="modal-hint">保存密钥后，可在开始处理前预览费用。资料和笔记主要保存在本机。</p><label>业务空间 ID 或 API Host<input value={settings.workspaceId||''} onChange={e=>setSettings({...settings,workspaceId:e.target.value})} placeholder="粘贴新版百炼控制台的 API Host（如 llm-xxx.cn-beijing.maas.aliyuncs.com），或只填业务空间 ID；留空使用旧兼容域名"/></label><label>API 密钥<input type="password" autoComplete="off" value={keyDraft} onChange={e=>setKeyDraft(e.target.value)} placeholder={settings.hasKey?'已加密保存；留空保留原密钥':'填写北京地域按量付费 API Key（sk- 开头）'}/></label><p className="modal-hint">新版百炼控制台的 API Key 只在创建时完整显示一次，请使用北京地域按量付费的 sk- 密钥（不是 sk-sp- 套餐密钥）。填写业务空间后，请使用该空间的 Key，并确认业务空间已授权模型、Key 的模型范围和 IP 白名单允许本机；推荐使用业务空间专属 API Host，留空才使用旧兼容域名。密钥仅在本机加密保存，不会写入备份或返回页面。</p><p className="modal-hint">笔记按课堂材料写作。程序会检查正文是否讲到课堂中明确命名的内容，补写后分批核查。仍有遗漏时，可在复习摘要的“覆盖与出处”中查看。</p><label>笔记生成模型<select aria-label="笔记生成模型" value={settings.notesModel||'deepseek-v4.1-flash-1214'} onChange={e=>setSettings({...settings,notesModel:e.target.value})}><option value="deepseek-v4.1-flash-1214">DeepSeek V4.1 Flash 1214 · 当前默认</option><option value="deepseek-v4.1-flash-1017">DeepSeek V4.1 Flash 1017 · 旧快照（复现旧结果）</option><option value="deepseek-v4-pro-0813">DeepSeek V4 Pro · 兼容选项，费用较高</option></select></label><p className="modal-hint">旧千问设置和旧版默认的 Flash 1017 会一次性迁移到 Flash 1214。当前默认统一使用 V4.1 Flash 1214，不主动建议升级 Pro；1017 和 Pro 可按需手动选择。保存后会按所选模型实际调用，已有回执继续复用；切换新快照会重新调用模型，不沿用旧快照的缓存。</p><label>专业审校模型<select aria-label="专业审校模型" value={settings.auditModel||'deepseek-v4.1-flash-1214'} onChange={e=>setSettings({...settings,auditModel:e.target.value})}><option value="deepseek-v4.1-flash-1214">DeepSeek V4.1 Flash 1214 · 当前默认</option><option value="deepseek-v4.1-flash-1017">DeepSeek V4.1 Flash 1017 · 旧快照（复现旧结果）</option><option value="deepseek-v4-pro-0813">DeepSeek V4 Pro · 兼容选项，费用较高</option></select></label><p className="modal-hint">生成与审校分别记录用量估算。DeepSeek V4 Pro 按北京忙时每百万输入 9 元、输出 27 元估算；Flash 1017 与 1214 均为 2 元、8 元。当前默认统一使用 Flash 1214；同一模型审校有自偏好风险，因此审校仍以独立提示和证据核对为准。</p><label>关键图表复核模型<select aria-label="关键图表复核模型" value={settings.figureModel||'deepseek-v4.1-flash-1214'} onChange={e=>setSettings({...settings,figureModel:e.target.value})}><option value="deepseek-v4.1-flash-1214">DeepSeek V4.1 Flash 1214 · 图文理解（默认）</option><option value="deepseek-v4.1-flash-1017">DeepSeek V4.1 Flash 1017 · 旧快照</option></select></label><label>录音转写模型<select aria-label="录音转写模型" value={settings.speechModel||'qwen-audio-3.1-asr-flash-filetrans'} onChange={e=>setSettings({...settings,speechModel:e.target.value})}><option value="qwen-audio-3.1-asr-flash-filetrans">Qwen-Audio-3.1 ASR · 支持课程热词（默认）</option></select></label><p className="modal-hint">录音转写与笔记模型分开计费。Qwen-Audio-3.1 按音频输入每百万 Token 0.8 元、输出 2.7 元估算，本机课程术语表会作为免费热词随转写请求发送；旧 Qwen3 ASR 已停用，旧设置会自动迁移，历史回执仍按原价保留。已有转写继续复用，不重复收费。参考图片中的课外内容不直接扩写进笔记。</p><p className="modal-hint">按北京时间自然月显示费用估算，不设置本机额度、不因估算金额暂停处理。实际费用和使用限制以阿里云控制台为准。</p><details className="model-details"><summary>查看模型与接入地址</summary><p className="modal-hint">校对：{settings.textModel}<br/>笔记：{settings.notesModel}<br/>审校：{settings.auditModel}<br/>图片初识别：{settings.visionModel}<br/>关键图表复核：{settings.figureModel}<br/>录音：{settings.speechModel}<br/>{settings.endpoint}<br/>内置价格核对日期：2026-12-22（联网搜索按 3 元/千次估算）。标准价估算未扣免费额度及优惠，实际费用以新版百炼控制台「模型 &gt; 管理及费用 &gt; 费用用量」为准。</p></details><button disabled={!settings.hasKey||busy||cloud.working} onClick={()=>void operation(async()=>{if(keyDraft.trim()){setSettings(await api.saveSettings({...settings,apiKey:keyDraft}));setKeyDraft('');}else setSettings(await api.saveSettings(settings));await cloud.launch({action:'test'});})}>测试文字连接</button></section>
      <BillingSettings settings={settings} onSaved={setSettings} onError={error}/>
      <CloudHistory onOpen={cloud.show} onError={error}/>
    </Modal>}
    {modal==='history'&&historyBlock&&<Modal title="知识块历史版本" onClose={()=>setModal('')}><p className="modal-hint">恢复文字会创建一个新版本。历史出处需重新核对，因此恢复后先解除旧关联。</p>{history.length?history.map(item=><div key={item.id} className="history-entry"><strong>{item.snapshot.title} / 版本 {item.snapshot.version}</strong><div className="muted" style={{fontSize:11,marginTop:5}}>{new Date(item.created).toLocaleString('zh-CN')}</div><p>{contentText(item.snapshot.content)}</p><button disabled={busy} className="small" onClick={()=>void operation(async()=>{if(!await flush.current())return;const latest=await api.request<LessonData>('lesson.get',{lessonId:data!.lesson.id});const current=latest.blocks.find(b=>b.id===historyBlock.id)!;setData(await api.request('block.restore',{blockId:current.id,revisionId:item.id,expectedVersion:current.version}));setEditing('');setModal('');setNotice({text:'已恢复历史文字，原有版本仍保留。请重新关联已校对出处。',error:false});})}>恢复这一版</button></div>):<p className="muted">修改并保存知识块后，这里会显示旧版本。</p>}</Modal>}
    {modal==='delete'&&deletion&&<Modal title="确认删除" onClose={()=>setModal('')} footer={<><button disabled={busy} onClick={()=>setModal('')}>取消</button><button className="danger" disabled={busy} onClick={()=>void operation(async()=>{if(!await flush.current())return;const removed=await api.request<{id:string}>('trash.delete',{...deletion.params,signature:deletion.signature});setUndoDelete(removed.id);setModal('');await reloadWorkspace();setNotice({text:'已移入回收站，可在“版本与升级 → 回收站”恢复。',error:false});})}>移入回收站</button></>}><h3>{deletion.title}</h3><p>{deletion.kind==='material'?`将移除这份${deletion.recording?'录音':'资料'}${deletion.attached?.length?'及对应录音（'+deletion.attached.join('、')+'）':''}。已有笔记正文保留，${deletion.blocks} 个知识块的出处将标记待核对。`:deletion.kind==='chapter'||deletion.kind==='lesson'?`将隐藏 ${deletion.lessons} 个课次及其资料、作业与笔记。`:`将移除 ${deletion.blocks} 个知识块。`}</p><p className="modal-hint">可在回收站恢复，用户原文件保留。已有导图和摘要可能需要更新。</p>{deletion.kind==='material'&&<p className="modal-hint">删除后停止这份资料的后续自动处理；已经发送到云端的任务仍可能产生费用，处理记录保留。</p>}</Modal>}
    {modal==='maintenance'&&<Modal title="版本与升级" onClose={()=>setModal('')}><Maintenance initialTab={maintenanceTab} data={data} flush={()=>flush.current()} onChanged={reloadWorkspace} onError={error}/></Modal>}
    {searchOpen&&<SearchModal open={searchOpen} onClose={()=>setSearchOpen(false)} onOpen={openSearchHit}/>}
    {importOpen&&data&&<LessonImport data={data} disabled={busy||cloud.working||prepBusy} onClose={()=>setImportOpen(false)} onData={(next:LessonData)=>setData(next)} onError={error} onStartPrep={()=>{setImportOpen(false);void startPrep();}}/>}
    {prepOpen&&data&&<PrepScope data={data} disabled={busy||cloud.working} onClose={()=>setPrepOpen(false)} onStarted={()=>{setPrepOpen(false);setImportOpen(false);setNotice({text:'已开始预校对；转写、识别和校对完成后会显示剩余疑点。',error:false});setView('review');}} onError={error}/>}
    </Suspense>
    {cloud.dialog}
  </div>;
}
