// Paid QA uses the app's existing encrypted key and budget ledger. The key never
// leaves the application or appears in this script, logs or output artifacts.
const {_electron:electron}=require('playwright'),firstWindow=require('../tests/electron-window.cjs');
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'..'),out=path.join(root,'.test-artifacts','live-lesson');fs.mkdirSync(out,{recursive:true});
const env={...process.env,NOTE_ASSISTANT_TEST_MODE:'1',NOTE_ASSISTANT_DATA_DIR:path.join(process.env.APPDATA,'学习笔记助手','library'),NOTE_ASSISTANT_PAUSE_AUTOMATION:'1'};delete env.ELECTRON_RUN_AS_NODE;
let app,page,original,lessonId,changed=false;
const request=(method,params={})=>page.evaluate(({method,params})=>window.noteAssistant.request(method,params),{method,params});
(async()=>{try{
 app=await electron.launch({args:[root],env,timeout:60000});page=await firstWindow(app);await page.getByRole('button',{name:'设置',exact:true}).waitFor();
 original=await page.evaluate(()=>window.noteAssistant.getSettings());const budget=await request('cloud.budget'),jobs=await request('cloud.list');
 if(!original.hasKey||budget.uncertain||budget.remaining<15||jobs.some(j=>j.status==='running')){fs.writeFileSync(path.join(out,'preflight.json'),JSON.stringify({hasKey:original.hasKey,budget,running:jobs.filter(j=>j.status==='running').length,started:false},null,2));console.log('PREFLIGHT_BLOCKED '+JSON.stringify({hasKey:original.hasKey,remaining:budget.remaining,uncertain:budget.uncertain}));return;}
 const overview=await request('overview');let course=overview.courses.find(c=>c.name==='细胞生物学');if(!course)course=await request('course.create',{name:'细胞生物学'});
 const lesson=await request('lesson.create',{courseId:course.id,title:'物质的跨膜运输 自动整理验证',chapter:'第四章'});lessonId=lesson.id;
 await app.evaluate(({BrowserWindow},id)=>{process.env.NOTE_ASSISTANT_ONLY_LESSON=id;const w=BrowserWindow.getAllWindows()[0];w.webContents.setBackgroundThrottling(false);},lessonId);
 await page.evaluate(config=>window.noteAssistant.saveSettings(config),{...original,monthlyBudget:Math.min(original.monthlyBudget,budget.used+15),automaticText:true,automaticNotes:true});changed=true;
 const dir=process.env.NOTE_ASSISTANT_TEST_FILES||require('node:path').join(process.env.USERPROFILE||'.','Desktop','笔记测试资料'),files=['教材.pdf','第四章PPT.pdf','生物膜转运蛋白相关教学内容_分享原文.docx','生物膜转运蛋白相关教学内容.m4a'].map(f=>path.join(dir,f));
 await app.evaluate(({dialog},filePaths)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths});},files);
 await page.evaluate(id=>window.noteAssistant.importFiles(id),lessonId);
 await app.evaluate(()=>{process.env.NOTE_ASSISTANT_PAUSE_AUTOMATION='0';});
 await page.evaluate(config=>window.noteAssistant.saveSettings(config),{...original,monthlyBudget:Math.min(original.monthlyBudget,budget.used+15),automaticText:true,automaticNotes:true});
 console.log('LIVE_STARTED '+JSON.stringify({lessonId,initialUsed:budget.used,spendingCap:15,sourceFiles:4}));let previous='';
 for(;;){
   const current=await request('lesson.get',{lessonId}),all=(await request('cloud.list')).filter(j=>j.target===lessonId),running=all.find(j=>j.status==='running');
   const status={materials:current.materials.filter(m=>m.kind!=='audio').map(m=>({name:m.name,state:m.pipeline?.state,error:m.pipeline?.error||null})),notes:current.automaticNotes?.state||null,stage:running?.progress?.message||null,completed:running?.progress?.completedBatches,total:running?.progress?.totalBatches,cost:all.reduce((sum,j)=>sum+(j.cost||0),0)};
   const signature=JSON.stringify(status);if(signature!==previous){console.log('LIVE_STATUS '+signature);previous=signature;fs.writeFileSync(path.join(out,'status.json'),JSON.stringify({lessonId,...status},null,2));}
   if(current.automaticNotes?.state==='ready'){
     const notes=all.find(j=>j.action==='notes'&&j.adopted);fs.writeFileSync(path.join(out,'notes.json'),JSON.stringify(notes.result,null,2));fs.writeFileSync(path.join(out,'lesson.json'),JSON.stringify(current,null,2));
     const finalBudget=await request('cloud.budget');fs.writeFileSync(path.join(out,'report.json'),JSON.stringify({lessonId,completed:true,sourceFiles:4,manualConfirmations:0,cost:status.cost,initialBudget:budget,finalBudget,jobs:all.map(j=>({id:j.id,action:j.action,status:j.status,cost:j.cost,usage:j.usage,adopted:j.adopted,quality:j.result?.quality})),blocks:current.blocks.length},null,2));console.log('LIVE_COMPLETED '+JSON.stringify({lessonId,cost:status.cost,blocks:current.blocks.length}));break;
   }
   if(!running&&(current.automaticNotes&&['failed','blocked','interrupted'].includes(current.automaticNotes.state)||current.materials.some(m=>['failed','blocked','interrupted'].includes(m.pipeline?.state)))){
     fs.writeFileSync(path.join(out,'report.json'),JSON.stringify({lessonId,completed:false,sourceFiles:4,manualConfirmations:0,status,jobs:all.map(j=>({id:j.id,action:j.action,status:j.status,error:j.error,cost:j.cost,usage:j.usage}))},null,2));console.log('LIVE_PAUSED '+signature);break;
   }
   await new Promise(resolve=>setTimeout(resolve,5000));
 }
 }catch(e){console.error(e.message);process.exitCode=1;}
 finally{
   if(app){await app.evaluate(()=>{process.env.NOTE_ASSISTANT_PAUSE_AUTOMATION='1';}).catch(()=>{});if(changed&&original&&page&&!page.isClosed())await page.evaluate(config=>window.noteAssistant.saveSettings(config),{...original,automaticText:true,automaticNotes:true}).catch(()=>{});await app.evaluate(({BrowserWindow,app})=>{for(const w of BrowserWindow.getAllWindows())w.destroy();app.quit();}).catch(()=>{});await app.close().catch(()=>{});}
 }
})();
