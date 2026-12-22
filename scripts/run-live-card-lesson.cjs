// Real provider verification: use the existing encrypted key inside the app.
// Already recognized PDFs are reused; no hand-written reference notes are inputs.
const {_electron:electron}=require('playwright'),firstWindow=require('../tests/electron-window.cjs');
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'..'),out=path.join(root,'.test-artifacts','live-card-lesson-'+Date.now());fs.mkdirSync(out,{recursive:true});
const lessonId='faf275c102f54fad9fffdd035800b3af';
const env={...process.env,NOTE_ASSISTANT_TEST_MODE:'1',NOTE_ASSISTANT_DATA_DIR:path.join(process.env.APPDATA,'学习笔记助手','library'),NOTE_ASSISTANT_PAUSE_AUTOMATION:'1',NOTE_ASSISTANT_ONLY_LESSON:lessonId};delete env.ELECTRON_RUN_AS_NODE;
let app,page,original;
const selectedModel=process.argv.find(arg=>arg.startsWith('--model='))?.slice(8);
const request=(method,params={})=>page.evaluate(({method,params})=>window.noteAssistant.request(method,params),{method,params});
(async()=>{try{
 app=await electron.launch({args:[root],env,timeout:60000});page=await firstWindow(app);await page.getByRole('button',{name:'设置',exact:true}).waitFor();
 original=await page.evaluate(()=>window.noteAssistant.getSettings());const budget=await request('cloud.budget');
 if(!original.hasKey||budget.remaining<5)throw new Error('密钥或预算不允许开始真实验证');
 const before=await request('lesson.get',{lessonId});if(before.materials.length!==4)throw new Error('指定验证课的四份资料不完整');const oldNotesJob=before.automaticNotes?.job_id;
 await page.evaluate(config=>window.noteAssistant.saveSettings(config),{...original,textModel:selectedModel||original.textModel,monthlyBudget:Math.min(50,budget.used+25),automaticText:true,automaticNotes:true});
 for(const m of before.materials.filter(m=>m.kind!=='audio'&&m.pipeline?.state!=='ready'&&m.pipeline?.state!=='queued_organize'))await request('pipeline.retry',{materialId:m.id,lessonId});
 const latest=await request('lesson.get',{lessonId});if(latest.automaticNotes&&['failed','blocked','interrupted'].includes(latest.automaticNotes.state))await request('pipeline.notes_retry',{lessonId});
 if(process.argv.includes('--regenerate'))await request('pipeline.notes_regenerate',{lessonId});
 await app.evaluate(()=>{process.env.NOTE_ASSISTANT_PAUSE_AUTOMATION='0';});
 await page.evaluate(config=>window.noteAssistant.saveSettings(config),{...original,textModel:selectedModel||original.textModel,monthlyBudget:Math.min(50,budget.used+25),automaticText:true,automaticNotes:true});
 console.log('CARD_LIVE_STARTED '+JSON.stringify({out,lessonId,model:selectedModel||original.notesModel||original.textModel,initialUsed:budget.used,pdfRecognitionReused:true}));let previous='';
 for(;;){const data=await request('lesson.get',{lessonId}),jobs=(await request('cloud.list')).filter(j=>j.target===lessonId),running=jobs.find(j=>j.status==='running');const status={materials:data.materials.filter(m=>m.kind!=='audio').map(m=>({name:m.name,state:m.pipeline?.state,error:m.pipeline?.error||null})),notes:data.automaticNotes?.state,stage:running?.progress?.message||null,completed:running?.progress?.completedBatches,total:running?.progress?.totalBatches};const text=JSON.stringify(status);if(text!==previous){console.log('CARD_LIVE_STATUS '+text);fs.writeFileSync(path.join(out,'status.json'),JSON.stringify(status,null,2));previous=text;}
 if(data.automaticNotes?.state==='ready'&&!running&&(!process.argv.includes('--regenerate')||data.automaticNotes.job_id!==oldNotesJob)){
  const finalBudget=await request('cloud.budget'),job=jobs.find(j=>j.action==='notes'&&j.adopted);fs.writeFileSync(path.join(out,'lesson.json'),JSON.stringify(data,null,2));fs.writeFileSync(path.join(out,'notes.json'),JSON.stringify(job.result,null,2));fs.writeFileSync(path.join(out,'map.json'),JSON.stringify(await request('card.map',{courseId:data.lesson.course_id}),null,2));
  fs.writeFileSync(path.join(out,'report.json'),JSON.stringify({completed:true,manualConfirmations:0,lessonId,model:job.model,incrementalCost:finalBudget.used-budget.used,initialBudget:budget,finalBudget,blocks:data.blocks.length,jobs:jobs.map(j=>({id:j.id,action:j.action,status:j.status,cost:j.cost,error:j.error,usage:j.usage}))},null,2));console.log('CARD_LIVE_COMPLETED '+JSON.stringify({out,blocks:data.blocks.length,cost:finalBudget.used-budget.used}));break;
 }
 if(!running&&(data.automaticNotes&&['failed','blocked','interrupted'].includes(data.automaticNotes.state)||data.materials.some(m=>['failed','blocked','interrupted'].includes(m.pipeline?.state)))){fs.writeFileSync(path.join(out,'failure.json'),JSON.stringify({status,jobs:jobs.map(j=>({id:j.id,action:j.action,status:j.status,error:j.error,cost:j.cost}))},null,2));throw new Error('真实验证未完成，请检查保留的处理记录');}
 await new Promise(resolve=>setTimeout(resolve,5000));}
 }catch(e){console.error(e.message);process.exitCode=1;}
 finally{if(app){await app.evaluate(()=>{process.env.NOTE_ASSISTANT_PAUSE_AUTOMATION='1';}).catch(()=>{});if(original&&page&&!page.isClosed())await page.evaluate(config=>window.noteAssistant.saveSettings(config),{...original,monthlyBudget:50,automaticText:true,automaticNotes:true}).catch(()=>{});await app.evaluate(({BrowserWindow,app})=>{for(const w of BrowserWindow.getAllWindows())w.destroy();app.quit();}).catch(()=>{});await app.close().catch(()=>{});}}
})();
