const { _electron: electron }=require('playwright');
const path=require('node:path');
const workspace=path.resolve(__dirname,'..');
const data=process.argv[2];
if(!data||!path.resolve(data).startsWith(path.join(workspace,'.test-artifacts')+path.sep))throw new Error('只检查隔离测试资料');
const env={...process.env,NOTE_ASSISTANT_DATA_DIR:path.join(data,'library'),NOTE_ASSISTANT_TEST_MODE:'1'};
delete env.ELECTRON_RUN_AS_NODE;
(async()=>{
  const application=await electron.launch({executablePath:path.join(workspace,'release','win-unpacked','学习笔记助手.exe'),args:[],env});
  try{
    await application.evaluate(({BrowserWindow})=>{const window=BrowserWindow.getAllWindows()[0];window.webContents.setBackgroundThrottling(false);window.showInactive();});
    const page=await application.firstWindow();
    page.on('console',entry=>{if(entry.type()==='error')console.log(entry.text());});
    await page.getByRole('heading',{name:'第一课 · 课堂整理',exact:true}).waitFor();
    await page.getByRole('button',{name:'资料校对',exact:true}).click();
    const pdf=await page.evaluate(async()=>{const course=(await window.noteAssistant.request('overview')).courses[0];const lesson=await window.noteAssistant.request('lesson.get',{lessonId:course.lessons[0].id});return lesson.materials.find(m=>m.kind==='pdf').id;});
    await page.getByRole('combobox',{name:'选择校对资料'}).selectOption(pdf);
    await page.waitForTimeout(4000);
    console.log(JSON.stringify(await Promise.all(page.frames().map(async frame=>({url:frame.url(),text:await frame.evaluate(()=>document.body?.innerText?.slice(0,120)||'').catch(()=>null)}))),null,2));
    await page.screenshot({path:path.join(data,'pdf-reference-loaded.png')});
  }finally{await application.close();}
})();
