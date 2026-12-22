import {useEffect,useMemo,useRef,useState} from 'react';
import {Sparkles} from 'lucide-react';
import {SourceNames} from './CloudUI';
import {StudyPack} from './StudyPack';
import {ReviewPackPage} from './ReviewPack';
import type {CloudJob,Course,Lesson} from './types';

const api=window.noteAssistant;

export function Summary({lesson,courseName,revision,onLaunch,onError}:{lesson:Lesson;courseName:string;revision:number;onLaunch:(p:Record<string,unknown>)=>Promise<void>;onError:(value:unknown)=>void}){
  const [jobs,setJobs]=useState<CloudJob[]>([]);
  useEffect(()=>{let active=true;void api.request<CloudJob[]>('cloud.list',{target:lesson.id}).then(items=>{if(active)setJobs(items);}).catch(onError);return()=>{active=false;};},[lesson.id,revision]);
  const job=useMemo(()=>jobs.find(item=>item.adopted&&item.action==='notes'&&item.result?.blocks?.length)||jobs.find(item=>item.adopted&&item.result?.summary)||null,[jobs]);
  const summaryJob=useMemo(()=>jobs.find(item=>item.adopted&&item.result?.summary)||null,[jobs]);
  return <div className="note-page"><StudyPack lesson={lesson} courseName={courseName} job={job} summaryJob={summaryJob} onLaunch={onLaunch}/></div>;
}

