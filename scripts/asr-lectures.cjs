// Transcribe lesson recordings with the current speech model for re-scoring.
// Shadow only: nothing is written to the library and no transcript is adopted.
const {_electron:electron}=require('playwright'),firstWindow=require('../tests/electron-window.cjs');
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'..');
const real=path.resolve(process.env.NOTE_ASSISTANT_REAL_LIBRARY||require('node:path').join(process.env.APPDATA||process.env.USERPROFILE||'.','学习笔记助手','library'));
const args=process.argv.slice(2);
function option(name,fallback){const index=args.indexOf(name);return index>=0?args[index+1]:fallback;}
const out=option('--out',null);
const titles=args.filter((value,index)=>!value.startsWith('--')&&!String(args[index-1]||'').startsWith('--'));
let app,page;
async function request(method,params={}){return page.evaluate(({method,params})=>window.noteAssistant.request(method,params),{method,params});}
async function close(){if(app){await app.evaluate(({BrowserWindow,app})=>{for(const w of BrowserWindow.getAllWindows())w.destroy();app.quit();}).catch(()=>{});await app.close().catch(()=>{});app=null;}}
(async()=>{try{
 if(!out)throw Error('缺少 --out');
 if(!titles.length)throw Error('缺少课次标题');
 const env={...process.env,NOTE_ASSISTANT_TEST_MODE:'1',NOTE_ASSISTANT_DATA_DIR:real,NOTE_ASSISTANT_PAUSE_AUTOMATION:'1'};delete env.ELECTRON_RUN_AS_NODE;
 app=await electron.launch({args:[root],env,timeout:60000});page=await firstWindow(app);page.setDefaultTimeout(60000);await page.getByRole('button',{name:'设置',exact:true}).waitFor();
 const overview=await request('overview'),byTitle=new Map();
 for(const c of overview.courses)for(const l of c.lessons)byTitle.set(l.title,l);
 const lectures={},log=[];
 for(const title of titles){
  const lesson=byTitle.get(title);
  if(!lesson)throw Error('找不到课次：'+title);
  const data=await request('lesson.get',{lessonId:lesson.id});
  const audio=(data.materials||[]).find(material=>material.kind==='audio');
  if(!audio)throw Error('本课没有录音：'+title);
  const started=Date.now();
  const result=await request('pipeline.asr_shadow',{materialId:audio.id});
  const text=String(result.text||'');
  lectures[title]={name:audio.name,text};
  fs.writeFileSync(out.replace(/\.json$/,'')+'-'+title+'.txt',text);
  log.push({title,seconds:result.seconds,sentences:(result.sentences||[]).length,chars:Array.from(text).length,cost:result.cost,estimatedCost:result.estimatedCost,vocabulary:result.vocabularyCount,elapsedMs:Date.now()-started});
  fs.writeFileSync(out,JSON.stringify(lectures,null,1));
  console.log('DONE '+title+' '+(Date.now()-started)+'ms');
 }
 fs.writeFileSync(out.replace(/\.json$/,'')+'-log.json',JSON.stringify({titles,log},null,2));
 console.log('LECTURES '+out);
}catch(error){console.error('FAILED '+error.message);process.exitCode=1;}
finally{await close();}})();
