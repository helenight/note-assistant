import {useEffect,useMemo,useRef,useState} from 'react';
import {FormattedText} from './MathUI';
import {InlineText} from './Formatting';
import type {
  CloudJob,Course,Lesson,ReviewCheatSheetItem,ReviewComparisonItem,ReviewDefinitionItem,
  ReviewFillItem,ReviewJudgeItem,ReviewMcqItem,ReviewPack,ReviewPriorityItem,ReviewShortItem,
  ReviewStars,ReviewTermItem,
} from './types';

const api=window.noteAssistant;

type Scope='lesson'|'course';
type PackKind='priority'|'termsEnZh'|'definitions'|'mcq'|'fill'|'judge'|'short'|'comparisons'|'cheatSheet';
type Tagged<T>={item:T;lessonIds?:string[];stars:ReviewStars;lessonTitle:string};
type ScopedPack={lesson:Lesson;job:CloudJob;pack:ReviewPack};
type ExamQuestion={question:string;answer:string;points:string};
type ExamGroup={lesson:Lesson;questions:ExamQuestion[]};

const PACK_KINDS:PackKind[]=['priority','termsEnZh','definitions','mcq','fill','judge','short','comparisons','cheatSheet'];

type Section={id:string;title:string;kind:PackKind|'exam'};
const SECTIONS:Section[]=[
  {id:'review-priority',title:'考前优先级',kind:'priority'},
  {id:'review-chapter',title:'分章速记',kind:'priority'},
  {id:'review-terms',title:'名词英译汉',kind:'termsEnZh'},
  {id:'review-defs',title:'名词解释',kind:'definitions'},
  {id:'review-mcq',title:'选择题',kind:'mcq'},
  {id:'review-fill',title:'填空题',kind:'fill'},
  {id:'review-judge',title:'判断题',kind:'judge'},
  {id:'review-short',title:'简答题',kind:'short'},
  {id:'review-comparisons',title:'易混对比表',kind:'comparisons'},
  {id:'review-exam',title:'考试型自测',kind:'exam'},
  {id:'review-cheat',title:'考前 30 分钟',kind:'cheatSheet'},
];

function normalized(value:string){return String(value||'').replace(/\s+/g,'').replace(/[：:]/g,'');}
function starsText(stars:ReviewStars){return '★'.repeat(stars);}
function isReviewPack(value:unknown):value is ReviewPack{
  if(!value||typeof value!=='object')return false;
  const record=value as Record<string,unknown>;
  return Array.isArray(record.priority)&&Array.isArray(record.termsEnZh)&&Array.isArray(record.definitions)
    &&Array.isArray(record.mcq)&&Array.isArray(record.fill)&&Array.isArray(record.judge)
    &&Array.isArray(record.short)&&Array.isArray(record.comparisons)&&Array.isArray(record.cheatSheet);
}
function parseExam(text:string):ExamQuestion[]{
  const blocks=String(text||'').split(/\n\s*\n/).map(block=>block.trim()).filter(Boolean);
  const out:ExamQuestion[]=[];
  for(const block of blocks){
    const lines=block.split('\n').map(line=>line.trim()).filter(Boolean);
    if(!lines.length)continue;
    const question=lines[0].replace(/^\s*\d+[.、]\s*/,'').trim();
    let answer='',points='';
    for(const line of lines.slice(1)){
      const answerMatch=line.match(/^参考答案[：:]\s*(.*)$/);
      if(answerMatch){answer=answerMatch[1];continue;}
      const pointMatch=line.match(/^得分点[：:]\s*(.*)$/);
      if(pointMatch){points=pointMatch[1];continue;}
      if(!answer)answer=line;
      else points=points?points+' '+line:line;
    }
    if(question)out.push({question,answer,points});
  }
  return out;
}
function mergedList<T>(items:Tagged<T>[],keyOf:(item:T)=>string):Tagged<T>[]{
  const byKey=new Map<string,Tagged<T>>();
  for(const entry of items){
    const key=keyOf(entry.item);
    const existing=byKey.get(key);
    if(!existing||entry.stars>existing.stars)byKey.set(key,entry);
  }
  return [...byKey.values()];
}
function StudyText({text}:{text:string}){
  const parts=String(text||'').split(/(\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|(?<!\\)\$[^$\n]+?\$|\\\([^\n]+?\\\))/g);
  return <>{parts.map((part,index)=>/^(?:\$\$[\s\S]+\$\$|\\\[[\s\S]+\\\]|\$[^$\n]+\$|\\\([^\n]+\\\))$/.test(part)?<FormattedText key={index} text={part}/>:<InlineText key={index} text={part}/>)}</>;
}
function StudyTable({columns,rows}:{columns:string[];rows:string[][]}){
  return <div className="review-table"><div className="review-table-wrap"><table className="study-note-table"><thead><tr>{columns.map((column,index)=><th key={index}><StudyText text={column}/></th>)}</tr></thead><tbody>{rows.map((row,rowIndex)=><tr key={rowIndex}>{columns.map((_,cellIndex)=><td key={cellIndex}><StudyText text={row[cellIndex]||''}/></td>)}</tr>)}</tbody></table></div></div>;
}
function Item({stars,children,className=''}:{stars:ReviewStars;children:React.ReactNode;className?:string}){
  return <article className={'review-item'+(className?' '+className:'')} data-priority={stars}>
    <span className="review-stars" aria-label={'重要度 '+stars}>{starsText(stars)}</span>
    <div className="review-item-body">{children}</div>
  </article>;
}

