// Local-only: create atomic recall items for every lesson with cards.
// No model call, no network request, no note rewrite.
const {_electron:electron}=require('playwright'),firstWindow=require('../tests/electron-window.cjs');
const path=require('node:path');const root=path.resolve(__dirname,'..');
const data=path.resolve(process.env.NOTE_ASSISTANT_DATA_DIR||require('node:path').join(process.env.APPDATA||process.env.USERPROFILE||'.','学习笔记助手','library'));
const env={...process.env,NOTE_ASSISTANT_TEST_MODE:'1',NOTE_ASSISTANT_DATA_DIR:data,NOTE_ASSISTANT_PAUSE_AUTOMATION:'1'};delete env.ELECTRON_RUN_AS_NODE;
(async()=>{let app;try{
 app=await electron.launch({args:[root],env,timeout:60000});const page=await firstWindow(app);page.setDefaultTimeout(30000);await page.getByRole('button',{name:'设置',exact:true}).waitFor();
 const request=(method,params={})=>page.evaluate(({method,params})=>window.noteAssistant.request(method,params),{method,params});
 const overview=await request('overview');const rows=[];
 for(const c of overview.courses)for(const l of c.lessons){
  const state=await request('pipeline.notes_state',{lessonId:l.id});if(!state)continue;
  const lesson=await request('lesson.get',{lessonId:l.id});if(!lesson.blocks.length)continue;
  const report=await request('atomic.generate',{lessonId:l.id});rows.push({course:c.name,lesson:l.title,lessonId:l.id,...report});
 }
 console.log(JSON.stringify(rows,null,2));
}catch(e){console.error(e);process.exitCode=1;}finally{if(app){await app.evaluate(({BrowserWindow,app})=>{for(const w of BrowserWindow.getAllWindows())w.destroy();app.quit();}).catch(()=>{});await app.close().catch(()=>{});}}})();
