import {formatTime} from './TimeLabel';
import {useEffect,useRef,useState} from 'react';
import type {LessonData,Material,Segment} from './types';
const clock=(value:number)=>{const hours=Math.floor(value/3600),minutes=Math.floor(value/60)%60,seconds=(value%60).toFixed(3).replace(/\.?0+$/,'');return (hours?String(hours).padStart(2,'0')+':':'')+String(hours?minutes:Math.floor(value/60)).padStart(2,'0')+':'+seconds.padStart(2,'0');};
function parse(value:string){const fields=value.trim().replace(',','.').split(':').map(Number);if(!value.trim()||fields.length<2||fields.length>3||fields.some(x=>!Number.isFinite(x)||x<0)||fields.slice(1).some(x=>x>=60))throw new Error('请填写 分:秒 或 时:分:秒');return fields.reduce((s,n)=>s*60+n,0);}
export function useTranscriptAudio(material:Material|undefined,data:LessonData){
  const player=useRef<HTMLAudioElement|null>(null),stopAt=useRef<number|null>(null);
  // A unit is replayed as its remaining (not deleted) stretches, in order.
  const queue=useRef<{start:number;end:number}[]>([]);
  const [current,setCurrent]=useState(''),[playError,setPlayError]=useState('');
  const audio=data.materials.find(m=>m.id===material?.linkedAudioId&&m.kind==='audio');
  useEffect(()=>{stopAt.current=null;queue.current=[];setCurrent('');setPlayError('');},[audio?.id,material?.id]);
  async function playInterval(start:number,end:number|undefined,id=''){
    const element=player.current;if(!element)return;
    try{if(element.readyState<1)await new Promise<void>((resolve,reject)=>{const timer=setTimeout(()=>{cleanup();reject(new Error('录音尚未加载，请稍后重试'));},10000);const cleanup=()=>{clearTimeout(timer);element.removeEventListener('loadedmetadata',done);element.removeEventListener('error',fail);};const done=()=>{cleanup();resolve();};const fail=()=>{cleanup();reject(new Error('录音无法播放'));};element.addEventListener('loadedmetadata',done);element.addEventListener('error',fail);});
      if(!Number.isFinite(start)||start<0||Number.isFinite(element.duration)&&(start>=element.duration||end!==undefined&&end>element.duration+.1))throw new Error('标记或段落时间超出录音长度，请核对时间');
      setPlayError('');element.currentTime=start;stopAt.current=end??null;setCurrent(id);await element.play();
    }catch(e){setPlayError(e instanceof Error?e.message:'回听失败，请检查录音');}
  }
  async function play(span:Segment){if(span.start!==undefined&&span.end!==undefined)await playInterval(span.start,span.end,span.id);}
  // Deleted lines leave gaps in the unit: play the remaining stretches one
  // after another instead of reading straight through them.
  async function playSequence(ranges:{start:number;end:number}[]){
    if(!ranges.length){setPlayError('这一段没有可回听的内容');return;}
    queue.current=ranges.slice(1);
    await playInterval(ranges[0].start,ranges[0].end);
  }
  const controls=audio?<div className="transcript-player"><strong title={audio.name+' · 导入于 '+formatTime(audio.created)}>回听：{audio.name}</strong><audio ref={player} controls preload="metadata" aria-label="录音回听播放器" src={'study-asset://material/'+audio.id} onSeeking={()=>{if(stopAt.current!==null&&player.current&&current){const span=material?.segments.find(s=>s.id===current);if(span?.start!==undefined&&span.end!==undefined&&(player.current.currentTime<span.start-.1||player.current.currentTime>span.end+.1))stopAt.current=null;}}} onTimeUpdate={()=>{const element=player.current;if(!element)return;if(stopAt.current!==null&&element.currentTime>=stopAt.current){const next=queue.current.shift();if(next){element.currentTime=next.start;stopAt.current=next.end;void element.play();return;}element.pause();stopAt.current=null;}const span=material?.segments.find(s=>s.start!==undefined&&s.end!==undefined&&element.currentTime>=s.start&&element.currentTime<s.end);setCurrent(span?.id||'');}}/>{playError&&<p role="alert" className="warning">{playError}</p>}<details className="audio-help"><summary>回听提示</summary><span>点击“回听本段”从起点播放，到段末暂停，播放中的段落会标出。录音导入于 {formatTime(audio.created)}。</span></details></div>:null;
  return {audio,play,current,controls,playInterval,playSequence,getPlayhead:()=>player.current&&player.current.readyState>=1?player.current.currentTime:null};
}
export function AudioLink({material,data,disabled,onSaved,onError,onDelete}:{material:Material;data:LessonData;disabled:boolean;onSaved:(data:LessonData)=>void;onError:(e:unknown)=>void;onDelete:(params:Record<string,unknown>)=>Promise<void>}){
  if(material.kind!=='text'||material.sourceKind==='audio')return null;
  const audios=data.materials.filter(m=>m.kind==='audio');
  return <div className="audio-link"><label>对应录音<select aria-label="绑定本课录音" disabled={disabled} value={material.linkedAudioId||''} onChange={e=>void window.noteAssistant.request<LessonData>('review.audio_link',{materialId:material.id,audioId:e.target.value||null}).then(onSaved).catch(onError)}><option value="">未绑定录音</option>{audios.map(a=><option key={a.id} value={a.id}>{a.name}</option>)}</select></label>{material.linkedAudioId&&<button className="small danger-text" onClick={()=>void onDelete({kind:'material',materialId:material.linkedAudioId})}>删除对应录音</button>}<small>{audios.length?'SRT/VTT 保留时间戳；普通文字可在每段下方填写起止时间。':'先通过“导入资料”添加本课录音，再绑定。'}</small></div>;
}
export function SegmentTiming({span,enabled,disabled,playDisabled,onPlay,onSaved,onError,lessonId}:{span:Segment;enabled:boolean;disabled:boolean;playDisabled?:boolean;onPlay:(span:Segment)=>Promise<void>;onSaved:(data:LessonData)=>void;onError:(e:unknown)=>void;lessonId:string}){
  const [start,setStart]=useState(''),[end,setEnd]=useState(''),[busy,setBusy]=useState(false);
  useEffect(()=>{setStart(span.start===undefined?'':clock(span.start));setEnd(span.end===undefined?'':clock(span.end));},[span.id,span.start,span.end]);
  async function save(){setBusy(true);try{await window.noteAssistant.request('review.timing',{segmentId:span.id,expectedVersion:span.version,start:parse(start),end:parse(end)});onSaved(await window.noteAssistant.request<LessonData>('lesson.get',{lessonId}));}catch(e){onError(e);}finally{setBusy(false);}}
  return <div className="segment-timing"><button className="small" disabled={!enabled||span.start===undefined||(playDisabled??disabled)||busy} onClick={()=>void onPlay(span)}>回听本段</button><span>{span.start===undefined?'尚未对齐':`${clock(span.start)} – ${clock(span.end!)} · ${span.timingSource}`}</span><details><summary>设置起止时间</summary><div><label>开始<input aria-label={span.page+' 开始时间'} value={start} placeholder="00:00" disabled={disabled||busy} onChange={e=>setStart(e.target.value)}/></label><label>结束<input aria-label={span.page+' 结束时间'} value={end} placeholder="01:00" disabled={disabled||busy} onChange={e=>setEnd(e.target.value)}/></label><button className="small" disabled={disabled||busy} onClick={()=>void save()}>保存时间</button></div></details></div>;
}
