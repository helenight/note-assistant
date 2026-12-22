// Paid, isolated verification of the four original user-provided lesson files.
// No source confirmations, adopted hand-written notes, or formal-library writes.
const {_electron:electron}=require('playwright'),firstWindow=require('../tests/electron-window.cjs');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),out=path.join(root,'.test-artifacts','real-lesson-'+Date.now()),library=path.join(out,'library');
const delivery=path.join(root,'output','real-lesson-20261015');fs.mkdirSync(out,{recursive:true});fs.mkdirSync(delivery,{recursive:true});
const exe=path.join(root,'release/v0.3.17/win-unpacked/学习笔记助手.exe');process.env.NOTE_ASSISTANT_TEST_EXE=exe;
const credentialFiles=['provider-key.enc','Local State'].map(name=>path.join(library,name));
const env={...process.env,NOTE_ASSISTANT_TEST_MODE:'1',NOTE_ASSISTANT_DATA_DIR:library,NOTE_ASSISTANT_PAUSE_AUTOMATION:'1'};delete env.ELECTRON_RUN_AS_NODE;
let app,page,lessonId,courseId,audioJobId,config;const errors=[];
const write=(name,data,dir=out)=>fs.writeFileSync(path.join(dir,name),JSON.stringify(data,null,2));
const req=(method,params={})=>page.evaluate(({method,params})=>window.noteAssistant.request(method,params),{method,params});
function credentials(){
 const original=path.join(process.env.APPDATA,'学习笔记助手/library');
 config=JSON.parse(execFileSync(path.join(root,'.venv/Scripts/python.exe'),['-c',
  'import sqlite3,json,sys;from pathlib import Path\np=Path(sys.argv[1]);db=sqlite3.connect(p.as_uri()+"?mode=ro&immutable=1",uri=True);r=db.execute("SELECT value FROM settings WHERE key=?",("provider_config",)).fetchone();v=json.loads(r[0]) if r else {};print(json.dumps({k:v[k] for k in ("providerName","workspaceId","textModel","notesModel","auditModel","visionModel","speechModel","onlineVerification") if k in v}));db.close()',path.join(original,'courses.sqlite3')],{encoding:'utf8',cwd:root}));
 const wrapped=JSON.parse(fs.readFileSync(path.join(original,'Local State'),'utf8')).os_crypt?.encrypted_key;assert(wrapped,'Missing Windows encryption context');
 fs.mkdirSync(library,{recursive:true});fs.writeFileSync(credentialFiles[1],JSON.stringify({os_crypt:{encrypted_key:wrapped}}));fs.copyFileSync(path.join(original,'provider-key.enc'),credentialFiles[0]);
}
async function network(){await app.evaluate((_,filename)=>{
 const fs=process.getBuiltinModule('fs'),fetchOriginal=globalThis.fetch;globalThis.__realLessonRequests=[];
 globalThis.fetch=async(url,options={})=>{
  const target=new URL(url);if(!target.hostname.endsWith('aliyuncs.com'))throw Error('Unrelated network host refused');
  let model=null;try{if(typeof options.body==='string')model=JSON.parse(options.body).model||null;}catch{}
  const record={started:new Date().toISOString(),host:target.hostname,route:target.pathname,method:options.method||'GET',model};globalThis.__realLessonRequests.push(record);fs.writeFileSync(filename,JSON.stringify(globalThis.__realLessonRequests,null,2));
  try{const response=await fetchOriginal(url,options);record.httpStatus=response.status;record.headersReceived=new Date().toISOString();fs.writeFileSync(filename,JSON.stringify(globalThis.__realLessonRequests,null,2));return response;}catch(error){record.networkError=String(error.name||'network error');fs.writeFileSync(filename,JSON.stringify(globalThis.__realLessonRequests,null,2));throw error;}
 };
},path.join(out,'network.json'));}
async function jump(id){await app.evaluate(({app},id)=>app.emit('second-instance',{},['note-assistant://card/'+id]),id);await page.locator('#block-'+id+'.selected').waitFor();}
async function exportResult(data,jobs){
 write('lesson.json',data);write('lesson.json',data,delivery);
 const note=jobs.find(j=>j.id===data.automaticNotes.job_id);write('notes-result.json',note.result);write('notes-result.json',note.result,delivery);
 const audio=jobs.find(j=>j.id===audioJobId);if(audio?.result){write('audio-transcription.json',audio.result);write('audio-transcription.json',audio.result,delivery);}
 const meta=jobs.map(j=>({id:j.id,action:j.action,status:j.status,model:j.model,cost:j.cost,reserved:j.reserved,usage:j.usage,error:j.error,adopted:j.adopted,progress:j.progress}));write('provider-jobs.json',meta);write('provider-jobs.json',meta,delivery);
 const html=await req('export.lesson',{lessonId,format:'html'});fs.writeFileSync(path.join(delivery,'跨膜运输·应用自动生成原稿.html'),html.content);
 for(const [format,extension]of[['markdown','md'],['docx','docx'],['pdf','pdf'],['freemind','mm']]){
  const file=path.join(delivery,'跨膜运输·应用自动生成原稿.'+extension);await app.evaluate(({dialog},file)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:file});},file);
  await page.evaluate(params=>window.noteAssistant.exportFile(params.scope,params.id,params.format),{scope:format==='freemind'?'course':'lesson',id:format==='freemind'?courseId:lessonId,format});assert(fs.statSync(file).size>100);
 }
 await page.getByRole('button',{name:'详细笔记',exact:true}).click();await jump(data.blocks[0].id);await page.screenshot({path:path.join(delivery,'01-应用实际知识卡片.png')});
 for(const index of [Math.floor(data.blocks.length/2),data.blocks.length-1]){await jump(data.blocks[index].id);await page.screenshot({path:path.join(delivery,'卡片-'+String(index+1).padStart(2,'0')+'.png')});}
 await page.getByRole('button',{name:'复习摘要',exact:true}).click();await page.screenshot({path:path.join(delivery,'02-应用复习摘要.png')});
 await page.getByRole('button',{name:'课程导图',exact:true}).click();await page.locator('.react-flow__node').first().waitFor();await page.screenshot({path:path.join(delivery,'03-应用课程导图.png')});
 const report={version:'0.3.17',packaged:true,sourceFiles:4,syntheticSources:false,startedAt:new Date(Number(out.split('-').at(-1))).toISOString(),completedAt:new Date().toISOString(),lessonId,courseId,cards:data.blocks.length,summaryCount:note.result?.summary?.length||0,manualSourceConfirmations:0,manualDraftAdoptions:0,manualContentEdits:0,materials:data.materials.map(m=>({id:m.id,name:m.name,role:m.materialRole?.role,kind:m.kind,pipeline:m.pipeline,pdfInfo:m.pdfInfo,linkedAudioId:m.linkedAudioId,segmentCount:m.segments?.length})),audioVerification:{jobId:audioJobId,status:audio?.status||'not started',error:audio?.error||null,segments:audio?.result?.segments?.length||0,adopted:!!audio?.adopted,method:'Separate full-recording ASR, kept as an audit witness; provided Word transcript defines the production notes scope'},localStandardPriceEstimate:jobs.reduce((sum,j)=>sum+(j.cost||0),0),unpricedJobs:jobs.filter(j=>j.cost===null).length,providerInvoiceQueried:false,actualNetworkCalls:await app.evaluate(()=>globalThis.__realLessonRequests.length),quality:note.result?.quality,formalLibraryWritten:false,formalCourseRecordsRead:false,formalSettingsReadOnly:true,errors,output:delivery,isolatedLibrary:library};
 write('generation-report.json',report);write('generation-report.json',report,delivery);console.log('COMPLETED '+JSON.stringify({out,delivery,cards:report.cards,localEstimate:report.localStandardPriceEstimate,audio:report.audioVerification.status,requests:report.actualNetworkCalls}));
}
(async()=>{try{
 credentials();app=await electron.launch({executablePath:exe,args:[],env,timeout:60000});page=await firstWindow(app);page.setDefaultTimeout(45000);page.on('pageerror',e=>errors.push(e.message));
 await page.getByRole('button',{name:'设置',exact:true}).waitFor();await app.evaluate(({BrowserWindow})=>{const w=BrowserWindow.getAllWindows()[0];w.webContents.setBackgroundThrottling(false);w.setSize(1720,1080);w.show();w.focus();});await network();
 const overview=await req('overview');assert.equal(overview.courses.length,0);
 const course=await req('course.create',{name:'细胞生物学 · 原课全流程验证'});courseId=course.id;const lesson=await req('lesson.create',{courseId,title:'物质的跨膜运输 · 四份原资料自动生成',chapter:'第四章'});lessonId=lesson.id;
 await app.evaluate((_,id)=>{process.env.NOTE_ASSISTANT_ONLY_LESSON=id;},lessonId);await page.reload();await page.getByRole('button',{name:'设置',exact:true}).waitFor();
 await page.evaluate(config=>window.noteAssistant.saveSettings(config),{...config,automaticText:true,automaticNotes:true});
 const base=process.env.NOTE_ASSISTANT_TEST_FILES||require('node:path').join(process.env.USERPROFILE||'.','Desktop','笔记测试资料'),files=['教材.pdf','第四章PPT.pdf','生物膜转运蛋白相关教学内容_分享原文.docx','生物膜转运蛋白相关教学内容.m4a'].map(name=>path.join(base,name));
 await app.evaluate(({dialog},filePaths)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths});},files);await page.getByRole('button',{name:'导入资料',exact:true}).first().click();
 let data;const importDeadline=Date.now()+120000;do{data=await req('lesson.get',{lessonId});if(data.materials.length===4&&data.materials.find(m=>m.kind==='text')?.linkedAudioId&&data.materials.filter(m=>m.kind!=='audio').every(m=>m.pipeline))break;await new Promise(resolve=>setTimeout(resolve,500));}while(Date.now()<importDeadline);
 assert.equal(data.materials.length,4);const lecture=data.materials.find(m=>m.kind==='text'),audio=data.materials.find(m=>m.kind==='audio');assert.equal(lecture.materialRole.role,'lecture');assert.equal(lecture.linkedAudioId,audio.id);assert(data.materials.filter(m=>m.kind==='pdf').every(m=>m.materialRole.role==='reference'));write('imported.json',data);write('run-location.json',{out,delivery,library,lessonId,courseId},delivery);console.log('IMPORTED '+JSON.stringify({out,materials:data.materials.map(m=>({name:m.name,segments:m.segments.length,vision:m.pdfInfo?.needsRecognition}))}));
 // No adoption into the Word transcript: this independently checks recording coverage.
 try{const quote=await page.evaluate(materialId=>window.noteAssistant.prepareCloud({action:'audio',materialId}),lecture.id);audioJobId=quote.id;await page.evaluate(id=>window.noteAssistant.startCloud(id),audioJobId);console.log('AUDIO_STARTED '+JSON.stringify({seconds:quote.seconds,model:quote.model}));}catch(error){write('audio-start-failure.json',{error:String(error)});console.log('AUDIO_UNAVAILABLE '+String(error));}
 await app.evaluate(()=>{process.env.NOTE_ASSISTANT_PAUSE_AUTOMATION='0';});await page.evaluate(config=>window.noteAssistant.saveSettings(config),{...config,automaticText:true,automaticNotes:true});console.log('STARTED '+JSON.stringify({out,lessonId,sourceFiles:4,manualConfirmations:0,onlineVerification:config.onlineVerification!==false}));
 let previous='',lastSave=0;const deadline=Date.now()+2*60*60*1000;
 while(Date.now()<deadline){
  data=await req('lesson.get',{lessonId});const jobs=await req('cloud.list',{target:lessonId}),running=jobs.filter(j=>j.status==='running');const status={at:new Date().toISOString(),materials:data.materials.filter(m=>m.kind!=='audio').map(m=>({name:m.name,state:m.pipeline?.state,error:m.pipeline?.error,needsVision:m.pdfInfo?.needsRecognition})),notes:data.automaticNotes?.state,stages:running.map(j=>({action:j.action,stage:j.progress?.message,completed:j.progress?.completedBatches,total:j.progress?.totalBatches})),finished:jobs.filter(j=>j.status==='completed').length};
  const signature=JSON.stringify({...status,at:undefined});if(signature!==previous){write('status.json',status);console.log('STATUS '+JSON.stringify(status));previous=signature;}if(Date.now()-lastSave>30000){write('current-lesson.json',data);write('current-jobs.json',jobs);lastSave=Date.now();}
  if(data.automaticNotes?.state==='ready'&&!running.length){await exportResult(data,jobs);return;}
  const failed=data.materials.find(m=>['failed','blocked','interrupted'].includes(m.pipeline?.state));if(!running.length&&(failed||['failed','blocked','interrupted'].includes(data.automaticNotes?.state))){write('current-lesson.json',data);write('current-jobs.json',jobs);throw Error('Automatic workflow stopped: '+(failed?.pipeline.error||data.automaticNotes.error));}
  await new Promise(resolve=>setTimeout(resolve,2500));
 }throw Error('Workflow exceeded verification window; checkpoints kept, requests not repeated');
}catch(error){write('failure.json',{error:String(error).replace(/sk-[A-Za-z0-9_-]+/g,'<REDACTED>'),lessonId,courseId,errors});if(page&&!page.isClosed())await page.screenshot({path:path.join(out,'failure.png')}).catch(()=>{});console.error(String(error).replace(/sk-[A-Za-z0-9_-]+/g,'<REDACTED>'));process.exitCode=1;
}finally{if(app){await app.evaluate(({BrowserWindow,app})=>{process.env.NOTE_ASSISTANT_PAUSE_AUTOMATION='1';for(const w of BrowserWindow.getAllWindows())w.destroy();app.quit();}).catch(()=>{});await app.close().catch(()=>{});}for(const file of credentialFiles)if(fs.existsSync(file))fs.unlinkSync(file);console.log('ISOLATED_LIBRARY '+library);}})();
