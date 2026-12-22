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
 const read=await page.evaluate(()=>window.noteAssistant.billingRead());
 console.log('READ',JSON.stringify({hasKey:read.hasKey,config:read.config,snapshot:!!read.snapshot}));
 const result=await page.evaluate(()=>window.noteAssistant.billingSync({month:'2026-11'}));
 console.log('SYNC',JSON.stringify({month:result.month,currency:result.currency,total:result.totalAmount,groups:(result.byKey&&result.byKey.groups||[]).map(g=>({name:g.name,amount:g.amount})),canAllocate:result.canAllocate,lessons:(result.allocation||[]).map(x=>({title:x.title,estimate:x.estimate,actual:x.actual}))}));
}catch(e){console.error('FAILED',e.message);process.exitCode=1;}finally{if(app){await app.evaluate(({BrowserWindow,app})=>{for(const w of BrowserWindow.getAllWindows())w.destroy();app.quit();}).catch(()=>{});await app.close().catch(()=>{});}}})();
