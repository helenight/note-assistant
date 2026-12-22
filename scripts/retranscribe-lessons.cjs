// Re-transcribe each lesson's classroom recording with the hotword-capable ASR
// model and adopt the result, so the transcript carries real timestamps and can
// be proofread against the audio. The uploaded transcript is archived, not lost.
const {_electron:electron}=require('playwright'),firstWindow=require('../tests/electron-window.cjs');
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'..');
const real=path.resolve(process.env.NOTE_ASSISTANT_REAL_LIBRARY||require('node:path').join(process.env.APPDATA||process.env.USERPROFILE||'.','学习笔记助手','library'));
const stamp=new Date().toISOString().replace(/[:.]/g,'-');
const outFile=path.join(root,'verification','retranscribe-'+stamp+'.json');
const targetFile=path.join(root,'verification','atomic-lessons.json');
const pendingFile=path.join(root,'verification','pending-audio-jobs.json');
const pendingJobs=(()=>{try{return JSON.parse(fs.readFileSync(pendingFile,'utf8'));}catch{return {};}})();
const argIds=process.argv.slice(2).filter(value=>!value.startsWith('--'));
const targets=argIds.length?argIds:JSON.parse(fs.readFileSync(targetFile,'utf8')).map(row=>row.id);
let app,page;
async function request(method,params={}){return page.evaluate(({method,params})=>window.noteAssistant.request(method,params),{method,params});}
async function call(name,params){return page.evaluate(({name,params})=>window.noteAssistant[name](params),{name,params});}
async function resumeCloud(id){return page.evaluate(id=>window.noteAssistant.resumeCloud(id),id);}
async function close(){if(app){await app.evaluate(({BrowserWindow,app})=>{for(const w of BrowserWindow.getAllWindows())w.destroy();app.quit();}).catch(()=>{});await app.close().catch(()=>{});app=null;}}
(async()=>{try{
 const report={library:real,started:stamp,lessons:[]};
 fs.writeFileSync(outFile,JSON.stringify(report,null,1));
 const env={...process.env,NOTE_ASSISTANT_TEST_MODE:'1',NOTE_ASSISTANT_DATA_DIR:real,NOTE_ASSISTANT_PAUSE_AUTOMATION:'1'};delete env.ELECTRON_RUN_AS_NODE;
 app=await electron.launch({args:[root],env,timeout:60000});page=await firstWindow(app);page.setDefaultTimeout(3600000);await page.getByRole('button',{name:'设置',exact:true}).waitFor();
 for(const lessonId of targets){
  const lesson=await request('lesson.get',{lessonId});
  const materials=(lesson.materials||[]).filter(material=>material.kind==='text'&&material.linkedAudioId&&(material.segments||[]).length);
  const entry={lesson:lesson.lesson.title,lessonId,materials:[]};
  report.lessons.push(entry);fs.writeFileSync(outFile,JSON.stringify(report,null,1));
  for(const material of materials){
   const started=Date.now();
   const record={materialId:material.id,name:material.name,beforeSegments:material.segments.length,audioId:material.linkedAudioId};
   try{
    // An earlier run may have submitted but stopped polling; continue that job
    // instead of paying for a second transcription. Pending jobs are collected
    // worker-side because cloud.list carries full results and is too heavy to
    // pull through the renderer.
    const pending=pendingJobs[material.id];
    let quote;
    if(pending){quote={id:pending.jobId};await resumeCloud(pending.jobId);}
    else{quote=await call('prepareCloud',{action:'audio',materialId:material.id});await call('startCloud',quote.id);}
    record.quote={id:quote?.id,resumed:!!pending};
    let job=await request('cloud.job',{id:quote.id});
    for(let poll=0;poll<240&&['running','paused'].includes(job.status);poll++){
     await new Promise(resolve=>setTimeout(resolve,5000));
     if(job.status==='paused')await resumeCloud(quote.id);
     job=await request('cloud.job',{id:quote.id});
    }
    record.job={status:job.status,error:job.error,cost:job.cost,usage:job.usage};
    if(job.status==='completed')await request('cloud.adopt',{id:quote.id});
    const fresh=await request('lesson.get',{lessonId});
    const updated=(fresh.materials||[]).find(item=>item.id===material.id);
    record.afterSegments=updated?.segments?.length||0;
    record.reviewed=updated?.segments?.filter(span=>span.reviewed).length||0;
    record.firstTimings=(updated?.segments||[]).slice(0,3).map(span=>({page:span.page,start:span.start,end:span.end,chars:(span.text||'').length}));
    record.status=updated?.status;
    // The fresh transcript is spoken language; turn it into written Chinese and
    // confirm only the lines the cleanup read without doubt. Anything marked
    // 〔?〕 stays for a person to proofread against the recording.
    if(record.status&&process.argv.includes('--normalize')){
     const normalized=await request('pipeline.normalize_material',{materialId:material.id,lessonId,confirmClean:true});
     record.normalize={report:normalized.report,batches:normalized.report?.batches};
     const after=await request('lesson.get',{lessonId});
     const item=(after.materials||[]).find(entry=>entry.id===material.id);
     record.afterNormalize={segments:item?.segments?.length||0,reviewed:item?.segments?.filter(span=>span.reviewed).length||0,status:item?.status};
    }
   }catch(error){
    record.error=String(error&&error.message||error).replace(/sk-[A-Za-z0-9_-]+/g,'<REDACTED>');
   }
   record.elapsedMs=Date.now()-started;
   entry.materials.push(record);
   fs.writeFileSync(outFile,JSON.stringify(report,null,1));
   console.log('ASR '+lesson.lesson.title+' '+record.status+' segs '+(record.afterSegments||record.error||'?')+' ¥'+(record.job?.cost||0).toFixed?.(3));
  }
 }
 report.finished=new Date().toISOString();fs.writeFileSync(outFile,JSON.stringify(report,null,1));
 console.log('DONE '+outFile);
}catch(error){console.error('FAILED '+String(error&&error.message||error).replace(/sk-[A-Za-z0-9_-]+/g,'<REDACTED>'));process.exitCode=1;}
finally{await close();}})();
