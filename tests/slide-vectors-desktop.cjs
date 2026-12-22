const {_electron:electron}=require('playwright'),firstWindow=require('./electron-window.cjs');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),output=path.join(root,'.test-artifacts','slide-vectors-'+Date.now());fs.mkdirSync(output,{recursive:true});
execFileSync(process.execPath,['scripts/python.cjs','tests/slide-vector-fixture.py',output],{cwd:root});
const transcript=path.join(output,'课堂转写.txt');fs.writeFileSync(transcript,'同学们我们来看这张图。横坐标是时间，单位为毫秒；纵坐标是膜电位。老师讲了曲线上升、峰值和随后下降的过程。这里要注意看曲线的变化方向。');
const env={...process.env,NOTE_ASSISTANT_TEST_MODE:'1',NOTE_ASSISTANT_DATA_DIR:path.join(output,'library')};delete env.ELECTRON_RUN_AS_NODE;
let app,page;const checks=[],errors=[],check=name=>{checks.push(name);console.log('PASS',name);};
const req=(method,params={})=>page.evaluate(({method,params})=>window.noteAssistant.request(method,params),{method,params});
async function wait(fn){const start=Date.now();while(Date.now()-start<60000){if(await fn())return;await new Promise(r=>setTimeout(r,100));}throw Error('Timed out');}
(async()=>{try{
 app=await electron.launch(process.env.NOTE_ASSISTANT_TEST_EXE?{executablePath:process.env.NOTE_ASSISTANT_TEST_EXE,args:[],env,timeout:60000}:{args:[root],env,timeout:60000});page=await firstWindow(app);page.setDefaultTimeout(25000);page.on('pageerror',e=>errors.push(e.message));
 await app.evaluate(({BrowserWindow})=>{const w=BrowserWindow.getAllWindows()[0];w.webContents.setBackgroundThrottling(false);w.show();w.focus();});await page.getByRole('button',{name:'设置',exact:true}).waitFor();
 await app.evaluate(()=>{
  globalThis.__vectorCalls=0;globalThis.__notesCalls=0;globalThis.__vectorRelease=null;globalThis.__vectorImage=null;
  globalThis.fetch=async(url,options)=>{
   if(!url.endsWith('/chat/completions'))throw Error('Unexpected external endpoint');
   const body=JSON.parse(options.body),content=body.messages[1].content;let result;
   if(Array.isArray(content)){
    globalThis.__vectorCalls++;globalThis.__vectorImage=content.find(c=>c.type==='image_url')?.image_url.url;
    if(!globalThis.__vectorImage?.startsWith('data:image/png;base64,'))throw Error('The curve was not rasterized before submission');
    const png=Buffer.from(globalThis.__vectorImage.split(',')[1],'base64');if(png.readUInt32BE(16)!==2200)throw Error('Wrong raster size');
    await new Promise(resolve=>globalThis.__vectorRelease=resolve);
    result={figures:[{imageId:'vector-page',text:'红色曲线先逐渐上升至峰值，随后下降。横轴为时间（ms），纵轴为膜电位（mV）；坐标轴末端有箭头。图中没有标出精确数值，不能推算峰值大小。'}]};
   }else if(content.includes('\n待校对片段：\n')){
    if(content.includes('红色曲线先逐渐上升'))globalThis.__proofReceivedCurve=true;
    const parts=JSON.parse(content.split('\n待校对片段：\n')[1]);result={parts:parts.map(p=>({partId:p.partId,edits:[]}))};
   }else if(content.includes('\n待整理片段：\n')){
    const parts=JSON.parse(content.split('\n待整理片段：\n')[1]);result={parts:parts.map(p=>({partId:p.partId,text:p.text}))};
   }else if(content.includes('\n完整课堂转写：\n')){
    globalThis.__notesCalls++;globalThis.__vectorLecture=JSON.parse(content.split('\n完整课堂转写：\n')[1]);
    if(globalThis.__vectorLecture.some(s=>s.role!=='lecture'))throw Error('Reference entered classroom scope');
    result={topics:[{key:'topic-01',title:'膜电位曲线',section:'课堂知识',lectureSourceIds:globalThis.__vectorLecture.map(s=>s.id),allowedDetails:['坐标轴的含义和曲线上升、峰值、下降过程。'],unclearDetails:[]}]};
   }else if(content.includes('严格按课堂提纲生成完整知识卡片')){
    globalThis.__notesCalls++;const source=globalThis.__vectorLecture[0],evidence=JSON.parse(content.split('\n学习资料（sourceIds 使用 evidence.id）：\n')[1]).evidence;
    const reference=evidence.find(s=>s.role==='reference'&&s.text.includes('红色曲线先逐渐上升'));
    if(!reference)throw Error('Recognized curve details did not reach note generation');
    result={blocks:[{key:'topic-01',title:'膜电位曲线',kind:'机制',section:'课堂知识',text:'横轴为时间（ms），纵轴为膜电位（mV）。红色曲线先上升至峰值，随后下降；图中没有精确数值。结合老师的讲解，按上升、峰值和下降三个阶段阅读曲线。',relatedKeys:[],lectureSourceIds:[source.id],sourceIds:[source.id,reference.id],evidenceQuotes:[{sourceId:source.id,quote:source.text.slice(0,40)}]}],summary:[{title:'复习摘要',text:'结合坐标轴区分曲线的三个阶段。',sourceIds:[source.id]}]};
   }else{globalThis.__notesCalls++;result={edits:[],missingBlocks:[]};}
   return new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify(result)}}],usage:{prompt_tokens:500,completion_tokens:200}}),{status:200});
  };
 });
 const course=await req('course.create',{name:'矢量曲线验证'}),lesson=await req('lesson.create',{courseId:course.id,title:'曲线与图示'});
 await page.evaluate(()=>window.noteAssistant.saveSettings({automaticText:true,automaticNotes:true,onlineVerification:false,apiKey:'offline-vector-fixture'}));
 await app.evaluate(({dialog},files)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:files});},[path.join(output,'vector-curves.pptx'),transcript]);
 await page.evaluate(id=>window.noteAssistant.importFiles(id),lesson.id);await wait(()=>app.evaluate(()=>typeof globalThis.__vectorRelease==='function'));
 await page.reload();await page.getByRole('combobox',{name:'选择课程',exact:true}).selectOption(course.id);await page.getByRole('button',{name:'曲线与图示',exact:true}).click();await page.getByRole('button',{name:'资料校对',exact:true}).click();
 const current=await req('lesson.get',{lessonId:lesson.id}),slide=current.materials.find(m=>m.kind==='slides');
 assert.equal(slide.visualInfo.vectorPages,1);assert.equal(slide.visualInfo.needsRecognition,1);
 await page.getByLabel('选择校对资料').selectOption(slide.id);await page.getByText('含 1 页曲线与图形快照',{exact:false}).waitFor();await page.getByLabel('进行中的 AI 任务').getByRole('progressbar').waitFor();assert.equal(await page.getByRole('dialog').count(),0);
 fs.writeFileSync(path.join(output,'实际送出的曲线快照.png'),Buffer.from((await app.evaluate(()=>globalThis.__vectorImage)).split(',')[1],'base64'));await page.screenshot({path:path.join(output,'曲线识别进度.png')});check('editable curves are submitted as real PNG with progress and no page confirmation');
 await app.evaluate(()=>globalThis.__vectorRelease());await wait(async()=>{const rows=await req('pipeline.list',{lessonId:lesson.id});return rows.length===2&&rows.every(row=>row.state==='ready');});
 const processed=await req('lesson.get',{lessonId:lesson.id}),fresh=processed.materials.find(m=>m.id===slide.id);assert.equal(fresh.visualInfo.needsRecognition,0);assert.equal(fresh.segments[0].id,slide.segments[0].id);assert.equal(fresh.created,slide.created);assert.match(fresh.segments[0].text,/红色曲线先逐渐上升/);assert.match(fresh.segments[0].text,/ms/);assert.equal(await app.evaluate(()=>globalThis.__vectorCalls),1);check('recognition and organization finish automatically with original page identity and units retained');
 assert.equal(await app.evaluate(()=>globalThis.__proofReceivedCurve),true);check('curve explanations enter reference evidence for transcription proofreading');
 await wait(async()=>{const state=(await req('lesson.get',{lessonId:lesson.id})).automaticNotes;if(state?.state==='failed')throw Error(state.error);return state?.state==='ready';});await page.getByRole('button',{name:'详细笔记',exact:true}).click();
 const notes=await req('lesson.get',{lessonId:lesson.id});assert.equal(notes.blocks.length,1);assert(notes.blocks[0].sources.some(s=>s.segmentId===slide.segments[0].id));assert.match(JSON.stringify(notes.blocks[0].content),/红色曲线/);assert.equal(await page.getByRole('dialog').count(),0);await page.getByRole('heading',{name:'膜电位曲线',exact:true}).waitFor();await page.screenshot({path:path.join(output,'曲线知识卡片.png')});check('recognized figure content reaches complete saved knowledge cards, with classroom-only scope and slide citations');
 assert.deepEqual(errors,[]);fs.writeFileSync(path.join(output,'results.json'),JSON.stringify({checks,errors,mockedCloud:true,realCloudSpend:0,packaged:Boolean(process.env.NOTE_ASSISTANT_TEST_EXE),userProfileChanged:false},null,2));console.log('ARTIFACTS',output);
 }catch(error){if(page&&!page.isClosed())await page.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});throw error;}finally{if(app){await app.evaluate(({BrowserWindow,app})=>{for(const w of BrowserWindow.getAllWindows())w.destroy();app.quit();}).catch(()=>{});await app.close().catch(()=>{});}}
})().catch(error=>{console.error(error);process.exitCode=1;});
