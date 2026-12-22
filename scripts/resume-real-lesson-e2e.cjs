// Continue the same original-file lesson after the verified PDF receipt fix.
const {_electron:electron}=require('playwright'),firstWindow=require('../tests/electron-window.cjs');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),delivery=path.join(root,'output/real-lesson-20261015'),location=JSON.parse(fs.readFileSync(path.join(delivery,'run-location.json'),'utf8'));
const {out,library,lessonId,courseId}=location,exe=path.join(root,'release/v0.3.18/win-unpacked/学习笔记助手.exe');process.env.NOTE_ASSISTANT_TEST_EXE=exe;
const env={...process.env,NOTE_ASSISTANT_TEST_MODE:'1',NOTE_ASSISTANT_DATA_DIR:library,NOTE_ASSISTANT_PAUSE_AUTOMATION:'1',NOTE_ASSISTANT_ONLY_LESSON:lessonId};delete env.ELECTRON_RUN_AS_NODE;
const credentials=['provider-key.enc','Local State'].map(name=>path.join(library,name));let app,page;const errors=[],retries=[];
const req=(method,params={})=>page.evaluate(({method,params})=>window.noteAssistant.request(method,params),{method,params});
const write=(name,data,dir=out)=>fs.writeFileSync(path.join(dir,name),JSON.stringify(data,null,2));
async function jump(id){await app.evaluate(({app},id)=>app.emit('second-instance',{},['note-assistant://card/'+id]),id);await page.locator('#block-'+id+'.selected').waitFor();}
async function snapshot(data,jobs){write('current-lesson.json',data);write('current-jobs.json',jobs);}
async function retry(material){retries.push({at:new Date().toISOString(),materialId:material.id,reason:material.pipeline.error,previousJob:material.pipeline.recognition_job});write('infrastructure-retries.json',retries);await req('pipeline.retry',{materialId:material.id,lessonId});}
(async()=>{try{
 const original=path.join(process.env.APPDATA,'学习笔记助手/library'),wrapped=JSON.parse(fs.readFileSync(path.join(original,'Local State'),'utf8')).os_crypt.encrypted_key;
 fs.writeFileSync(credentials[1],JSON.stringify({os_crypt:{encrypted_key:wrapped}}));fs.copyFileSync(path.join(original,'provider-key.enc'),credentials[0]);
 app=await electron.launch({executablePath:exe,args:[],env,timeout:60000});page=await firstWindow(app);page.setDefaultTimeout(45000);page.on('pageerror',e=>errors.push(e.message));await page.getByRole('button',{name:'设置',exact:true}).waitFor();await app.evaluate(({BrowserWindow})=>{const w=BrowserWindow.getAllWindows()[0];w.webContents.setBackgroundThrottling(false);w.setSize(1720,1080);w.show();w.focus();});
 await app.evaluate((_,filename)=>{const fs=process.getBuiltinModule('fs'),originalFetch=globalThis.fetch;globalThis.__realLessonRequests=JSON.parse(fs.readFileSync(filename,'utf8'));
  globalThis.fetch=async(url,options={})=>{const u=new URL(url);if(!u.hostname.endsWith('aliyuncs.com'))throw Error('Unrelated host');let model=null,page=null;try{if(typeof options.body==='string'){const body=JSON.parse(options.body);model=body.model;const c=body.messages?.[1]?.content;if(Array.isArray(c))page=c.find(c=>c.type==='text')?.text.match(/页码：([^\n]+)/)?.[1];}}catch{}
   const item={started:new Date().toISOString(),phase:'v0.3.18 continuation',host:u.hostname,route:u.pathname,method:options.method||'GET',model,page};globalThis.__realLessonRequests.push(item);fs.writeFileSync(filename,JSON.stringify(globalThis.__realLessonRequests,null,2));
   try{const r=await originalFetch(url,options);item.httpStatus=r.status;item.headersReceived=new Date().toISOString();fs.writeFileSync(filename,JSON.stringify(globalThis.__realLessonRequests,null,2));return r;}catch(error){item.networkError=error.name;item.cause=error.cause?.code;fs.writeFileSync(filename,JSON.stringify(globalThis.__realLessonRequests,null,2));throw error;}};
 },path.join(out,'network.json'));
 const config=await page.evaluate(()=>window.noteAssistant.getSettings());await page.evaluate(config=>window.noteAssistant.saveSettings(config),{...config,automaticText:true,automaticNotes:true,onlineVerification:false});
 let data=await req('lesson.get',{lessonId});assert.equal(data.materials.length,4);assert(data.materials.find(m=>m.name==='教材.pdf').pdfInfo.needsRecognition===0);
 const failed=data.materials.filter(m=>['failed','blocked','interrupted'].includes(m.pipeline?.state));for(const material of failed)await retry(material);
 await app.evaluate(()=>{process.env.NOTE_ASSISTANT_PAUSE_AUTOMATION='0';});await page.evaluate(config=>window.noteAssistant.saveSettings(config),{...config,automaticText:true,automaticNotes:true,onlineVerification:false});console.log('RESUMED '+JSON.stringify({out,library,lessonId,version:'0.3.18',retainedMaterials:data.materials.length,manualConfirmations:0}));
 let previous='',lastSave=0;const end=Date.now()+90*60*1000;
 while(Date.now()<end){
  data=await req('lesson.get',{lessonId});const jobs=await req('cloud.list',{target:lessonId}),running=jobs.filter(j=>j.status==='running');const status={at:new Date().toISOString(),materials:data.materials.filter(m=>m.kind!=='audio').map(m=>({name:m.name,state:m.pipeline?.state,error:m.pipeline?.error,needsVision:m.pdfInfo?.needsRecognition})),notes:data.automaticNotes?.state,stages:running.map(j=>({action:j.action,message:j.progress?.message,completed:j.progress?.completedBatches,total:j.progress?.totalBatches}))};
  const signature=JSON.stringify({...status,at:undefined});if(signature!==previous){write('status.json',status);console.log('STATUS '+JSON.stringify(status));previous=signature;}if(Date.now()-lastSave>20000){await snapshot(data,jobs);lastSave=Date.now();}
  if(!running.length){const broken=data.materials.find(m=>['failed','blocked','interrupted'].includes(m.pipeline?.state));if(broken){if(broken.kind==='pdf'&&/网络|中断/.test(broken.pipeline.error||'')&&retries.filter(r=>r.materialId===broken.id).length<3){await retry(broken);continue;}await snapshot(data,jobs);throw Error(broken.pipeline.error||'Source processing did not complete');}}
  if(data.automaticNotes?.state==='ready'&&!running.length){
   await snapshot(data,jobs);write('lesson.json',data);write('lesson.json',data,delivery);const note=jobs.find(j=>j.id===data.automaticNotes.job_id);write('notes-result.json',note.result);write('notes-result.json',note.result,delivery);
   const audio=jobs.find(j=>j.action==='audio'&&j.result);if(audio){write('audio-transcription.json',audio.result);write('audio-transcription.json',audio.result,delivery);}
   const meta=jobs.map(j=>({id:j.id,action:j.action,status:j.status,model:j.model,cost:j.cost,reserved:j.reserved,usage:j.usage,error:j.error,adopted:j.adopted,progress:j.progress}));write('provider-jobs.json',meta);write('provider-jobs.json',meta,delivery);
   const html=await req('export.lesson',{lessonId,format:'html'});fs.writeFileSync(path.join(delivery,'跨膜运输·应用自动生成原稿.html'),html.content);
   for(const [format,extension]of[['markdown','md'],['docx','docx'],['pdf','pdf'],['freemind','mm']]){const file=path.join(delivery,'跨膜运输·应用自动生成原稿.'+extension);await app.evaluate(({dialog},file)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:file});},file);await page.evaluate(p=>window.noteAssistant.exportFile(p.scope,p.id,p.format),{scope:format==='freemind'?'course':'lesson',id:format==='freemind'?courseId:lessonId,format});assert(fs.statSync(file).size>100);}
   await page.getByRole('button',{name:'详细笔记',exact:true}).click();for(const i of [0,Math.floor(data.blocks.length/2),data.blocks.length-1]){await jump(data.blocks[i].id);await page.screenshot({path:path.join(delivery,'应用卡片-'+String(i+1).padStart(2,'0')+'.png')});}
   await page.getByRole('button',{name:'复习摘要',exact:true}).click();await page.screenshot({path:path.join(delivery,'应用复习摘要.png')});await page.getByRole('button',{name:'课程导图',exact:true}).click();await page.locator('.react-flow__node').first().waitFor();await page.screenshot({path:path.join(delivery,'应用课程导图.png')});
   write('continuation-result.json',{completed:true,version:'0.3.18',cards:data.blocks.length,summary:note.result.summary.length,retries,errors,manualConfirmations:0,manualContentEdits:0});console.log('COMPLETED '+JSON.stringify({out,delivery,cards:data.blocks.length,summary:note.result.summary.length,retries:retries.length,unpricedJobs:jobs.filter(j=>j.cost===null).length}));return;
  }
  if(!running.length&&['failed','blocked','interrupted'].includes(data.automaticNotes?.state)){await snapshot(data,jobs);throw Error(data.automaticNotes.error||'Notes did not complete');}
  await new Promise(resolve=>setTimeout(resolve,2500));
 }
 throw Error('Continuation window exceeded; checkpoints retained');
}catch(error){write('continuation-failure.json',{error:String(error).replace(/sk-[A-Za-z0-9_-]+/g,'<REDACTED>'),errors,retries});if(page&&!page.isClosed())await page.screenshot({path:path.join(out,'continuation-failure.png')}).catch(()=>{});console.error(String(error).replace(/sk-[A-Za-z0-9_-]+/g,'<REDACTED>'));process.exitCode=1;
}finally{if(app){await app.evaluate(({BrowserWindow,app})=>{process.env.NOTE_ASSISTANT_PAUSE_AUTOMATION='1';for(const w of BrowserWindow.getAllWindows())w.destroy();app.quit();}).catch(()=>{});await app.close().catch(()=>{});}for(const file of credentials)if(fs.existsSync(file))fs.unlinkSync(file);console.log('ISOLATED_LIBRARY '+library);}})();
