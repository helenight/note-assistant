// Run the real automatic note pipeline for named lessons in the user's library.
// This is intentionally explicit: no preview, no manual adoption, no source edits.
const {_electron:electron}=require('playwright'),firstWindow=require('../tests/electron-window.cjs');
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'..');
const data=path.resolve(process.env.NOTE_ASSISTANT_DATA_DIR||require('node:path').join(process.env.APPDATA||process.env.USERPROFILE||'.','学习笔记助手','library'));
const env={...process.env,NOTE_ASSISTANT_TEST_MODE:'1',NOTE_ASSISTANT_DATA_DIR:data,NOTE_ASSISTANT_PAUSE_AUTOMATION:'1'};delete env.ELECTRON_RUN_AS_NODE;
const stamp=new Date().toISOString().replace(/[:.]/g,'-');
const reportPath=path.join(root,'verification','fallback-rerun-'+stamp+'.json');
const targets=(process.argv.slice(2).length?process.argv.slice(2):['细胞内部结构']);
let app,page;const log=[];
function write(){fs.writeFileSync(reportPath,JSON.stringify({data,started:stamp,targets,log},null,2));}
function text(node){if(!node)return '';if(node.type==='noteDetails')return '';if(node.type==='text')return node.text||'';return (node.content||[]).map(text).join(node.type==='doc'?'\n':'');}
function fallback(block){return /^本单元整理未完整返回|^本单元自动写作未完成/.test(text(block.content).trim());}
async function request(method,params={}){return page.evaluate(({method,params})=>window.noteAssistant.request(method,params),{method,params});}
async function close(){if(app){await app.evaluate(({BrowserWindow,app})=>{for(const w of BrowserWindow.getAllWindows())w.destroy();app.quit();}).catch(()=>{});await app.close().catch(()=>{});app=null;}}
(async()=>{try{
 app=await electron.launch({args:[root],env,timeout:60000});page=await firstWindow(app);page.setDefaultTimeout(30000);await page.getByRole('button',{name:'设置',exact:true}).waitFor();
 const settings=await page.evaluate(()=>window.noteAssistant.getSettings());
 if(!settings.hasKey)throw Error('本机没有保存 API 密钥');
 log.push({at:new Date().toISOString(),event:'settings',models:{notes:settings.notesModel,audit:settings.auditModel,vision:settings.visionModel},library:data});
 await app.evaluate(()=>{process.env.NOTE_ASSISTANT_PAUSE_AUTOMATION='0';});
 const overview=await request('overview');
 const byTitle=new Map();for(const c of overview.courses)for(const l of c.lessons)byTitle.set(l.title,l);
 for(const target of targets){
  const lesson=byTitle.get(target)||(await request('overview')).courses.flatMap(c=>c.lessons).find(l=>l.id===target);
  if(!lesson)throw Error('找不到课次：'+target);
  const lessonId=lesson.id;
  log.push({at:new Date().toISOString(),event:'start',lesson:lesson.title,lessonId});
  await request('pipeline.notes_generate',{lessonId});
  let previous='',deadline=Date.now()+45*60*1000,done=null;
  while(Date.now()<deadline){
   const lessonData=await request('lesson.get',{lessonId}),jobs=await request('cloud.list',{target:lessonId});
   const running=jobs.filter(j=>j.status==='running');
   const lastNote=jobs.find(j=>j.action==='notes');
   const fallbackCount=lessonData.blocks.filter(fallback).length;
   const state={at:new Date().toISOString(),lesson:lesson.title,notes:lessonData.automaticNotes?.state||null,cards:lessonData.blocks.length,fallback:fallbackCount,running:running.map(j=>({action:j.action,message:j.progress?.message,completed:j.progress?.completedBatches,total:j.progress?.totalBatches})),lastNote:lastNote?{status:lastNote.status,cost:lastNote.cost,adopted:lastNote.adopted,error:lastNote.error}:null};
   const signature=JSON.stringify({...state,at:null});if(signature!==previous){log.push({at:state.at,event:'status',...state});write();console.log('STATUS '+JSON.stringify({lesson:lesson.title,notes:state.notes,cards:state.cards,fallback:state.fallback,running:state.running,lastNote:state.lastNote}));previous=signature;}
   if(lessonData.automaticNotes?.state==='ready'&&!running.length){done={lessonData,jobs};break;}
   if(!running.length&&['failed','blocked','interrupted'].includes(lessonData.automaticNotes?.state))throw Error('本课生成失败：'+(lessonData.automaticNotes.error||'unknown'));
   await new Promise(r=>setTimeout(r,4000));
  }
  if(!done)throw Error('等待超时（45 分钟）：'+lesson.title);
  const {lessonData,jobs}=done;const fallbackCount=lessonData.blocks.filter(fallback).length;
  let atomic=null;try{atomic=await request('atomic.generate',{lessonId});}catch(e){atomic={error:e.message};}
  const note=jobs.find(j=>j.action==='notes');
  log.push({at:new Date().toISOString(),event:'finished',lesson:lesson.title,lessonId,cards:lessonData.blocks.length,fallback:fallbackCount,atomic,lastNote:note?{status:note.status,cost:note.cost,usage:note.usage,error:note.error}:null});
  write();console.log('FINISHED '+JSON.stringify({lesson:lesson.title,cards:lessonData.blocks.length,fallback:fallbackCount,atomic,lastNote:log.at(-1).lastNote}));
 }
}catch(error){log.push({at:new Date().toISOString(),event:'fatal',error:String(error).replace(/sk-[A-Za-z0-9_-]+/g,'<REDACTED>')});write();console.error(String(error).replace(/sk-[A-Za-z0-9_-]+/g,'<REDACTED>'));process.exitCode=1;
}finally{write();await close();console.log('REPORT '+reportPath);}})();
