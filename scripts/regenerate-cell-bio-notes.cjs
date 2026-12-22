// Regenerate all four cell-biology lessons through the same app request path
// the UI uses. The script never writes notes itself; it previews and starts
// the normal notes task, then waits for the app to save it.
const fs=require('node:fs'),path=require('node:path');
const {_electron:electron}=require('playwright');
const firstWindow=require('../tests/electron-window.cjs');
const root=path.resolve(__dirname,'..');
const library=process.env.NOTE_ASSISTANT_REIMPORT_DIR||path.join(process.env.APPDATA,'学习笔记助手','library');
const exe=process.env.NOTE_ASSISTANT_TEST_EXE||path.join(process.env.LOCALAPPDATA,'Programs','course-note-assistant','学习笔记助手.exe');
const out=path.join(root,'verification','regenerate-cell-bio-notes.json');
const env={...process.env,NOTE_ASSISTANT_TEST_MODE:'1',NOTE_ASSISTANT_DATA_DIR:library,NOTE_ASSISTANT_TEST_EXE:exe};
delete env.ELECTRON_RUN_AS_NODE;delete env.NOTE_ASSISTANT_PYTHON;
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const report={started:new Date().toISOString(),lessons:[],errors:[]};
let app,page;
const request=(method,params={})=>page.evaluate(({method,params})=>window.noteAssistant.request(method,params),{method,params});
const prepare=params=>page.evaluate(params=>window.noteAssistant.prepareCloud(params),params);
const start=id=>page.evaluate(id=>window.noteAssistant.startCloud(id),id);
const resume=id=>page.evaluate(id=>window.noteAssistant.resumeCloud(id),id);
async function waitJob(id){
  for(let attempt=0;attempt<1200;attempt++){
    const job=await request('cloud.job',{id});
    if(job.status==='paused'){try{await resume(id);}catch{}}
    if(!['running','preparing','quoted','paused'].includes(job.status))return job;
    await sleep(3000);
  }
  throw new Error('等待笔记任务超时：'+id);
}
async function wait(fn,timeout=900000,label='condition'){
  const began=Date.now();
  while(Date.now()-began<timeout){if(await fn())return;await sleep(2000);}
  throw new Error('等待超时：'+label);
}
(async()=>{
  fs.mkdirSync(path.dirname(out),{recursive:true});
  app=await electron.launch({executablePath:exe,args:[],env,timeout:60000});
  page=await firstWindow(app);
  page.setDefaultTimeout(0);
  await page.getByRole('button',{name:'设置',exact:true}).waitFor();
  const overview=await request('overview');
  const lessons=overview.courses.flatMap(course=>course.lessons.map(lesson=>({course:course.name,...lesson})))
    .filter(lesson=>['物质的跨膜运输','细胞内部结构','细胞内膜系统','细胞内蛋白分选'].includes(lesson.title));
  const wanted={'物质的跨膜运输':'第04章','细胞内部结构':'第05章','细胞内膜系统':'第05章','细胞内蛋白分选':'第06章'};
  for(const lesson of lessons){
    const item={lesson:lesson.title,id:lesson.id,quote:null,job:null,blocks:null,error:null};
    try{
      const data=await request('lesson.get',{lessonId:lesson.id});
      const textbook=data.materials.find(material=>material.name.startsWith(wanted[lesson.title])&&material.kind==='pdf');
      const lecture=data.materials.find(material=>material.materialRole?.role==='lecture');
      if(!textbook||!lecture)throw new Error('缺少教材或课堂转写');
      const textSegments=(textbook.segments||[]).filter(segment=>String(segment.text||'').trim()).length;
      if(!textSegments)throw new Error('教材文字尚未识别：'+textbook.name);
      item.textbook={name:textbook.name,textSegments};
      const regroup=await request('review.group_sections',{materialId:lecture.id,textbookMaterialId:textbook.id});
      item.regroup={source:regroup.source,units:regroup.units,titles:(regroup.titles||[]).slice(0,8)};
      console.log('REGROUP '+lesson.title+' source='+regroup.source+' units='+regroup.units+' '+JSON.stringify(item.regroup.titles));
      if(regroup.source!=='syllabus')throw new Error('教材识别后仍未识别出第X节结构，停止生成');
      console.log('GEN '+lesson.title+' textbookText='+textSegments);
      const quote=await prepare({action:'notes',lessonId:lesson.id});
      item.quote={id:quote.id,reserved:quote.reserved,sourceCount:quote.sourceCount};
      console.log('QUOTE '+lesson.title+' reserved='+quote.reserved);
      await start(quote.id);
      const job=await waitJob(quote.id);
      item.job={status:job.status,cost:job.cost,error:job.error||null};
      if(job.status!=='completed')throw new Error(job.error||('生成未完成：'+job.status));
      await wait(async()=>{const latest=await request('lesson.get',{lessonId:lesson.id});return latest.blocks.length>0&&latest.automaticNotes?.state==='ready';},900000,'saved '+lesson.title);
      const latest=await request('lesson.get',{lessonId:lesson.id});
      item.blocks=latest.blocks.length;
      item.titles=latest.blocks.slice(0,12).map(block=>block.title);
      console.log('DONE '+lesson.title+' blocks='+item.blocks+' cost='+job.cost);
    }catch(error){
      item.error=error.message;report.errors.push({lesson:lesson.title,error:error.message});
      console.log('ERROR '+lesson.title+' '+error.message);
    }
    report.lessons.push(item);fs.writeFileSync(out,JSON.stringify(report,null,2));
  }
  report.finished=new Date().toISOString();fs.writeFileSync(out,JSON.stringify(report,null,2));
  console.log('REGEN_DONE '+out);
})().catch(error=>{report.errors.push({fatal:error.stack||String(error)});fs.writeFileSync(out,JSON.stringify(report,null,2));console.error(error.stack||error);process.exitCode=1;}).finally(async()=>{if(app){await app.evaluate(({BrowserWindow,app})=>{for(const window of BrowserWindow.getAllWindows())window.destroy();app.quit();}).catch(()=>{});await app.close().catch(()=>{});}});
