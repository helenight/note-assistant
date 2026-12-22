// Retire auto cards left over from an older pipeline after a full rerun.
// Cards are moved to the recycle bin (restorable) and a note snapshot is taken
// first. Cards with personal annotations, importance marks or notes are kept.
const {_electron:electron}=require('playwright'),firstWindow=require('../tests/electron-window.cjs');
const path=require('node:path');
const root=path.resolve(__dirname,'..');
const data=path.resolve(process.env.NOTE_ASSISTANT_DATA_DIR||require('node:path').join(process.env.APPDATA||process.env.USERPROFILE||'.','学习笔记助手','library'));
const title=process.argv[2],cutoff=process.argv[3]||'';
if(!title)throw Error('用法：node scripts/retire-stale-auto-cards.cjs "课次标题" 2026-10-25');
const env={...process.env,NOTE_ASSISTANT_TEST_MODE:'1',NOTE_ASSISTANT_DATA_DIR:data,NOTE_ASSISTANT_PAUSE_AUTOMATION:'1'};delete env.ELECTRON_RUN_AS_NODE;
(async()=>{let app;try{
 app=await electron.launch({args:[root],env,timeout:60000});const page=await firstWindow(app);page.setDefaultTimeout(30000);await page.getByRole('button',{name:'设置',exact:true}).waitFor();
 const request=(method,params={})=>page.evaluate(({method,params})=>window.noteAssistant.request(method,params),{method,params});
 const overview=await request('overview'),lesson=overview.courses.flatMap(c=>c.lessons).find(l=>l.title===title);
 if(!lesson)throw Error('找不到课次：'+title);
 const lessonData=await request('lesson.get',{lessonId:lesson.id});
 const stale=lessonData.blocks.filter(block=>cutoff?String(block.updated||'')<cutoff:String(block.updated||'').slice(0,10)!==new Date().toISOString().slice(0,10));
 const personal=block=>(block.annotations||[]).length>0||Number(block.important||0)!==0||String(block.importance_note||'').trim()!=='';
 const targets=stale.filter(block=>!personal(block)),kept=stale.filter(personal);
 const report={lesson:lesson.title,lessonId:lesson.id,cutoff,total:lessonData.blocks.length,stale:stale.length,retire:targets.map(b=>({id:b.id,title:b.title})),keptPersonal:kept.map(b=>({id:b.id,title:b.title}))};
 report.version=await request('versions.create',{lessonId:lesson.id,title:'重跑前遗留自动卡片快照'});
 report.deleted=[];
 for(const block of targets){
  const preview=await request('trash.preview',{kind:'block',blockId:block.id});
  const result=await request('trash.delete',{kind:'block',blockId:block.id,signature:preview.signature});
  report.deleted.push({id:block.id,title:block.title,batch:result.id});
 }
 const after=await request('lesson.get',{lessonId:lesson.id});
 report.remaining=after.blocks.length;
 console.log(JSON.stringify(report,null,2));
}catch(e){console.error(e);process.exitCode=1;}finally{if(app){await app.evaluate(({BrowserWindow,app})=>{for(const w of BrowserWindow.getAllWindows())w.destroy();app.quit();}).catch(()=>{});await app.close().catch(()=>{});}}})();
