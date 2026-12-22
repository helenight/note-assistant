const path=require('node:path');
const fs=require('node:fs');
const { _electron: electron }=require('playwright');
const firstWindow=require('../tests/electron-window.cjs');

const root=path.resolve(__dirname,'..');
const exe=process.env.NOTE_ASSISTANT_EXE||path.join(process.env.LOCALAPPDATA,'Programs','course-note-assistant','学习笔记助手.exe');
const requested=process.argv.slice(2);
if(!requested.length)throw new Error('请传入课次标题');
const logPath=path.join(root,'verification','regenerate-ui-1.8.0.log');
const reportPath=path.join(root,'verification','regenerate-ui-1.8.0.json');
const report={started:new Date().toISOString(),exe,lessons:[]};
function log(...values){const line='['+new Date().toISOString()+'] '+values.join(' ');fs.appendFileSync(logPath,line+'\n');console.log(line);}
function save(){fs.writeFileSync(reportPath,JSON.stringify(report,null,2)+'\n');}

(async()=>{
 fs.writeFileSync(logPath,'');
 const env={...process.env,NOTE_ASSISTANT_TEST_EXE:exe};
 delete env.NOTE_ASSISTANT_DATA_DIR;
 delete env.NOTE_ASSISTANT_TEST_MODE;
 let app,page;
 try{
  log('launch',exe);
  app=await electron.launch({executablePath:exe,args:[],env,timeout:60000});
  page=await firstWindow(app);
  page.setDefaultTimeout(30000);
  await page.getByRole('button',{name:'设置',exact:true}).waitFor({timeout:60000});
  log('app ready');
  for(const title of requested){
   const item={title,started:new Date().toISOString(),status:'running'};
   report.lessons.push(item);save();
   try{
    log('select',title);
    const lesson=page.locator('.lesson-item').filter({hasText:title}).first();
    await lesson.waitFor({timeout:30000});
    await lesson.click();
    await page.locator('h1').filter({hasText:title}).waitFor({timeout:60000});
    const meta=await page.locator('.metadata-line').first().innerText().catch(()=> '');
    item.before=meta.replace(/\s+/g,' ').trim();
    log('before',item.before);
    const button=page.getByRole('button',{name:'生成详细笔记与摘要',exact:true});
    await button.waitFor({timeout:30000});
    if(await button.isDisabled())throw new Error('生成按钮不可用：'+await button.getAttribute('title'));
    await button.click();
    log('waiting for cost preview');
    const start=page.getByRole('button',{name:'发送资料并开始',exact:true});
    const adopt=page.getByRole('button',{name:'采用这份草稿',exact:true});
    await Promise.race([
      start.waitFor({state:'visible',timeout:30000}).catch(()=>{}),
      adopt.waitFor({state:'visible',timeout:30000}).catch(()=>{})
    ]);
    if(!await start.isVisible().catch(()=>false)&&!await adopt.isVisible().catch(()=>false)){
      const banner=await page.locator('.status-banner').innerText().catch(()=> '');
      if(banner.trim())throw new Error('生成未开始：'+banner.trim().slice(0,500));
      throw new Error('生成对话框未出现');
    }
    if(await start.isVisible().catch(()=>false)){
      const budget=await page.locator('.budget-preview').first().innerText().catch(()=> '');
      item.quote=budget.replace(/\s+/g,' ').trim();
      log('quote',item.quote);
      await start.click();
      log('started cloud job');
    }
    const deadline=Date.now()+45*60*1000;
    while(Date.now()<deadline){
      if(await adopt.isVisible().catch(()=>false))break;
      const dialog=page.locator('[role="dialog"]').first();
      const text=await dialog.innerText().catch(()=> '');
      if(/处理失败|无法完成|失败/.test(text)&&!/处理中/.test(text))throw new Error('云端任务失败：'+text.slice(0,500));
      await page.waitForTimeout(2000);
    }
    if(!await adopt.isVisible().catch(()=>false))throw new Error('等待云端任务超时');
    const status=await page.locator('[role="dialog"]').first().innerText().catch(()=> '');
    item.jobStatus=status.split('\n').slice(0,6).join(' | ');
    log('completed',item.jobStatus);
    await adopt.click();
    await page.locator('[role="dialog"]').waitFor({state:'hidden',timeout:60000}).catch(()=>{});
    await page.waitForTimeout(1500);
    const after=await page.locator('.metadata-line').first().innerText().catch(()=> '');
    item.after=after.replace(/\s+/g,' ').trim();
    item.cards=await page.locator('.knowledge-block').count();
    item.status='completed';
    log('adopted cards',item.cards,item.after);
   }catch(error){
    item.status='failed';item.error=String(error&&error.message||error);
    log('FAILED',title,item.error);
    save();
    throw error;
   }finally{
    item.finished=new Date().toISOString();save();
   }
  }
  report.finished=new Date().toISOString();save();
  log('all done');
  await app.close().catch(()=>{});
 }catch(error){
  report.finished=new Date().toISOString();report.error=String(error&&error.message||error);save();
  log('ABORT',report.error);
  try{await app?.close();}catch{}
  process.exitCode=1;
 }
})();
