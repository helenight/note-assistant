// Recognize the scanned pages of one material (vision), then adopt the text.
const {_electron:electron}=require('playwright'),firstWindow=require('../tests/electron-window.cjs');
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'..');
const real=path.resolve(process.env.NOTE_ASSISTANT_REAL_LIBRARY||require('node:path').join(process.env.APPDATA||process.env.USERPROFILE||'.','学习笔记助手','library'));
const materialId=process.argv[2];
const stamp=new Date().toISOString().replace(/[:.]/g,'-');
const outFile=path.join(root,'verification','recognize-'+stamp+'.json');
let app,page;
async function request(method,params={}){return page.evaluate(({method,params})=>window.noteAssistant.request(method,params),{method,params});}
async function call(name,params){return page.evaluate(({name,params})=>window.noteAssistant[name](params),{name,params});}
async function resumeCloud(id){return page.evaluate(id=>window.noteAssistant.resumeCloud(id),id);}
(async()=>{try{
 const report={materialId,started:stamp};
 fs.writeFileSync(outFile,JSON.stringify(report,null,1));
 const env={...process.env,NOTE_ASSISTANT_TEST_MODE:'1',NOTE_ASSISTANT_DATA_DIR:real,NOTE_ASSISTANT_PAUSE_AUTOMATION:'1'};delete env.ELECTRON_RUN_AS_NODE;
 app=await electron.launch({args:[root],env,timeout:60000});page=await firstWindow(app);page.setDefaultTimeout(3600000);
 await page.getByRole('button',{name:'设置',exact:true}).waitFor();
 const lessonId=process.argv[3]||'a0ccee89c2e646afa60ae672f1643d60';
 const quote=await call('prepareCloud',{action:'image',materialId,lessonId});
 report.quote={id:quote?.id};
 await call('startCloud',quote.id);
 let job=await request('cloud.job',{id:quote.id});
 for(let poll=0;poll<240&&['running','paused'].includes(job.status);poll++){
  await new Promise(resolve=>setTimeout(resolve,5000));
  if(job.status==='paused')await resumeCloud(quote.id);
  job=await request('cloud.job',{id:quote.id});
 }
 report.job={status:job.status,error:job.error,cost:job.cost,usage:job.usage};
 if(job.status==='completed')await request('cloud.adopt',{id:quote.id});
 report.pages=((job.result&&job.result.segments)||[]).map(span=>({page:span.page,chars:(span.text||'').length,text:(span.text||'').slice(0,160)}));
 fs.writeFileSync(outFile,JSON.stringify(report,null,1));
 console.log('DONE',JSON.stringify({status:report.job.status,cost:report.job.cost,pages:report.pages.length,chars:report.pages.reduce((n,p)=>n+p.chars,0)}));
}catch(error){console.error('FAILED '+String(error&&error.message||error).replace(/sk-[A-Za-z0-9_-]+/g,'<REDACTED>'));process.exitCode=1;}
finally{if(app){await app.evaluate(({BrowserWindow,app})=>{for(const w of BrowserWindow.getAllWindows())w.destroy();app.quit();}).catch(()=>{});await app.close().catch(()=>{});}}})();
