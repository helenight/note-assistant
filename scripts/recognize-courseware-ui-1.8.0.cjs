const path=require('node:path');
const fs=require('node:fs');
const { _electron: electron }=require('playwright');
const firstWindow=require('../tests/electron-window.cjs');

const root=path.resolve(__dirname,'..');
const exe=process.env.NOTE_ASSISTANT_EXE||path.join(process.env.LOCALAPPDATA,'Programs','course-note-assistant','学习笔记助手.exe');
const materials=[
 ['3 免疫平衡与免疫调节','592599df42b24dc18cc8a20204ada7ae','免疫生理3-免疫平衡与免疫调节-Kang.pdf'],
 ['肌细胞的收缩','b233864396e942f6bab770de00b09457','2026-强基-高级动物生理学-肌细胞的收缩.pptx'],
 ['循环1','66d1d9876fe3487c862a7642098d140f','2026-强基-高级动物生理学-循环.pptx'],
 ['物质的跨膜运输','7e1a48036af94fbda01a4a13075f6b4c','第四章PPT.pdf'],
 ['细胞内部结构','fdf01a67dbd142d5ac0c6c9e571dd17c','第五章（五版）.pdf'],
 ['细胞内膜系统','8f6f492771b94ad29bd0b2f5c96c200f','第五章（五版）.pdf'],
 ['细胞内膜系统','cdc9280308dd4158a8be95890554466e','第六章（五版）.pdf'],
 ['细胞内蛋白分选','98c6aab6dda94eabba5c7030afad67cb','第六章（五版）.pdf'],
 ['线粒体和叶绿体','046501560c9542a399bef324fb2a678d','第七章 线粒体和叶绿体.pdf'],
 ['线粒体和叶绿体','c6cc798f0108404ea95d7d4b578a1265','第07章 线粒体和叶绿体（原书117-143页）.pdf'],
];
const onlyMaterial=process.env.ONLY_MATERIAL_ID;
const baseMaterials=onlyMaterial?[[process.env.ONLY_LESSON||'',onlyMaterial,process.env.ONLY_NAME||onlyMaterial]]:materials;
const startIndex=Math.max(0,Number(process.env.START_INDEX||0));
const selectedMaterials=baseMaterials.slice(startIndex);
const runSuffix=startIndex?'.from'+startIndex:'';
const logPath=path.join(root,'verification','recognize-courseware-ui-1.8.0'+runSuffix+'.log');
const reportPath=path.join(root,'verification','recognize-courseware-ui-1.8.0'+runSuffix+'.json');
const report={started:new Date().toISOString(),exe,startIndex,materials:[]};
function log(...values){const line='['+new Date().toISOString()+'] '+values.join(' ');fs.appendFileSync(logPath,line+'\n');console.log(line);}
function save(){fs.writeFileSync(reportPath,JSON.stringify(report,null,2)+'\n');}
function sleep(ms){return new Promise(resolve=>setTimeout(resolve,ms));}

(async()=>{
 fs.writeFileSync(logPath,'');
 let app,page;
 try{
  app=await electron.launch({executablePath:exe,args:[],env:{...process.env,NOTE_ASSISTANT_TEST_EXE:exe},timeout:60000});
  page=await firstWindow(app);page.setDefaultTimeout(60000);
  await page.getByRole('button',{name:'设置',exact:true}).waitFor({timeout:60000});
  log('app ready');
  for(const [lesson,id,name] of selectedMaterials){
   const item={lesson,materialId:id,name,started:new Date().toISOString(),status:'running'};report.materials.push(item);save();
   try{
    let done=false,lastError='';
    for(let attempt=1;attempt<=3&&!done;attempt++){
     if(attempt>1){log('retry',name,'attempt',attempt);await sleep(30000);}
     log('prepare',lesson,name,id,'attempt',attempt);
     const quote=await page.evaluate(({materialId})=>window.noteAssistant.prepareCloud({action:'image',materialId}),{materialId:id});
     item.quote={id:quote.id,reserved:quote.reserved,sourceCount:quote.sourceCount,pages:quote.pages,name:quote.name,attempt};
     log('quote',JSON.stringify(item.quote));
     if(Number(quote.reserved||0)>80)throw new Error('费用预估异常，已停止：¥'+quote.reserved);
     await page.evaluate(({id})=>window.noteAssistant.startCloud(id),{id:quote.id});
     log('started',quote.id);
     let job=null;
     const deadline=Date.now()+3*60*60*1000;
     while(Date.now()<deadline){
      job=await page.evaluate(({id})=>window.noteAssistant.request('cloud.job',{id}),{id:quote.id});
      if(!job||job.status!=='running'){
        if(job?.status==='paused'&&job.canResume){await page.evaluate(({id})=>window.noteAssistant.resumeCloud(id),{id:quote.id});await sleep(3000);continue;}
        break;
      }
      if(Date.now()%30000<5000)log('running',name,job.progress?.stage||'',job.progress?.message||'');
      await sleep(5000);
     }
     if(job&&job.status==='completed'){
      item.result={status:job.status,cost:job.cost,usage:job.usage?.total_tokens||job.usage?.completion_tokens||null,attempt};
      log('completed',name,'cost',job.cost);
      await page.evaluate(({id})=>window.noteAssistant.request('cloud.adopt',{id}),{id:quote.id});
      item.status='completed';done=true;log('adopted',name);
     }else{
      lastError='识别任务未完成：'+(job?.status||'timeout')+' '+(job?.error||'');
      log('attempt failed',name,lastError);
     }
    }
    if(!done)throw new Error(lastError||'识别重试后仍未完成');
   }catch(error){item.status='failed';item.error=String(error&&error.message||error);log('FAILED',name,item.error);save();throw error;}
   finally{item.finished=new Date().toISOString();save();}
  }
  report.finished=new Date().toISOString();save();log('all recognition done');
  await app.close().catch(()=>{});
 }catch(error){
  report.finished=new Date().toISOString();report.error=String(error&&error.message||error);save();log('ABORT',report.error);
  try{await app?.close();}catch{}
  process.exitCode=1;
 }
})();