function QuizGenerator({course,lessonId,revision,onLaunch,onError,registerFlush}:{course:Course;lessonId:string;revision:number;onLaunch:(p:Record<string,unknown>)=>Promise<void>;onError:(value:unknown)=>void;registerFlush:(fn:()=>Promise<boolean>)=>void}){
  const [scope,setScope]=useState<string[]>([lessonId]),[types,setTypes]=useState(['单选','判断','名词解释','简答','机制说明']);
  const [count,setCount]=useState(5),[difficulty,setDifficulty]=useState('理解'),[jobs,setJobs]=useState<CloudJob[]>([]),[selected,setSelected]=useState('');
  const [answers,setAnswers]=useState<Record<string,string>>({}),[scores,setScores]=useState<Record<string,string>>({}),[busy,setBusy]=useState(false);
  const quiz=jobs.find(item=>item.id===selected)||jobs[0];
  async function load(){const next=(await api.request<CloudJob[]>('cloud.list',{target:course.id})).filter(x=>x.action==='quiz'&&x.adopted);setJobs(next);return next;}
  useEffect(()=>{void load().catch(onError);},[course.id,revision]);
  useEffect(()=>{setAnswers(Object.fromEntries(Object.entries(quiz?.responses||{}).map(([key,v])=>[key,v.answer])));setScores({});},[quiz?.id,revision]);
  const draftRef=useRef({answers,quiz});draftRef.current={answers,quiz};
  async function saveAll():Promise<boolean>{
    const current=draftRef.current;if(!current.quiz)return true;
    try{for(const [index,answer] of Object.entries(current.answers))if(answer!==current.quiz.responses[index]?.answer)await api.request('cloud.answer',{id:current.quiz.id,index:Number(index),answer});await load();return true;}catch(value){onError(value);return false;}
  }
  useEffect(()=>{registerFlush(saveAll);return()=>registerFlush(async()=>true);},[course.id]);
  async function save(index:number,manual=false){if(!quiz)return;setBusy(true);try{await api.request('cloud.answer',{id:quiz.id,index,answer:answers[index]||'',...(manual?{manualScore:Number(scores[index])}:{})});await load();}catch(value){onError(value);}finally{setBusy(false);}}
  async function grade(index:number){if(!quiz)return;if(!await saveAll())return;await onLaunch({action:'grade',quizId:quiz.id,questionIndex:index});}
  return <div className="quiz-generator"><h1>AI 试卷生成</h1><section className="quiz-setup"><div className="field-row"><label>题目数量<input type="number" min="1" max="20" value={count} onChange={e=>setCount(Number(e.target.value))}/></label><label>难度<select value={difficulty} onChange={e=>setDifficulty(e.target.value)}>{['基础','理解','综合'].map(x=><option key={x}>{x}</option>)}</select></label><label>按章节选范围<select defaultValue="" onChange={e=>setScope(course.lessons.filter(l=>e.target.value==='all'||l.chapter===e.target.value).map(l=>l.id))}><option value="" disabled>选择章节</option><option value="all">整门课程</option>{[...new Set(course.lessons.map(l=>l.chapter))].map(chapter=><option key={chapter} value={chapter}>{chapter}</option>)}</select></label></div><div className="checkbox-row">{course.lessons.map(l=><label key={l.id}><input type="checkbox" checked={scope.includes(l.id)} onChange={e=>setScope(e.target.checked?[...scope,l.id]:scope.filter(x=>x!==l.id))}/>{l.title}</label>)}</div><div className="checkbox-row">{['单选','判断','名词解释','简答','机制说明'].map(type=><label key={type}><input type="checkbox" checked={types.includes(type)} onChange={e=>setTypes(e.target.checked?[...types,type]:types.filter(x=>x!==type))}/>{type}</label>)}</div><button className="primary" disabled={!scope.length||!types.length} onClick={()=>void onLaunch({action:'quiz',courseId:course.id,lessonIds:scope,types,count,difficulty})}><Sparkles size={15}/>生成试卷</button></section>{quiz&&<><label>历史试卷<select value={quiz.id} onChange={e=>{void saveAll().then(saved=>{if(saved)setSelected(e.target.value);});}}>{jobs.map(item=><option key={item.id} value={item.id}>{new Date(item.created).toLocaleString('zh-CN')} · {item.result?.questions?.length}题</option>)}</select></label>{quiz.stale&&<div className="warning">引用资料或笔记已经修改，此试卷保留供查看；请重新出题后作答。</div>}{quiz.result?.questions?.map((q,index)=>{const record=quiz.responses[index];return <article className="knowledge-block quiz-question" key={quiz.id+index}><h2>{index+1}. {q.type}</h2><p className="preserve-text">{q.prompt}</p>{q.type==='单选'||q.type==='判断'?<div className="quiz-options">{(q.type==='判断'?['正确','错误']:['A','B','C','D']).map((option,i)=><label key={option}><input type="radio" name={quiz.id+':'+index} disabled={quiz.stale} checked={answers[index]===option} onChange={()=>setAnswers({...answers,[index]:option})}/>{q.type==='单选'?option+'. '+q.options?.[i]:option}</label>)}</div>:<textarea aria-label={'第'+(index+1)+'题作答'} disabled={quiz.stale} value={answers[index]||''} onChange={e=>setAnswers({...answers,[index]:e.target.value})} placeholder="写下你的理解与机制要点"/>}<div className="review-buttons"><button disabled={busy||quiz.stale||!answers[index]?.trim()} onClick={()=>void save(index)}>保存作答{q.type==='单选'||q.type==='判断'?'并批改':''}</button>{q.type!=='单选'&&q.type!=='判断'&&<button disabled={busy||quiz.stale||!answers[index]?.trim()} onClick={()=>void grade(index)}>AI 按要点批改</button>}</div>{record?.answer&&<details className="quiz-answer"><summary>查看参考答案、解析和得分点</summary><p className="preserve-text">{q.answer}</p><p>{q.explanation}</p><ol>{q.points.map((point,i)=><li key={i}>{point}</li>)}</ol><SourceNames ids={q.sourceIds} job={quiz}/></details>}{record?.score!==undefined&&<div className="grade-result"><strong>{record.manual?'人工评分':'得分'}：{record.score} / {record.maximum}</strong>{record.grade?.points.map((point,i)=><p key={i}>{q.points[i]}：{point.earned} 分<br/>{point.reason}</p>)}{record.grade&&<p>{record.grade.feedback}</p>}<div className="reconcile"><label>调整评分<input type="number" min="0" max={record.maximum} step="0.5" value={scores[index]??record.score} onChange={e=>setScores({...scores,[index]:e.target.value})}/></label><button disabled={busy||quiz.stale||scores[index]===undefined||scores[index]===''} className="small" onClick={()=>void save(index,true)}>保存人工评分</button></div></div>}</article>;})}</>}{!quiz&&<p className="muted">生成后先采用试卷，再开始作答。题目只依据已确认资料，待确认内容不出题。</p>}</div>;
}

export function ReviewPage({course,lessonId,revision,onLaunch,onError,registerFlush}:{course:Course;lessonId:string;revision:number;onLaunch:(p:Record<string,unknown>)=>Promise<void>;onError:(value:unknown)=>void;registerFlush:(fn:()=>Promise<boolean>)=>void}){
  return <div className="note-page review-page">
    <ReviewPackPage course={course} lessonId={lessonId} revision={revision} onLaunch={onLaunch} onError={onError}/>
    <div className="review-quiz-section"><QuizGenerator course={course} lessonId={lessonId} revision={revision} onLaunch={onLaunch} onError={onError} registerFlush={registerFlush}/></div>
  </div>;
}
