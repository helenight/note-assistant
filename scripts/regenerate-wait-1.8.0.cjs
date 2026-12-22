const path=require('node:path');
const fs=require('node:fs');
const { _electron: electron }=require('playwright');
const firstWindow=require('../tests/electron-window.cjs');

const root=path.resolve(__dirname,'..');
const exe=process.env.NOTE_ASSISTANT_EXE||path.join(process.env.LOCALAPPDATA,'Programs','course-note-assistant','学习笔记助手.exe');
const titles=process.argv.slice(2);
if(!titles.length)throw new Error('请传入课次标题');
const logPath=path.join(root,'verification','regenerate-wait-1.8.0.log');
const reportPath=path.join(root,'verification','regenerate-wait-1.8.0.json');
const report={started:new Date().toISOString(),lessons:[]};
function log(...values){const line='['+new Date().toISOString()+'] '+values.join(' ');fs.appendFileSync(logPath,line+'\n');console.log(line);}
function save(){fs.writeFileSync(reportPath,JSON.stringify(report,null,2)+'\n');}
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

(async()=>{
 fs.writeFileSync(logPath,'');
 let app,page;
 try{
  app=await electron.launch({executablePath:exe,args:[],env:{...process.env,NOTE_ASSISTANT_TEST_EXE:exe},timeout:60000});
  page=await firstWindow(app);page.setDefaultTimeout(30000);
  await page.getByRole('button',{name:'设置',exact:true}).waitFor({timeout:60000});
  log('app ready');
  const overview=await page.evaluate(()=>window.noteAssistant.request('overview'));
  const lessons=overview.courses.flatMap(course=>course.lessons.map(lesson=>({...lesson,courseId:course.id})));
  for(const title of titles){
   const lesson=lessons.find(item=>item.title===title);if(!lesson)throw new Error('找不到课次 '+title);
   const item={title,lessonId:lesson.id,started:new Date().toISOString(),status:'running'};report.lessons.push(item);save();
   try{
    log('select',title,lesson.id,'course',lesson.courseId);
    const courseSelect=page.getByLabel('选择课程');
    if(await courseSelect.inputValue().catch(()=>'')!==lesson.courseId){
      await courseSelect.selectOption(lesson.courseId);
      await sleep(700);
    }
    const sidebar=page.locator('.lesson-item').filter({hasText:title}).first();
    await sidebar.waitFor({timeout:30000});await sidebar.click();
    await page.locator('h1').filter({hasText:title}).first().waitFor({timeout:60000});
    let state=await page.evaluate(({lessonId})=>window.noteAssistant.request('pipeline.notes_state',{lessonId}),{lessonId:lesson.id});
    log('state before',state?.state,state?.job_id||'');
    item.beforeCards=await page.locator('.knowledge-block').count();
    if(!['running','finish_notes','queued'].includes(state?.state)){
      const button=page.getByRole('button',{name:'生成详细笔记与摘要',exact:true});
      await button.waitFor({timeout:30000});
      if(await button.isDisabled())throw new Error('生成按钮不可用：'+await button.getAttribute('title'));
      const beforeJob=state?.job_id||null;
      await button.click();
      log('clicked generate, wait for auto-start');
      let started=false;
      for(let i=0;i<20;i++){
       await sleep(1000);
       state=await page.evaluate(({lessonId})=>window.noteAssistant.request('pipeline.notes_state',{lessonId}),{lessonId:lesson.id});
       const active=['running','finish_notes','queued'].includes(state?.state);
       if(active&&state?.job_id&&state.job_id!==beforeJob){started=true;break;}
       if(active&&!beforeJob){started=true;break;}
      }
      if(!started)throw new Error('点击后任务没有开始，当前状态：'+(state?.state||'none')+' job='+(state?.job_id||'none'));
    }
    log('job started',state?.state,state?.job_id||'');
    const deadline=Date.now()+60*60*1000;
    while(Date.now()<deadline){
      state=await page.evaluate(({lessonId})=>window.noteAssistant.request('pipeline.notes_state',{lessonId}),{lessonId:lesson.id});
      if(!['running','finish_notes','queued'].includes(state?.state))break;
      await sleep(3000);
    }
    item.state=state?.state||'none';
    if(state?.job_id){
      const job=await page.evaluate(({id})=>window.noteAssistant.request('cloud.job',{id}),{id:state.job_id}).catch(()=>null);
      item.cost=job?.cost??null;item.jobStatus=job?.status||null;item.errorText=job?.error||null;
    }
    log('settled',item.state,'cost',item.cost,'job',item.jobStatus);
    if(!['ready','draft'].includes(item.state))throw new Error('笔记任务未完成：'+item.state+' '+(item.errorText||''));
    const latest=await page.evaluate(({lessonId})=>window.noteAssistant.request('lesson.get',{lessonId}),{lessonId:lesson.id});
    item.cards=latest.blocks.length;
    item.titles=latest.blocks.map(block=>block.title);
    item.status='completed';
    log('completed cards',item.cards);
   }catch(error){item.status='failed';item.error=String(error&&error.message||error);log('FAILED',title,item.error);save();throw error;}
   finally{item.finished=new Date().toISOString();save();}
  }
  report.finished=new Date().toISOString();save();log('all done');
  await app.close().catch(()=>{});
 }catch(error){
  report.finished=new Date().toISOString();report.error=String(error&&error.message||error);save();log('ABORT',report.error);
  try{await app?.close();}catch{}
  process.exitCode=1;
 }
})();
