const {_electron:electron}=require('playwright');
const firstWindow=require('../tests/electron-window.cjs');
const path=require('node:path');
const exe=path.join(process.env.LOCALAPPDATA,'Programs','course-note-assistant','学习笔记助手.exe');
const library=path.join(process.env.APPDATA,'学习笔记助手','library');
const env={...process.env,NOTE_ASSISTANT_TEST_MODE:'1',NOTE_ASSISTANT_DATA_DIR:library,NOTE_ASSISTANT_TEST_EXE:exe};
delete env.ELECTRON_RUN_AS_NODE;delete env.NOTE_ASSISTANT_PYTHON;
(async()=>{let app;try{
 app=await electron.launch({executablePath:exe,args:[],env,timeout:60000});const page=await firstWindow(app);page.setDefaultTimeout(0);
 await page.getByRole('button',{name:'设置',exact:true}).waitFor();
 const result=await page.evaluate(async id=>window.noteAssistant.previewPrep(id),'f176bf5e9c324edba79ad49ea5955dff');
 console.log(JSON.stringify(result,null,2));
}catch(e){console.error('FAILED',e.message);process.exitCode=1;}finally{if(app){await app.evaluate(({BrowserWindow,app})=>{for(const w of BrowserWindow.getAllWindows())w.destroy();app.quit();}).catch(()=>{});await app.close().catch(()=>{});}}})();