export function ReviewPackPage({course,lessonId,revision,onLaunch,onError}:{course:Course;lessonId:string;revision:number;onLaunch:(params:Record<string,unknown>)=>Promise<void>;onError:(value:unknown)=>void}){
  const [jobs,setJobs]=useState<CloudJob[]>([]);
  const [runningPacks,setRunningPacks]=useState<CloudJob[]>([]);
  const [scope,setScope]=useState<Scope>('lesson');
  const [lessonFilter,setLessonFilter]=useState('all');
  const [hideAnswers,setHideAnswers]=useState(false);
  const [onlyTop,setOnlyTop]=useState(false);
  const [progress,setProgress]=useState(0);
  const [printing,setPrinting]=useState(false);
  const [activeSection,setActiveSection]=useState('review-priority');
  const rootRef=useRef<HTMLDivElement>(null);

  useEffect(()=>{
    let active=true;
    void (async()=>{
      // Three light, action-filtered lists stay inside the 500-row window even
      // on long courses. Only the selected jobs are expanded in full.
      const [completedPacks,adoptedNotes,running]=await Promise.all([
        api.request<CloudJob[]>('cloud.list',{light:true,action:'review_pack',status:'completed',limit:500}),
        api.request<CloudJob[]>('cloud.list',{light:true,action:'notes',adopted:true,status:'completed',limit:500}),
        api.request<CloudJob[]>('cloud.list',{light:true,action:'review_pack',running:true,limit:500}),
      ]);
      const latest=(items:CloudJob[])=>{
        const map=new Map<string,CloudJob>();
        for(const job of items){
          if(!job?.target)continue;
          const existing=map.get(job.target);
          if(!existing||String(job.created||'')>String(existing.created||''))map.set(job.target,job);
        }
        return [...map.values()];
      };
      const [packs,notes]=await Promise.all([
        Promise.all(latest(completedPacks).map(job=>api.request<CloudJob>('cloud.job',{id:job.id}))),
        Promise.all(latest(adoptedNotes).map(job=>api.request<CloudJob>('cloud.job',{id:job.id}))),
      ]);
      if(!active)return;
      setJobs([...packs,...notes]);
      setRunningPacks(running);
    })().catch(onError);
    return()=>{active=false;};
  },[revision]);

  const packs=useMemo(()=>{
    const map=new Map<string,ScopedPack>();
    for(const job of jobs){
      if(job.action!=='review_pack'||job.status!=='completed'||!job.result)continue;
      const pack=job.result as unknown as ReviewPack;
      if(!isReviewPack(pack))continue;
      const packLesson=pack.meta?.lessonId||(pack.lessonId||job.target);
      if(!packLesson||map.has(packLesson))continue;
      const lesson=course.lessons.find(item=>item.id===packLesson);
      if(!lesson)continue;
      map.set(packLesson,{lesson,job,pack});
    }
    return map;
  },[jobs,course.lessons]);

  const notesByLesson=useMemo(()=>{
    const map=new Map<string,CloudJob>();
    for(const job of jobs){
      if(job.action!=='notes'||job.status!=='completed'||!job.adopted||!job.result||map.has(job.target))continue;
      map.set(job.target,job);
    }
    return map;
  },[jobs]);

  const scopedLessons=useMemo(()=>scope==='lesson'?course.lessons.filter(lesson=>lesson.id===lessonId):course.lessons,[scope,course.lessons,lessonId]);

  const scopedPacks=useMemo<ScopedPack[]>(()=>scopedLessons.flatMap(lesson=>{const entry=packs.get(lesson.id);return entry?[entry]:[];}),[scopedLessons,packs]);

  const generatingLessons=useMemo(()=>new Set(runningPacks.map(job=>job.target).filter(Boolean)),[runningPacks]);

  const emptyPack=useMemo(()=>{
    const selected=scopedPacks.filter(entry=>scope!=='course'||lessonFilter==='all'||entry.lesson.id===lessonFilter);
    if(!selected.length)return false;
    return selected.every(entry=>PACK_KINDS.every(kind=>!((entry.pack[kind]||[]).length)));
  },[scopedPacks,scope,lessonFilter]);

  const lists=useMemo(()=>{
    const build=<T extends {stars:ReviewStars;sourceIds:string[]}>(kind:PackKind,pick:(pack:ReviewPack)=>T[]):Tagged<T>[]=>{
      const out:Tagged<T>[]=[];
      const resolveLesson=(value:string)=>{
        const match=course.lessons.find(lesson=>lesson.id===value||lesson.title===value);
        return match?match.id:value;
      };
      for(const entry of scopedPacks){
        const sourceLessons=new Map<string,string>();
        // Prefer the worker's lessonId; it disambiguates lessons with the same
        // title. Older jobs only carry the title, which resolves as a fallback.
        for(const source of entry.job.sources||[]){
          if(!source.id)continue;
          if(source.lessonId)sourceLessons.set(source.id,source.lessonId);
          else if(source.lesson)sourceLessons.set(source.id,resolveLesson(source.lesson));
        }
        for(const item of pick(entry.pack)||[]){
          let lessonIds:string[]|undefined;
          if(kind==='priority'){
            const raw=(item as unknown as ReviewPriorityItem).lesson;
            const match=course.lessons.find(lesson=>lesson.id===raw||lesson.title===raw);
            lessonIds=[match?match.id:entry.lesson.id];
          }else{
            const resolved=new Set<string>();
            for(const sourceId of item.sourceIds||[]){const sourceLesson=sourceLessons.get(sourceId);if(sourceLesson)resolved.add(sourceLesson);}
            lessonIds=resolved.size?[...resolved]:[entry.lesson.id];
          }
          out.push({item,lessonIds,stars:item.stars,lessonTitle:entry.lesson.title});
        }
      }
      return out;
    };
    return {
      priority:mergedList(build('priority',pack=>pack.priority),(item:ReviewPriorityItem)=>normalized(item.topic)),
      termsEnZh:mergedList(build('termsEnZh',pack=>pack.termsEnZh),(item:ReviewTermItem)=>normalized(item.en)),
      definitions:mergedList(build('definitions',pack=>pack.definitions),(item:ReviewDefinitionItem)=>normalized(item.term)),
      mcq:mergedList(build('mcq',pack=>pack.mcq),(item:ReviewMcqItem)=>normalized(item.q)),
      fill:mergedList(build('fill',pack=>pack.fill),(item:ReviewFillItem)=>normalized(item.q)),
      judge:mergedList(build('judge',pack=>pack.judge),(item:ReviewJudgeItem)=>normalized(item.q)),
      short:mergedList(build('short',pack=>pack.short),(item:ReviewShortItem)=>normalized(item.q)),
      comparisons:mergedList(build('comparisons',pack=>pack.comparisons),(item:ReviewComparisonItem)=>normalized(item.title)+'|'+item.columns.map(normalized).join('|')),
      cheatSheet:mergedList(build('cheatSheet',pack=>pack.cheatSheet),(item:ReviewCheatSheetItem)=>normalized(item.label)),
    };
  },[scopedPacks,course.lessons]);

  const exams=useMemo<ExamGroup[]>(()=>scopedLessons.flatMap(lesson=>{
    const notes=notesByLesson.get(lesson.id);
    const summary=(notes?.result?.summary||[]) as {title:string;text:string}[];
    const exam=summary.find(item=>item.title==='考试型自测');
    const questions=exam?parseExam(exam.text):[];
    return questions.length?[{lesson,questions}]:[];
  }),[scopedLessons,notesByLesson]);

  const isShown=(tagged:{lessonIds?:string[]})=>scope!=='course'||lessonFilter==='all'||!tagged.lessonIds||!tagged.lessonIds.length||tagged.lessonIds.includes(lessonFilter);
  const hasComparisons=lists.comparisons.some(isShown);
  const visibleSections=useMemo(()=>SECTIONS.filter(section=>section.kind!=='comparisons'||hasComparisons),[hasComparisons]);
  const nonTopCount=useMemo(()=>{
    const all=[...lists.priority,...lists.termsEnZh,...lists.definitions,...lists.mcq,...lists.fill,...lists.judge,...lists.short,...lists.comparisons,...lists.cheatSheet];
    return all.filter(item=>isShown(item)&&item.stars<3).length;
  },[lists,scope,lessonFilter]);

  useEffect(()=>{setLessonFilter('all');},[scope,lessonId]);

  useEffect(()=>{
    const media=window.matchMedia('print');
    const update=()=>setPrinting(media.matches);
    update();
    media.addEventListener('change',update);
    return()=>media.removeEventListener('change',update);
  },[]);

  useEffect(()=>{
    const root=rootRef.current;
    const scroller=(root?.closest('.page') as HTMLElement|null)||null;
    const update=()=>{
      if(scroller&&scroller.scrollHeight>scroller.clientHeight+1){
        const max=scroller.scrollHeight-scroller.clientHeight;
        setProgress(max>0?Math.min(100,Math.max(0,scroller.scrollTop/max*100)):100);
        return;
      }
      const doc=document.documentElement,max=doc.scrollHeight-window.innerHeight;
      const top=window.scrollY||doc.scrollTop||0;
      setProgress(max>0?Math.min(100,Math.max(0,top/max*100)):100);
    };
    update();
    if(scroller)scroller.addEventListener('scroll',update,{passive:true});
    window.addEventListener('scroll',update,{passive:true});
    window.addEventListener('resize',update);
    return()=>{if(scroller)scroller.removeEventListener('scroll',update);window.removeEventListener('scroll',update);window.removeEventListener('resize',update);};
  },[]);

  useEffect(()=>{
    const root=rootRef.current;
    const scroller=(root?.closest('.page') as HTMLElement|null)||null;
    if(!root)return;
    const nodes=visibleSections.map(section=>document.getElementById(section.id)).filter((node):node is HTMLElement=>!!node);
    if(!nodes.length)return;
    const observer=new IntersectionObserver(entries=>{
      const visible=entries.filter(entry=>entry.isIntersecting).map(entry=>entry.target.id);
      if(visible.length)setActiveSection(visible[0]);
    },{root:scroller,rootMargin:'-6% 0px -70% 0px',threshold:[0,1]});
    nodes.forEach(node=>observer.observe(node));
    return()=>observer.disconnect();
  },[visibleSections]);

  const launch=(target:string)=>{
    // A running pack occupies the same cache slot; launching again would pay
    // for a duplicate job that the worker rejects or overwrites.
    if(generatingLessons.has(target))return;
    void Promise.resolve().then(()=>onLaunch({action:'review_pack',lessonId:target})).catch(onError);
  };
  const shown=<T,>(items:Tagged<T>[])=>items.filter(isShown);
  const priority=shown(lists.priority).slice().sort((left,right)=>right.stars-left.stars).slice(0,40);
  const chapterGroups=useMemo(()=>{
    const groups=new Map<string,Tagged<ReviewPriorityItem>[]>();
    for(const tagged of shown(lists.priority)){
      const key=tagged.item.chapter||tagged.item.lesson||'未分章';
      groups.set(key,[...(groups.get(key)||[]),tagged]);
    }
    return [...groups.entries()];
  },[lists,scope,lessonFilter]);
  const visibleExams=exams.filter(group=>scope!=='course'||lessonFilter==='all'||group.lesson.id===lessonFilter);

  const statusRows=scopedLessons.map(lesson=>{
    const entry=packs.get(lesson.id);
    const notes=notesByLesson.get(lesson.id);
    const running=generatingLessons.has(lesson.id);
    if(!entry)return {lesson,missing:!running,running,stale:false};
    const metaId=entry.pack.meta?.notesJobId;
    const workerFlag=typeof entry.job.stale==='boolean';
    const stale=!!entry.job.stale||!!notes?.stale||(!workerFlag&&!!metaId&&!!notes&&metaId!==notes.id);
    return {lesson,missing:false,running,stale};
  }).filter(row=>row.missing||row.stale||row.running);

  return <div ref={rootRef} data-revision={revision} className={'review-pack-page'+(hideAnswers?' review-hide-answers':'')+(onlyTop?' review-only-top':'')}>
    <div className="review-progress" role="progressbar" aria-label="阅读进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress)}><span style={{width:progress+'%'}}/></div>
    <header className="review-pack-header">
      <div>
        <span className="review-eyebrow">考前复习 · Exam Review Pack</span>
        <h1>考前复习</h1>
        <p className="muted">{course.name} · {scope==='lesson'?'本课复习':'整门课程'} · 只依据已采用笔记与已确认资料</p>
      </div>
      <div className="review-scope">
        <label>复习范围<select aria-label="复习范围" value={scope} onChange={event=>setScope(event.target.value as Scope)}><option value="lesson">本课复习</option><option value="course">整门课程</option></select></label>
        {scope==='course'&&<label>课次筛选<select aria-label="按课次筛选" value={lessonFilter} onChange={event=>setLessonFilter(event.target.value)}><option value="all">全部课次</option>{course.lessons.map(lesson=><option key={lesson.id} value={lesson.id}>{lesson.title}</option>)}</select></label>}
      </div>
    </header>
    <div className="review-toolbar" role="toolbar" aria-label="复习工具栏">
      <button aria-pressed={hideAnswers} onClick={()=>setHideAnswers(value=>!value)}>{hideAnswers?'显示答案':'隐藏答案自测'}</button>
      <button aria-pressed={onlyTop} onClick={()=>setOnlyTop(value=>!value)}>只看 ★★★</button>
      <button onClick={()=>window.print()}>打印 / 存 PDF</button>
      {onlyTop&&<span className="review-hidden-count">已隐藏 {nonTopCount} 个非三星条目</span>}
      {onlyTop&&<button className="small" onClick={()=>setOnlyTop(false)}>显示全部</button>}
    </div>
    {emptyPack&&<div className="warning review-empty-pack">本次复习包没有生成可用内容，请重新生成或检查笔记。</div>}
    {!!statusRows.length&&<div className="review-pack-status">{statusRows.map(row=>row.running
      ?<div className="review-lesson-state" key={row.lesson.id}><span><b>{row.lesson.title}</b>：复习包正在生成，请稍候。</span><button className="small" disabled>生成中</button></div>
      :row.missing
      ?<div className="review-lesson-state" key={row.lesson.id}><span><b>{row.lesson.title}</b>：未生成复习包</span><button className="small" onClick={()=>launch(row.lesson.id)}>生成本课复习包</button></div>
      :<div className="warning review-lesson-state" key={row.lesson.id}><span><b>{row.lesson.title}</b>：复习包已过期，笔记已经变化；请重新生成后再使用。</span><button className="small" onClick={()=>launch(row.lesson.id)}>重新生成</button></div>)}</div>}
    <div className="review-pack-body">
      <nav className="review-toc" aria-label="复习目录"><div className="review-toc-title">目录</div><ol>{visibleSections.map(section=><li key={section.id}><button className={activeSection===section.id?'active':''} onClick={()=>document.getElementById(section.id)?.scrollIntoView({behavior:'smooth',block:'start'})}>{section.title}</button></li>)}</ol></nav>
      <div className="review-sections">
        <section id="review-priority" className="review-section">
          <h2>考前优先级</h2>
          {priority.length?<div className="review-table"><div className="review-table-wrap"><table className="study-note-table"><thead><tr><th>考点</th><th>课次 / 章节</th><th>最可能题型</th><th>优先级</th></tr></thead><tbody>{priority.map(tagged=><tr key={tagged.item.topic} data-priority={tagged.stars} className="review-item"><td><StudyText text={tagged.item.topic}/></td><td>{tagged.item.lesson||tagged.lessonTitle}{tagged.item.chapter?' / '+tagged.item.chapter:''}</td><td>{(tagged.item.types||[]).join('、')}</td><td><span className="review-stars">{starsText(tagged.stars)}</span></td></tr>)}</tbody></table></div></div>:<p className="muted">当前范围还没有复习包。</p>}
        </section>
        <section id="review-chapter" className="review-section">
          <h2>分章速记</h2>
          {chapterGroups.length?chapterGroups.map(([chapter,items])=><div className="review-chapter-group" key={chapter}><h3>{chapter}</h3><ul>{items.map(tagged=><li className="review-item" data-priority={tagged.stars} key={tagged.item.topic}><span className="review-stars">{starsText(tagged.stars)}</span><span><StudyText text={tagged.item.topic}/>{!!(tagged.item.types||[]).length&&<em className="review-types">{(tagged.item.types||[]).join('、')}</em>}</span></li>)}</ul></div>):<p className="muted">当前范围还没有分章速记。</p>}
        </section>
        <section id="review-terms" className="review-section">
          <h2>名词英译汉</h2>
          {shown(lists.termsEnZh).length?<ul className="review-term-list">{shown(lists.termsEnZh).map(tagged=><li className="review-item" data-priority={tagged.stars} key={tagged.item.en}><span className="review-stars">{starsText(tagged.stars)}</span><span className="review-item-body"><b className="review-term-en"><StudyText text={tagged.item.en}/></b><span className="review-answer"><StudyText text={tagged.item.zh}/></span></span></li>)}</ul>:<p className="muted">当前范围还没有名词英译汉。</p>}
        </section>
        <section id="review-defs" className="review-section">
          <h2>名词解释</h2>
          {shown(lists.definitions).length?<div className="review-list">{shown(lists.definitions).map(tagged=><Item stars={tagged.stars} key={tagged.item.term}><h3><StudyText text={tagged.item.term}/></h3><div className="review-answer"><p><StudyText text={tagged.item.definition}/></p>{!!tagged.item.points.length&&<p><b>关键词：</b>{tagged.item.points.join('、')}</p>}{!!tagged.item.function&&<p><b>功能 / 意义：</b><StudyText text={tagged.item.function}/></p>}</div></Item>)}</div>:<p className="muted">当前范围还没有名词解释。</p>}
        </section>
        <section id="review-mcq" className="review-section">
          <h2>选择题</h2>
          {shown(lists.mcq).length?<div className="review-list">{shown(lists.mcq).map((tagged,index)=><Item stars={tagged.stars} key={tagged.item.q}><h3>{index+1}. <StudyText text={tagged.item.q}/></h3><ol className="review-options">{tagged.item.options.map((option,optionIndex)=><li key={optionIndex} className={'review-option'+(optionIndex===tagged.item.answer?' correct':'')}><span className="review-option-letter">{String.fromCharCode(65+optionIndex)}</span><StudyText text={option}/></li>)}</ol><div className="review-answer">{!!tagged.item.explanation&&<p><b>解析：</b><StudyText text={tagged.item.explanation}/></p>}</div></Item>)}</div>:<p className="muted">当前范围还没有选择题。</p>}
        </section>
        <section id="review-fill" className="review-section">
          <h2>填空题</h2>
          {shown(lists.fill).length?<div className="review-list">{shown(lists.fill).map((tagged,index)=><Item stars={tagged.stars} key={tagged.item.q}><h3>{index+1}. <StudyText text={tagged.item.q}/></h3><div className="review-answer"><p><b>答案：</b>{tagged.item.answers.join('、')}</p>{!!tagged.item.explanation&&<p><b>解析：</b><StudyText text={tagged.item.explanation}/></p>}</div></Item>)}</div>:<p className="muted">当前范围还没有填空题。</p>}
        </section>
        <section id="review-judge" className="review-section">
          <h2>判断题</h2>
          {shown(lists.judge).length?<div className="review-list">{shown(lists.judge).map((tagged,index)=><Item stars={tagged.stars} key={tagged.item.q}><h3>{index+1}. <StudyText text={tagged.item.q}/></h3><div className="review-answer"><p><b>{tagged.item.answer?'正确':'错误'}</b>：<StudyText text={tagged.item.why}/></p></div></Item>)}</div>:<p className="muted">当前范围还没有判断题。</p>}
        </section>
        <section id="review-short" className="review-section">
          <h2>简答题</h2>
          {shown(lists.short).length?<div className="review-list">{shown(lists.short).map((tagged,index)=><Item stars={tagged.stars} key={tagged.item.q}><h3>{index+1}. <StudyText text={tagged.item.q}/></h3><div className="review-answer">{!!tagged.item.points.length&&<p><b>答题骨架：</b>{tagged.item.points.join('；')}</p>}<p><b>参考答案：</b><StudyText text={tagged.item.answer}/></p></div></Item>)}</div>:<p className="muted">当前范围还没有简答题。</p>}
        </section>
        {hasComparisons&&<section id="review-comparisons" className="review-section">
          <h2>易混对比表</h2>
          {shown(lists.comparisons).map(tagged=><div className="review-comparison" key={tagged.item.title} data-priority={tagged.stars}><h3>{tagged.item.title}<span className="review-stars">{starsText(tagged.stars)}</span></h3><StudyTable columns={tagged.item.columns} rows={tagged.item.rows}/></div>)}
        </section>}
        <section id="review-exam" className="review-section">
          <h2>考试型自测</h2>
          {visibleExams.length?visibleExams.map(group=><div className="review-exam-group" key={group.lesson.id}><h3>{group.lesson.title}</h3>{group.questions.map((question,index)=><article className="review-item review-exam-question" data-priority={3} key={question.question}><span className="review-stars">{starsText(3)}</span><div className="review-item-body"><details className="review-exam-fold" open={printing}><summary><span className="review-question">{index+1}. <StudyText text={question.question}/></span><span className="review-fold-hint">参考答案与得分点</span></summary><div className="review-answer">{!!question.answer&&<p><b>参考答案：</b><StudyText text={question.answer}/></p>}{!!question.points&&<p><b>得分点：</b><StudyText text={question.points}/></p>}</div></details></div></article>)}</div>):<p className="muted">当前范围还没有考试型自测。</p>}
        </section>
        <section id="review-cheat" className="review-section">
          <h2>考前 30 分钟</h2>
          {shown(lists.cheatSheet).length?<div className="review-table"><div className="review-table-wrap"><table className="study-note-table"><thead><tr><th>数字 / 单位 / 结论</th><th>内容</th><th>优先级</th></tr></thead><tbody>{shown(lists.cheatSheet).map(tagged=><tr key={tagged.item.label} data-priority={tagged.stars} className="review-item"><td><StudyText text={tagged.item.label}/></td><td><StudyText text={tagged.item.value}/></td><td><span className="review-stars">{starsText(tagged.stars)}</span></td></tr>)}</tbody></table></div></div>:<p className="muted">当前范围还没有速览条目。</p>}
        </section>
      </div>
    </div>
  </div>;
}
