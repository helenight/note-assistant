import {useEffect,useMemo,useState} from 'react';
import {ArrowRight,Brain,CheckCircle2,ExternalLink,RefreshCw,RotateCcw,Sparkles} from 'lucide-react';
import type {ReviewItem} from './types';
const api=window.noteAssistant;
const kindName:Record<string,string>={qa:'问答',cloze:'填空',order:'机制排序',compare:'辨析'};
const ratingName=[{value:1,label:'忘记了',tone:'again'},{value:2,label:'有点难',tone:'hard'},{value:3,label:'记得',tone:'good'},{value:4,label:'很熟',tone:'easy'}];

export function ReviewCards({lessonId,courseId,revision,onOpenCard,onError}:{lessonId:string;courseId:string;revision:number;onOpenCard:(id:string)=>Promise<void>;onError:(e:unknown)=>void}){
 const [items,setItems]=useState<ReviewItem[]>([]),[all,setAll]=useState<ReviewItem[]>([]),[index,setIndex]=useState(0),[revealed,setRevealed]=useState(false),[busy,setBusy]=useState(false),[mode,setMode]=useState<'due'|'all'>('due'),[stats,setStats]=useState({total:0,due:0,new:0}),[notice,setNotice]=useState('');
 const load=async()=>{const everything=await api.request<ReviewItem[]>('atomic.list',{lessonId});const now=Date.now();const due=everything.filter(item=>!item.due||new Date(item.due).getTime()<=now);setItems(due);setAll(everything);setStats({total:everything.length,due:due.length,new:everything.filter(item=>item.state==='new').length});setIndex(0);setRevealed(false);};
 useEffect(()=>{let active=true;void load().catch(onError);return()=>{active=false;};},[lessonId,revision]);
 async function regenerate(){setBusy(true);try{const report=await api.request<{active:number}>('atomic.generate',{lessonId});await load();setNotice(`已从当前知识卡生成 ${report.active} 条原子复习项。`);}catch(e){onError(e);}finally{setBusy(false);}}
 async function startFiveMinutes(){setBusy(true);try{const page=await api.request<{items:ReviewItem[]}>('atomic.page',{lessonId,limit:5});setItems(page.items);setMode('due');setIndex(0);setRevealed(false);setNotice('5 分钟复习：先主动回忆，再展开答案。');}catch(e){onError(e);}finally{setBusy(false);}}
 async function rate(rating:number){if(!active)return;setBusy(true);try{await api.request('atomic.grade',{id:active.id,rating});if(index+1<shown.length){setIndex(index+1);setRevealed(false);}else{await load();setNotice('本轮复习已完成。');}}catch(e){onError(e);}finally{setBusy(false);}}
 const shown=useMemo(()=>mode==='all'?all:items,[mode,all,items]);
 const active=shown[index]||null;
 if(!all.length)return <div className="page"><div className="review-empty"><Brain size={34}/><h1>还没有原子复习卡</h1><p>先生成详细笔记，再从每张核心卡拆出问答、填空、机制排序和辨析。这里不调用 AI，不会产生费用。</p><button className="primary" disabled={busy} onClick={()=>void regenerate()}><Sparkles size={15}/>从当前知识卡生成</button></div></div>;
 return <div className="page review-cards-page">
  <div className="review-hero">
   <div><span className="eyebrow">主动回忆 · FSRS 排期</span><h1>复习卡片</h1><p>每课从核心知识卡拆出 15–25 个原子项。先自己回答，再展开答案；忘记的卡 10 分钟后回到队列。</p></div>
   <div className="review-stats"><div><strong>{stats.due}</strong><span>今日到期</span></div><div><strong>{stats.total}</strong><span>本课原子卡</span></div><div><strong>{stats.new}</strong><span>新卡</span></div></div>
  </div>
  <div className="review-toolbar">
   <div className="review-tabs"><button className={mode==='due'?'active':''} onClick={()=>{setMode('due');setIndex(0);setRevealed(false);}}>到期复习 <small>{stats.due}</small></button><button className={mode==='all'?'active':''} onClick={()=>{setMode('all');setIndex(0);setRevealed(false);}}>全部原子卡 <small>{stats.total}</small></button></div>
   <div className="review-actions"><button className="small" disabled={busy} onClick={()=>void startFiveMinutes()}><Sparkles size={13}/>5 分钟复习</button><button className="small" disabled={busy} onClick={()=>void regenerate()}><RefreshCw size={13}/>从笔记重新生成</button></div>
  </div>
  {notice&&<p className="review-notice">{notice}</p>}
  {!shown.length?<div className="review-empty"><CheckCircle2 size={32}/><h2>今天没有到期卡</h2><p>可以切到“全部原子卡”自测，或等下一轮排期。</p></div>:active?<article className="review-card">
   <div className="review-card-top"><span className={`review-kind ${active.kind}`}>{kindName[active.kind]||active.kind}</span>{active.importance==='core'&&<span className="review-core" aria-label="核心重点">★★★</span>}<span className="muted">{active.blockTitle}</span><span className="review-count">{index+1} / {shown.length}</span></div>
   <h2 className="review-prompt">{active.prompt}</h2>
   {!revealed?<div className="review-reveal"><button className="primary" onClick={()=>setRevealed(true)}>显示答案</button><p className="muted">先在心里或纸上回答，再展开。</p></div>:<div className="review-answer"><div className="answer-label">参考答案</div><p className="preserve-text">{active.answer}</p>{active.explanation&&active.explanation!==active.answer&&<details><summary>为什么这样答</summary><p className="preserve-text">{active.explanation}</p></details>}{active.sourceQuote&&<blockquote>{active.sourceQuote}<small>{active.sourcePage}{active.sourceTime?` · ${active.sourceTime}`:''}</small></blockquote>}<div className="review-source-actions"><button className="quiet small" onClick={()=>void onOpenCard(active.blockId)}><ExternalLink size={13}/>回到原知识卡</button></div><div className="rating-row">{ratingName.map(r=><button key={r.value} className={`rating ${r.tone}`} disabled={busy} onClick={()=>void rate(r.value)}>{r.label}</button>)}</div></div>}
   <div className="review-progress"><span style={{width:`${shown.length?((index+1)/shown.length)*100:0}%`}}/></div>
  </article>:<div className="review-empty"><RotateCcw size={30}/><h2>本轮完成</h2><p>还有 {stats.due} 张到期卡，刷新后会继续出现。</p><button onClick={()=>void load()}>刷新队列 <ArrowRight size={14}/></button></div>}
 </div>;
}
