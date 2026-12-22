// Turn the spoken classroom transcripts of the real lessons into written
// Chinese, segment by segment. Every segment keeps its ID and timing, the
// import original stays in `original`, and a per-segment report records what
// changed. Runs in test mode only; it never touches notes or cards.
const {_electron:electron}=require('playwright'),firstWindow=require('../tests/electron-window.cjs');
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'..');
const real=path.resolve(process.env.NOTE_ASSISTANT_REAL_LIBRARY||require('node:path').join(process.env.APPDATA||process.env.USERPROFILE||'.','学习笔记助手','library'));
const stamp=new Date().toISOString().replace(/[:.]/g,'-');
const outFile=path.join(root,'verification','normalize-lessons-'+stamp+'.json');
const targetFile=path.join(root,'verification','atomic-lessons.json');
const argIds=process.argv.slice(2);
const targets=argIds.length?argIds:JSON.parse(fs.readFileSync(targetFile,'utf8')).map(row=>row.id);
const FILLER=/呃|这个这个|那个那个|嗯，|啊，|就是说|这个呢/g;
let app,page;
async function request(method,params={}){return page.evaluate(({method,params})=>window.noteAssistant.request(method,params),{method,params});}
async function close(){if(app){await app.evaluate(({BrowserWindow,app})=>{for(const w of BrowserWindow.getAllWindows())w.destroy();app.quit();}).catch(()=>{});await app.close().catch(()=>{});app=null;}}
const count=(text,pattern)=>((String(text).match(pattern)||[]).length);
(async()=>{try{
 const report={library:real,started:stamp,style:'normalize',lessons:[],totals:{cost:0,changed:0,kept:0,failed:0,batches:0}};
 fs.writeFileSync(outFile,JSON.stringify(report,null,1));
 const env={...process.env,NOTE_ASSISTANT_TEST_MODE:'1',NOTE_ASSISTANT_DATA_DIR:real,NOTE_ASSISTANT_PAUSE_AUTOMATION:'1'};delete env.ELECTRON_RUN_AS_NODE;
 app=await electron.launch({args:[root],env,timeout:60000});page=await firstWindow(app);page.setDefaultTimeout(1800000);await page.getByRole('button',{name:'设置',exact:true}).waitFor();
 for(const lessonId of targets){
  const before=await request('lesson.get',{lessonId});
  const materials=(before.materials||[]).filter(material=>material.materialRole?.role==='lecture'&&(material.segments||[]).some(span=>span.text&&span.text.trim()));
  const lesson={lesson:before.lesson.title,lessonId,materials:[],cost:0};
  report.lessons.push(lesson);
  for(const material of materials){
   const source=material.segments.filter(span=>span.text&&span.text.trim()).map(span=>({id:span.id,text:span.text,reviewed:span.reviewed}));
   const started=Date.now();
   let result;
   try{result=await request('pipeline.normalize_material',{materialId:material.id,lessonId,confirmClean:process.argv.includes('--confirm-clean')});}
   catch(error){
    lesson.materials.push({materialId:material.id,name:material.name,error:String(error.message||error).replace(/sk-[A-Za-z0-9_-]+/g,'<REDACTED>')});
    fs.writeFileSync(outFile,JSON.stringify(report,null,1));continue;
   }
   const afterMaterial=(result.data.materials||[]).find(item=>item.id===material.id);
   const after=new Map((afterMaterial?.segments||[]).map(span=>[span.id,span.text]));
   const beforeText=source.map(span=>span.text).join('\n');
   const afterText=source.map(span=>after.get(span.id)||span.text).join('\n');
   const samples=source.slice(0,3).map(span=>({before:span.text.slice(0,280),after:(after.get(span.id)||span.text).slice(0,280)}));
   const entry={materialId:material.id,name:material.name,segments:source.length,model:result.report.model,
    report:result.report,elapsedMs:Date.now()-started,
    chars:{before:beforeText.length,after:afterText.length},
    fillers:{before:count(beforeText,FILLER),after:count(afterText,FILLER)},
    uncertain:count(afterText,/〔\?〕/g),samples};
   lesson.materials.push(entry);lesson.cost+=result.report.cost||0;
   for(const key of ['changed','kept','failed','batches'])report.totals[key]+=result.report[key]||0;
   report.totals.cost+=result.report.cost||0;
   fs.writeFileSync(outFile,JSON.stringify(report,null,1));
   console.log('NORMALIZED '+before.lesson.title+' '+(result.report.changedSegments||0)+'/'+source.length+' ¥'+(result.report.cost||0).toFixed(3));
  }
 }
 report.finished=new Date().toISOString();fs.writeFileSync(outFile,JSON.stringify(report,null,1));
 console.log('DONE '+outFile+' ¥'+report.totals.cost.toFixed(3));
}catch(error){console.error('FAILED '+String(error&&error.message||error).replace(/sk-[A-Za-z0-9_-]+/g,'<REDACTED>'));process.exitCode=1;}
finally{await close();}})();
