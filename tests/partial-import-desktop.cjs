const {_electron:electron}=require('playwright'),firstWindow=require('./electron-window.cjs');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),output=path.join(root,'.test-artifacts','partial-import-'+Date.now());fs.mkdirSync(output,{recursive:true});
const first=path.join(output,'课堂转写.txt'),broken=path.join(output,'损坏课件.pdf'),last=path.join(output,'补充资料.txt');
fs.writeFileSync(first,'老师讲了膜转运机制。');fs.writeFileSync(broken,'not a pdf');fs.writeFileSync(last,'本课比较运输方向和能量来源。');
const brokenTranscript=path.join(output,'课堂转写.docx'),audio=path.join(output,'课堂.mp3');fs.writeFileSync(brokenTranscript,'not a docx');fs.writeFileSync(audio,require('./audio-fixture.cjs')({vbr:true}));
const seed=JSON.parse(execFileSync(path.join(root,'.venv/Scripts/python.exe'),['-c',[
 'import json,sys','from pathlib import Path','from PIL import Image','from worker.main import Store',
 'root=Path(sys.argv[1]);s=Store(root/"library");s.setting("provider_config",{"automaticText":False,"automaticNotes":True,"onlineVerification":False})',
 'c=s.create_course("旧版导入中断");l=s.create_lesson(c["id"],"已保存未处理的资料")',
 'good=s.import_material(l["id"],root/"课堂转写.txt")["importedIds"][0];s.import_material(l["id"],root/"损坏课件.pdf");audio=s.import_material(l["id"],root/"课堂.mp3")["importedIds"][0]',
 'scan=root/"扫描课件.pdf";Image.new("RGB",(400,600),"#e0e4ed").save(scan,format="PDF")',
 'vl=s.create_lesson(c["id"],"旧扫描资料未入队");visual=s.import_material(vl["id"],scan)["importedIds"][0];attempted=s.import_material(vl["id"],scan)["importedIds"][0]',
 'snap=s.dispatch("cloud.snapshot",{"action":"image","materialId":attempted});q=s.dispatch("cloud.quote",{"snapshot":snap,"reserved":.1,"model":"fixture"})',
 'print(json.dumps(dict(courseId=c["id"],lessonId=l["id"],materialId=good,audioId=audio,visualLessonId=vl["id"],visualId=visual,attemptedVisualId=attempted,attemptedJobId=q["id"])));s.db.close()',
].join('\n'),output],{cwd:root,encoding:'utf8'}));
const env={...process.env,NOTE_ASSISTANT_TEST_MODE:'1',NOTE_ASSISTANT_DATA_DIR:path.join(output,'library')};delete env.ELECTRON_RUN_AS_NODE;
let app,page;const checks=[],errors=[],check=name=>{checks.push(name);console.log('PASS',name);};
const req=(method,params={})=>page.evaluate(({method,params})=>window.noteAssistant.request(method,params),{method,params});
async function wait(fn){const began=Date.now();while(Date.now()-began<45000){if(await fn())return;await new Promise(r=>setTimeout(r,100));}throw Error('Timed out');}
(async()=>{try{
 app=await electron.launch(process.env.NOTE_ASSISTANT_TEST_EXE?{executablePath:process.env.NOTE_ASSISTANT_TEST_EXE,args:[],env,timeout:60000}:{args:[root],env,timeout:60000});page=await firstWindow(app);page.setDefaultTimeout(20000);page.on('pageerror',e=>errors.push(e.message));await app.evaluate(({BrowserWindow})=>{const w=BrowserWindow.getAllWindows()[0];w.webContents.setBackgroundThrottling(false);w.show();w.focus();w.webContents.focus();});await page.getByRole('button',{name:'设置',exact:true}).waitFor();
 await app.evaluate(()=>{globalThis.__partialCalls=0;globalThis.fetch=async(url,options)=>{
  if(!url.endsWith('/chat/completions'))throw Error('Unexpected endpoint');globalThis.__partialCalls++;const content=JSON.parse(options.body).messages[1].content;let result;
  if(content.includes('\n待校对片段：\n')||content.includes('\n待整理片段：\n')){const proof=content.includes('\n待校对片段：\n'),parts=JSON.parse(content.split(proof?'\n待校对片段：\n':'\n待整理片段：\n')[1]);result={parts:parts.map(p=>({partId:p.partId,...(proof?{edits:[]}:{text:p.text})}))};}
  else if(content.includes('\n完整课堂转写：\n')){globalThis.__partialLecture=JSON.parse(content.split('\n完整课堂转写：\n')[1]);result={topics:[{key:'topic-01',title:'膜转运机制',section:'课堂知识',lectureSourceIds:globalThis.__partialLecture.map(s=>s.id),allowedDetails:['老师讲授膜转运机制。'],unclearDetails:[]}]};}
  else if(content.includes('严格按课堂提纲生成完整知识卡片')){const s=globalThis.__partialLecture[0];result={blocks:[{key:'topic-01',title:'膜转运机制',kind:'概念',section:'课堂知识',text:'课堂讲授膜转运机制，笔记按课堂范围整理。',sourceIds:[s.id],lectureSourceIds:[s.id],relatedKeys:[],evidenceQuotes:[{sourceId:s.id,quote:s.text.slice(0,15)}]}],summary:[{title:'复习摘要',text:'复习课堂讲授的膜转运。',sourceIds:[s.id]}]};}
  else result={edits:[],missingBlocks:[]};
  return new Response(JSON.stringify({usage:{prompt_tokens:100,completion_tokens:20},choices:[{finish_reason:'stop',message:{content:JSON.stringify(result)}}]}));
 };});
 const c=await req('course.create',{name:'部分导入失败验证'}),l=await req('lesson.create',{courseId:c.id,title:'一课'});
 await assert.rejects(()=>req('pipeline.process_imports',{lessonId:seed.lessonId}),/开启自动校对与整理/);assert.equal((await req('pipeline.list',{lessonId:seed.lessonId})).length,0);assert.equal((await req('cloud.list')).filter(j=>j.target===seed.lessonId).length,0);check('recovery respects disabled automatic processing and opening old imports does not start cloud work');
 await page.evaluate(()=>window.noteAssistant.saveSettings({apiKey:'offline-partial-import-fixture',automaticText:true,automaticNotes:true,onlineVerification:false}));
 const oldVisual=await req('lesson.get',{lessonId:seed.visualLessonId});assert(oldVisual.materials.every(m=>m.pdfInfo.needsRecognition));assert.deepEqual(oldVisual.unprocessedImportIds,[seed.visualId]);assert.equal((await req('pipeline.list',{lessonId:seed.visualLessonId})).length,0);assert.equal(await app.evaluate(()=>globalThis.__partialCalls),0);assert.equal((await req('cloud.list')).filter(j=>j.target===seed.visualLessonId).length,0);assert.equal((await req('cloud.job',{id:seed.attemptedJobId})).status,'quoted');check('opening stranded scanned references neither starts recognition nor resends a prior cloud attempt');
 await app.evaluate(({dialog},files)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:files});},[first,broken,last]);
 let result,error;try{result=await page.evaluate(id=>window.noteAssistant.importFiles(id),l.id);}catch(e){error=e.message;}
 assert(result,'A corrupt file must not abort processing other imported files: '+error);
 assert.equal(result.importSummary.imported,2);assert.equal(result.importSummary.failures.length,1);assert.equal(result.importedIds.length,2);
 await wait(async()=>{const rows=await req('pipeline.list',{lessonId:l.id});return rows.length===2&&rows.every(r=>r.state==='ready');});
 const data=await req('lesson.get',{lessonId:l.id});assert.equal(data.materials.filter(m=>m.status!=='failed').length,2);assert.equal(data.materials.filter(m=>m.status==='failed').length,1);check('valid files on both sides of a corrupt PDF complete automatic proofreading and organization');
 assert.equal((await req('cloud.list')).filter(j=>j.materialId===data.materials.find(m=>m.status==='failed').id).length,0);check('the failed file is isolated and never sent to the cloud');
 await wait(async()=>{const d=await req('lesson.get',{lessonId:l.id});if(d.automaticNotes?.state==='failed')throw Error(d.automaticNotes.error);return d.automaticNotes?.state==='ready';});assert.equal((await req('lesson.get',{lessonId:l.id})).blocks.length,1);check('a failed reference file does not prevent successful classroom sources from generating saved cards automatically');
 const second=await req('lesson.create',{courseId:c.id,title:'文件选定后丢失'});
 await app.evaluate(({dialog},files)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:files});},[first,path.join(output,'已经不存在.txt'),last]);
 result=null;error=null;try{result=await page.evaluate(id=>window.noteAssistant.importFiles(id),second.id);}catch(e){error=e.message;}
 assert(result,'A missing file must not interrupt later imports or prevent earlier successes from being queued: '+error);
 await wait(async()=>{const rows=await req('pipeline.list',{lessonId:second.id});return rows.length===2&&rows.every(r=>r.state==='ready');});
 check('a file disappearing after selection does not interrupt the remaining imports or earlier successful files');
 await wait(async()=>(await req('lesson.get',{lessonId:second.id})).automaticNotes?.state==='ready');
 const withAudio=await req('lesson.create',{courseId:c.id,title:'损坏同名转写与录音'});await app.evaluate(({dialog},files)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:files});},[brokenTranscript,first,audio]);
 result=await page.evaluate(id=>window.noteAssistant.importFiles(id),withAudio.id);assert.equal(result.importSummary.imported,2);assert.equal(result.importSummary.failures.length,1);
 await wait(async()=>{const d=await req('lesson.get',{lessonId:withAudio.id});if(d.automaticNotes?.state==='failed')throw Error(d.automaticNotes.error);return d.automaticNotes?.state==='ready';});
 const paired=await req('lesson.get',{lessonId:withAudio.id}),recording=paired.materials.find(m=>m.kind==='audio'),transcript=paired.materials.find(m=>m.name==='课堂转写.txt');assert.equal(transcript.linkedAudioId,recording.id);assert.equal(paired.blocks.length,1);assert.equal((await req('pipeline.list',{lessonId:withAudio.id})).length,1);check('a failed namesake transcript cannot disrupt audio pairing or block automatic cards from the valid transcript');
 const empty=await req('lesson.create',{courseId:c.id,title:'全部导入失败'});
 await app.evaluate(({dialog},files)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:files});},[path.join(output,'已经不存在.txt'),broken]);
 result=await page.evaluate(id=>window.noteAssistant.importFiles(id),empty.id);assert.equal(result.importSummary.imported,0);assert.equal(result.importSummary.failures.length,2);assert.equal((await req('pipeline.list',{lessonId:empty.id})).length,0);assert.equal((await req('cloud.list')).filter(j=>j.target===empty.id).length,0);check('all-failed batches return clear outcomes without queuing AI or duplicating existing successful files');
 const visible=await req('lesson.create',{courseId:c.id,title:'导入结果可见性'});await page.reload();await page.getByRole('combobox',{name:'选择课程',exact:true}).selectOption(c.id);await page.getByRole('button',{name:'导入结果可见性',exact:true}).click();
 await app.evaluate(({dialog},files)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:files});},[first,path.join(output,'已经不存在.txt'),last,broken]);await page.getByRole('button',{name:'导入资料',exact:true}).first().click();
 const notice=page.getByRole('alert');await notice.getByText('已导入 2 份资料，2 份失败。',{exact:false}).waitFor();const details=notice.locator('details');assert.equal(await details.getAttribute('open'),null);assert((await notice.boundingBox()).height<100);await details.locator('summary').click();await details.getByText('已经不存在.txt',{exact:true}).waitFor();await details.getByText('损坏课件.pdf',{exact:true}).waitFor();await page.screenshot({path:path.join(output,'部分失败明细.png')});
 await wait(async()=>(await req('lesson.get',{lessonId:visible.id})).automaticNotes?.state==='ready');await page.getByRole('region',{name:'本课处理进度'}).getByText('下一步：阅读笔记或复习',{exact:true}).waitFor();await page.getByRole('button',{name:'查看导入失败',exact:true}).click();await page.getByLabel('选择校对资料').waitFor();assert.match(await page.getByLabel('选择校对资料').inputValue(),/^[a-f0-9]{32}$/);assert.equal(await page.getByRole('dialog').count(),0);await page.screenshot({path:path.join(output,'成功资料继续与失败入口.png')});check('the existing interface shows compact counts, expandable reasons and a failure entry while successful notes remain usable');
 await page.getByRole('combobox',{name:'选择课程',exact:true}).selectOption(seed.courseId);await page.getByRole('button',{name:'已保存未处理的资料',exact:true}).click();
 const before=await req('lesson.get',{lessonId:seed.lessonId});assert.deepEqual(before.unprocessedImportIds,[seed.materialId]);assert.equal((await req('pipeline.list',{lessonId:seed.lessonId})).length,0);
 await page.getByRole('button',{name:'继续处理已导入资料',exact:true}).click();await wait(async()=>(await req('pipeline.list',{lessonId:seed.lessonId})).length===1);assert.equal((await req('lesson.get',{lessonId:seed.lessonId})).materials.find(m=>m.id===seed.materialId).linkedAudioId,seed.audioId);await wait(async()=>(await req('lesson.get',{lessonId:seed.lessonId})).automaticNotes?.state==='ready');
 const resumed=await req('lesson.get',{lessonId:seed.lessonId});assert.equal(resumed.materials.length,3);assert.equal(resumed.materials.find(m=>m.id===seed.materialId).pipeline.state,'ready');assert.deepEqual(resumed.unprocessedImportIds,[]);assert.equal(resumed.blocks.length,1);assert.equal(await page.getByRole('dialog').count(),0);await page.getByRole('region',{name:'本课处理进度'}).getByText('下一步：阅读笔记或复习',{exact:true}).waitFor();await page.getByRole('heading',{name:'膜转运机制',exact:true}).waitFor();await page.screenshot({path:path.join(output,'旧资料继续处理.png')});check('previously stranded imports resume and pair their saved audio without reimporting, duplicating files or confirming each segment');
 assert.deepEqual(errors,[]);
 fs.writeFileSync(path.join(output,'results.json'),JSON.stringify({checks,errors,realCloudSpend:0,mockedCloud:true,packaged:Boolean(process.env.NOTE_ASSISTANT_TEST_EXE),userProfileChanged:false},null,2));console.log('ARTIFACTS',output);
 }finally{if(app){await app.evaluate(({BrowserWindow,app})=>{for(const w of BrowserWindow.getAllWindows())w.destroy();app.quit();}).catch(()=>{});await app.close().catch(()=>{});}}
})().catch(error=>{console.error(error);process.exitCode=1;});
