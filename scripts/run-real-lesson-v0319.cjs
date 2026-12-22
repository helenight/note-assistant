// Paid verification explicitly requested by the user. Four original inputs,
// fresh private library, real packaged app; no confirmations or note edits.
const {_electron:electron}=require('playwright'),firstWindow=require('../tests/electron-window.cjs');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{execFileSync}=require('node:child_process'),{createHash}=require('node:crypto');
const root=path.resolve(__dirname,'..'),out=path.join(root,'.test-artifacts','real-lesson-v0319-'+Date.now()),library=path.join(out,'library');
const delivery=path.join(root,'output/real-lesson-v0319'),audit=path.join(root,'verification/real-lesson-v0319');
for(const dir of [out,library,delivery,audit])fs.mkdirSync(dir,{recursive:true});
const exe=path.join(root,'release/v0.3.19/win-unpacked/学习笔记助手.exe');process.env.NOTE_ASSISTANT_TEST_EXE=exe;
const env={...process.env,NOTE_ASSISTANT_TEST_MODE:'1',NOTE_ASSISTANT_DATA_DIR:library,NOTE_ASSISTANT_PAUSE_AUTOMATION:'1'};delete env.ELECTRON_RUN_AS_NODE;
let app,page,lessonId,courseId,audioJobId;const errors=[],retries=[],startedAt=new Date().toISOString();
const write=(name,data,dir=out)=>fs.writeFileSync(path.join(dir,name),JSON.stringify(data,null,2));
const request=(method,params={})=>page.evaluate(({method,params})=>window.noteAssistant.request(method,params),{method,params});
const hash=filename=>createHash('sha256').update(fs.readFileSync(filename)).digest('hex');
function credentials(){
 const original=path.join(process.env.APPDATA,'学习笔记助手/library');
 const config=JSON.parse(execFileSync(path.join(root,'.venv/Scripts/python.exe'),['-c','import sqlite3,json,sys;from pathlib import Path\np=Path(sys.argv[1]);db=sqlite3.connect(p.as_uri()+"?mode=ro&immutable=1",uri=True);r=db.execute("SELECT value FROM settings WHERE key=?",("provider_config",)).fetchone();v=json.loads(r[0]) if r else {};print(json.dumps({k:v[k] for k in ("providerName","workspaceId","textModel","notesModel","auditModel","visionModel","speechModel") if k in v}));db.close()',path.join(original,'courses.sqlite3')],{encoding:'utf8',cwd:root}));
 const wrapped=JSON.parse(fs.readFileSync(path.join(original,'Local State'),'utf8')).os_crypt?.encrypted_key;assert(wrapped);
 fs.writeFileSync(path.join(library,'Local State'),JSON.stringify({os_crypt:{encrypted_key:wrapped}}));fs.copyFileSync(path.join(original,'provider-key.enc'),path.join(library,'provider-key.enc'));
 // Encrypted files stay in this private test library; never exported or logged.
 return {...config,automaticText:true,automaticNotes:true,onlineVerification:false};
}
async function capture(filename){await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));await app.evaluate(async({BrowserWindow},filename)=>{const image=await BrowserWindow.getAllWindows()[0].webContents.capturePage();process.getBuiltinModule('fs').writeFileSync(filename,image.toPNG());},path.join(delivery,filename));}
async function jump(id){await app.evaluate(({app},id)=>app.emit('second-instance',{},['note-assistant://card/'+id]),id);await page.locator('#block-'+id+'.selected').waitFor();}
async function checkpoint(data,jobs){write('current-lesson.json',data);write('current-jobs.json',jobs);}
async function finish(data,jobs,manifest){
 assert.equal(jobs.find(j=>j.id===audioJobId)?.status,'completed');
 const note=jobs.find(j=>j.id===data.automaticNotes.job_id),internal=await request('cloud.internal',{id:note.id}),snapshot=JSON.parse(internal.snapshot);
 assert.equal(snapshot.notesPlan.workflow,'grounded_cards_v2');assert.equal(snapshot.recordingWitnesses.length,1);assert(snapshot.evidence.filter(e=>e.role==='lecture').every(e=>!e.text.includes('[待确认：AI 建议')));
 for(const dir of [out,delivery]){write('lesson.json',data,dir);write('notes-result.json',note.result,dir);write('audio-transcription.json',jobs.find(j=>j.id===audioJobId).result,dir);}
 write('generation-snapshot.json',snapshot,audit);
 const meta=jobs.map(j=>({id:j.id,action:j.action,status:j.status,model:j.model,cost:j.cost,reserved:j.reserved,usage:j.usage,error:j.error,adopted:j.adopted,progress:j.progress}));write('provider-jobs.json',meta,delivery);
 const html=await request('export.lesson',{lessonId,format:'html'});fs.writeFileSync(path.join(delivery,'跨膜运输·应用自动生成原稿.html'),html.content);
 for(const [format,extension]of[['markdown','md'],['docx','docx'],['pdf','pdf'],['freemind','mm']]){const filename=path.join(delivery,'跨膜运输·应用自动生成原稿.'+extension);await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},filename);await page.evaluate(p=>window.noteAssistant.exportFile(p.scope,p.id,p.format),{scope:format==='freemind'?'course':'lesson',id:format==='freemind'?courseId:lessonId,format});assert(fs.statSync(filename).size>100);}
 for(const i of [0,Math.floor(data.blocks.length/2),data.blocks.length-1]){await jump(data.blocks[i].id);await capture('应用卡片-'+String(i+1).padStart(2,'0')+'.png');}
 await page.getByRole('button',{name:'复习摘要',exact:true}).click();await page.getByRole('heading',{name:'复习摘要',exact:true}).waitFor();await page.locator('.note-page article.knowledge-block').first().waitFor();await capture('应用复习摘要.png');
 const report={version:'0.3.19',startedAt,completedAt:new Date().toISOString(),sourceFiles:4,cards:data.blocks.length,summary:note.result.summary.length,manualConfirmations:0,manualDraftAdoptions:0,manualNoteEdits:0,formalLibraryWritten:false,originalFilesUnchanged:manifest.every(f=>hash(f.path)===f.sha256),recordingWitnesses:snapshot.recordingWitnesses.length,recordingSegments:jobs.find(j=>j.id===audioJobId).result.segments.length,quality:note.result.quality,retries,errors,knownJobStandardPriceEstimate:jobs.reduce((sum,j)=>sum+(j.cost||0),0),unpricedJobs:meta.filter(j=>j.cost===null),providerInvoiceQueried:false,contentAcceptance:'awaiting-independent-review',encryptedCredentials:'Retained only in private local test library; not included in outputs'};
 write('generation-report.json',report,delivery);write('generation-report.json',report,audit);console.log('COMPLETED '+JSON.stringify({cards:report.cards,summary:report.summary,covered:report.quality.coverage,outputIncomplete:report.quality.outputIncomplete,delivery}));
}
(async()=>{try{
 const config=credentials();app=await electron.launch({executablePath:exe,args:[],env,timeout:60000});page=await firstWindow(app);page.setDefaultTimeout(30000);page.on('pageerror',e=>errors.push(e.message));await page.getByRole('button',{name:'设置',exact:true}).waitFor();
 await app.evaluate(({BrowserWindow})=>{const w=BrowserWindow.getAllWindows()[0];w.setSize(1720,1080);w.webContents.setBackgroundThrottling(false);w.show();w.focus();});
 await app.evaluate((_,filename)=>{const fs=process.getBuiltinModule('fs'),original=globalThis.fetch,events=[];globalThis.fetch=async(url,options={})=>{const u=new URL(url);if(!u.hostname.endsWith('aliyuncs.com'))throw Error('Unrelated network host');let model;try{model=JSON.parse(options.body).model;}catch{}const record={started:new Date().toISOString(),host:u.hostname,route:u.pathname,model,method:options.method||'GET'};events.push(record);fs.writeFileSync(filename,JSON.stringify(events,null,2));try{const r=await original(url,options);record.httpStatus=r.status;return r;}catch(error){record.error=error.cause?.code||error.name;throw error;}finally{record.headersAt=new Date().toISOString();fs.writeFileSync(filename,JSON.stringify(events,null,2));}};},path.join(out,'network.json'));
 assert.equal((await request('overview')).courses.length,0);const course=await request('course.create',{name:'细胞生物学 · 0.3.19原课复测'});courseId=course.id;const lesson=await request('lesson.create',{courseId,title:'物质的跨膜运输 · 自动复测',chapter:'第四章'});lessonId=lesson.id;await app.evaluate((_,id)=>{process.env.NOTE_ASSISTANT_ONLY_LESSON=id;},lessonId);await page.reload();await page.getByRole('button',{name:'设置',exact:true}).waitFor();await page.evaluate(config=>window.noteAssistant.saveSettings(config),config);
 const base=process.env.NOTE_ASSISTANT_TEST_FILES||require('node:path').join(process.env.USERPROFILE||'.','Desktop','笔记测试资料'),files=['教材.pdf','第四章PPT.pdf','生物膜转运蛋白相关教学内容_分享原文.docx','生物膜转运蛋白相关教学内容.m4a'].map(n=>path.join(base,n)),manifest=files.map(p=>({path:p,sha256:hash(p),bytes:fs.statSync(p).size}));write('source-manifest.json',manifest,audit);
 await app.evaluate(({dialog},filePaths)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths});},files);await page.getByRole('button',{name:'导入资料',exact:true}).first().click();
 let data;const importEnd=Date.now()+120000;do{data=await request('lesson.get',{lessonId});if(data.materials.length===4&&data.materials.find(m=>m.kind==='text')?.linkedAudioId&&data.materials.filter(m=>m.kind!=='audio').every(m=>m.pipeline))break;await new Promise(resolve=>setTimeout(resolve,300));}while(Date.now()<importEnd);assert.equal(data.materials.length,4);
 const lecture=data.materials.find(m=>m.kind==='text');assert(lecture.linkedAudioId);assert.equal(lecture.materialRole.role,'lecture');
 write('run-location.json',{out,delivery,library,lessonId,courseId},delivery);console.log('IMPORTED '+JSON.stringify({out,library,lessonId}));
 const audio=await page.evaluate(materialId=>window.noteAssistant.prepareCloud({action:'audio',materialId}),lecture.id);audioJobId=audio.id;await page.evaluate(id=>window.noteAssistant.startCloud(id),audioJobId);
 await app.evaluate(()=>{process.env.NOTE_ASSISTANT_PAUSE_AUTOMATION='0';});await page.evaluate(config=>window.noteAssistant.saveSettings(config),config);
 let previous='',lastSaved=0;const deadline=Date.now()+120*60*1000;
 while(Date.now()<deadline){
  data=await request('lesson.get',{lessonId});const jobs=await request('cloud.list',{target:lessonId}),running=jobs.filter(j=>j.status==='running');
  const status={at:new Date().toISOString(),materials:data.materials.filter(m=>m.kind!=='audio').map(m=>({name:m.name,state:m.pipeline?.state,needsVision:m.pdfInfo?.needsRecognition,error:m.pipeline?.error})),notes:data.automaticNotes?.state,stages:running.map(j=>({action:j.action,message:j.progress?.message,completed:j.progress?.completedBatches,total:j.progress?.totalBatches}))};
  const signature=JSON.stringify({...status,at:null});if(signature!==previous){write('status.json',status);console.log('STATUS '+JSON.stringify(status));previous=signature;}if(Date.now()-lastSaved>20000){await checkpoint(data,jobs);lastSaved=Date.now();}
  if(data.automaticNotes?.state==='ready'&&!running.length){await checkpoint(data,jobs);await finish(data,jobs,manifest);return;}
  if(!running.length){const broken=data.materials.find(m=>['failed','blocked','interrupted'].includes(m.pipeline?.state));if(broken){if(broken.kind==='pdf'&&/网络|中断/.test(broken.pipeline.error||'')&&retries.filter(r=>r.materialId===broken.id).length<3){retries.push({at:new Date().toISOString(),materialId:broken.id,previousJob:broken.pipeline.recognition_job,reason:broken.pipeline.error});write('infrastructure-retries.json',retries);await request('pipeline.retry',{lessonId,materialId:broken.id});continue;}throw Error(broken.pipeline.error||'Source processing failed');}if(['failed','blocked','interrupted'].includes(data.automaticNotes?.state))throw Error(data.automaticNotes.error||'Notes failed');}
  await new Promise(resolve=>setTimeout(resolve,2500));
 }
 throw Error('Verification window exceeded; receipts and source data retained');
 }catch(error){write('failure.json',{error:String(error).replace(/sk-[A-Za-z0-9_-]+/g,'<REDACTED>'),errors,retries});console.error(String(error).replace(/sk-[A-Za-z0-9_-]+/g,'<REDACTED>'));process.exitCode=1;
 }finally{if(app){await app.evaluate(({BrowserWindow,app})=>{process.env.NOTE_ASSISTANT_PAUSE_AUTOMATION='1';for(const w of BrowserWindow.getAllWindows())w.destroy();app.quit();}).catch(()=>{});await app.close().catch(()=>{});}console.log('PRIVATE_LIBRARY '+library);}
})();
