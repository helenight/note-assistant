// Maintenance control for this owned private test run, never source decisions.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{chromium}=require('playwright');
const root=path.resolve(__dirname,'..'),run=JSON.parse(fs.readFileSync(path.join(root,'output/real-lesson-v0334/run-location.json'),'utf8'));
(async()=>{
 const port=fs.readFileSync(path.join(run.library,'DevToolsActivePort'),'utf8').split('\n')[0],browser=await chromium.connectOverCDP('http://127.0.0.1:'+port),page=browser.contexts()[0].pages()[0];
 const request=(method,params={})=>page.evaluate(p=>window.noteAssistant.request(p.method,p.params),{method,params});
 const mode=process.argv[2];
 if(mode==='pause-next'){
  const config=await page.evaluate(()=>window.noteAssistant.getSettings());await page.evaluate(v=>window.noteAssistant.saveSettings(v),{...config,automaticText:false});
  console.log('Queued work paused; current paid request continues normally.');
 }else if(mode==='close-idle'){
  const jobs=await request('cloud.list',{target:run.lessonId});assert(!jobs.some(j=>j.status==='running'),'A paid request is still active');
  await page.evaluate(()=>window.close());console.log('Closed only the idle private test app.');
 }else throw Error('Expected pause-next or close-idle');
 process.exit(0);
})().catch(e=>{console.error(e.message);process.exit(1);});
