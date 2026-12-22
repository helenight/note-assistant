// Regenerate the real lessons' notes with the default (shadow) workflow and
// wait for each edition to be adopted. Uses the app's own launch path, so the
// job, receipts, cost and version snapshot are exactly what a normal run makes.
const {_electron:electron}=require('playwright'),firstWindow=require('../tests/electron-window.cjs');
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'..');
const real=path.resolve(process.env.NOTE_ASSISTANT_REAL_LIBRARY||require('node:path').join(process.env.APPDATA||process.env.USERPROFILE||'.','学习笔记助手','library'));
const stamp=new Date().toISOString().replace(/[:.]/g,'-');
const outFile=path.join(root,'verification','rerun-shadow-'+stamp+'.json');
const targetFile=path.join(root,'verification','atomic-lessons.json');
const argIds=process.argv.slice(2);
const targets=argIds.length?argIds:JSON.parse(fs.readFileSync(targetFile,'utf8')).map(row=>row.id);
let app,page;
async function request(method,params={}){return page.evaluate(({method,params})=>window.noteAssistant.request(method,params),{method,params});}
async function close(){if(app){await app.evaluate(({BrowserWindow,app})=>{for(const w of BrowserWindow.getAllWindows())w.destroy();app.quit();}).catch(()=>{});await app.close().catch(()=>{});app=null;}}
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
(async()=>{try{
 const report={library:real,started:stamp,lessons:[]};
 fs.writeFileSync(outFile,JSON.stringify(report,null,1));
 const env={...process.env,NOTE_ASSISTANT_TEST_MODE:'1',NOTE_ASSISTANT_DATA_DIR:real,NOTE_ASSISTANT_PAUSE_AUTOMATION:'1'};delete env.ELECTRON_RUN_AS_NODE;
 app=await electron.launch({args:[root],env,timeout:60000});page=await firstWindow(app);page.setDefaultTimeout(1800000);await page.getByRole('button',{name:'设置',exact:true}).waitFor();
 const config=await request('settings.get',{key:'provider_config'}).catch(()=>null);
 report.settings={notesWorkflow:config?.notesWorkflow,notesModel:config?.notesModel};
 for(const lessonId of targets){
  const before=await request('lesson.get',{lessonId});
  const entry={lesson:before.lesson.title,lessonId,before:{cards:before.blocks.length,at:new Date().toISOString()},startedAt:Date.now()};
  report.lessons.push(entry);fs.writeFileSync(outFile,JSON.stringify(report,null,1));
  try{await request('pipeline.notes_generate',{lessonId});}
  catch(error){entry.error=String(error.message||error);fs.writeFileSync(outFile,JSON.stringify(report,null,1));continue;}
  let data=null,state='';
  for(let attempt=0;attempt<240;attempt++){
   await sleep(5000);
   const current=await request('lesson.get',{lessonId});
   state=current.automaticNotes?.state||'';
   if(['ready','failed','interrupted','blocked'].includes(state)){data=current;break;}
  }
  entry.state=state;entry.jobId=data?.automaticNotes?.job_id||null;
  entry.after={cards:data?data.blocks.length:null,summary:data?data.summary?.length:null};
  entry.elapsedMs=Date.now()-entry.startedAt;
  if(data){
   const job=entry.jobId?await request('cloud.job',{id:entry.jobId}).catch(()=>null):null;
   entry.cost=job?.cost??null;entry.usage=job?.usage??null;entry.error=job?.error??data.automaticNotes?.error??null;
   const result=typeof job?.result==='string'?JSON.parse(job.result):job?.result;
   entry.quality=result?.quality||null;
  }
  fs.writeFileSync(outFile,JSON.stringify(report,null,1));
  console.log('RERUN '+before.lesson.title+' '+state+' cards '+(entry.after.cards??'?')+' ¥'+(entry.cost??0));
 }
 report.finished=new Date().toISOString();fs.writeFileSync(outFile,JSON.stringify(report,null,1));
 console.log('DONE '+outFile);
}catch(error){console.error('FAILED '+String(error&&error.message||error).replace(/sk-[A-Za-z0-9_-]+/g,'<REDACTED>'));process.exitCode=1;}
finally{await close();}})();
