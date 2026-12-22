// Export the actual application's persisted result, never the hand-written sample.
const {_electron:electron}=require('playwright'),firstWindow=require('../tests/electron-window.cjs');
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'..'),lessonId='faf275c102f54fad9fffdd035800b3af';
const out=path.join(root,'output','lesson-membrane','app-generated');fs.mkdirSync(out,{recursive:true});
const env={...process.env,NOTE_ASSISTANT_TEST_MODE:'1',NOTE_ASSISTANT_DATA_DIR:path.join(process.env.APPDATA,'学习笔记助手','library'),NOTE_ASSISTANT_PAUSE_AUTOMATION:'1',NOTE_ASSISTANT_ONLY_LESSON:lessonId};delete env.ELECTRON_RUN_AS_NODE;
let app,page;const request=(method,params={})=>page.evaluate(({method,params})=>window.noteAssistant.request(method,params),{method,params});
(async()=>{try{
 app=await electron.launch({executablePath:path.join(root,'release','win-unpacked','学习笔记助手.exe'),args:[],env,timeout:60000});page=await firstWindow(app);await app.evaluate(({BrowserWindow})=>{const w=BrowserWindow.getAllWindows()[0];w.webContents.setBackgroundThrottling(false);w.show();w.focus();w.webContents.focus();});await page.getByRole('button',{name:'设置',exact:true}).waitFor();
 const data=await request('lesson.get',{lessonId});if(data.automaticNotes?.state!=='ready'||!data.blocks.length)throw new Error('指定课次尚未完成自动生成');
 const backupFile=path.join(out,'backup-reference.json'),backup=fs.existsSync(backupFile)?JSON.parse(fs.readFileSync(backupFile)):await request('library.backup');fs.writeFileSync(backupFile,JSON.stringify(backup));const config=await page.evaluate(()=>window.noteAssistant.getSettings());await page.evaluate(config=>window.noteAssistant.saveSettings(config),{...config,textModel:'qwen-plus-2025-12-01',notesModel:'qwen3.8-max-0902',auditModel:'qwen3.8-max-0902',monthlyBudget:50,automaticText:true,automaticNotes:true});
 const html=await request('export.lesson',{lessonId,format:'html'});fs.writeFileSync(path.join(out,'应用生成的跨膜运输知识卡片.html'),html.content,'utf8');
 for(const [format,extension] of [['markdown','md'],['docx','docx'],['pdf','pdf']]){
  const destination=path.join(out,'应用生成的跨膜运输知识卡片.'+extension);await app.evaluate(({dialog},file)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:file});},destination);
  await page.evaluate(({lessonId,format})=>window.noteAssistant.exportFile('lesson',lessonId,format),{lessonId,format});
 }
 const map=await request('export.map',{courseId:data.lesson.course_id});fs.writeFileSync(path.join(out,'课程知识导图.mm'),map.content,'utf8');
 await app.evaluate(({app},id)=>app.emit('second-instance',{},['note-assistant://card/'+id]),data.blocks[0].id);await page.getByRole('heading',{name:data.blocks[0].title,exact:true}).waitFor();
 const dimensions=await page.locator('.knowledge-block').evaluateAll(cards=>cards.map(card=>{const box=card.getBoundingClientRect();return{title:card.querySelector('h2')?.textContent,width:box.width,height:box.height,columns:getComputedStyle(card.querySelector('.block-body')).columnCount};}));fs.writeFileSync(path.join(out,'card-dimensions.json'),JSON.stringify(dimensions,null,2));
 await page.screenshot({path:path.join(out,'应用知识卡片.png'),fullPage:false});await page.getByRole('button',{name:'课程导图',exact:true}).click();await page.locator('.react-flow__node').first().waitFor();
 const mapData=await request('card.map',{courseId:data.lesson.course_id}),leaf=mapData.nodes.find(n=>n.blockId===data.blocks[0].id),wasFolded=await page.locator('.react-flow__node[data-id="'+data.blocks[0].id+'"]').count()===0;
 if(wasFolded)await page.locator('.react-flow__node[data-id="'+leaf.parentId+'"]').click();
 const terminal=page.locator('.react-flow__node[data-id="'+data.blocks[0].id+'"]');await terminal.waitFor();await page.waitForTimeout(700);await page.screenshot({path:path.join(out,'应用课程导图.png')});
 await terminal.click();await page.locator('#block-'+data.blocks[0].id+'.selected').waitFor();
 const mapInteractions={groupsInitiallyFolded:wasFolded,expandShowsExactLeaf:true,leafOpensExactKnowledgeCard:true};
 const info=await page.evaluate(()=>window.noteAssistant.versionInfo());
 const job=(await request('cloud.list')).find(j=>j.id===data.automaticNotes.job_id),budget=await request('cloud.budget');
 fs.writeFileSync(path.join(out,'verification.json'),JSON.stringify({lessonId,firstCardId:data.blocks[0].id,version:info.version,cards:data.blocks.map(b=>({id:b.id,title:b.title,kind:b.kind})),model:job.model,costEstimate:job.cost,quality:job.result.quality,budget,mapInteractions,backupContainsApiKey:JSON.parse(fs.readFileSync(path.join(backup.path,'backup-info.json'),'utf8')).containsApiKey,backup:backup.path},null,2));console.log(JSON.stringify({out,cards:data.blocks.length,model:job.model,cost:job.cost,budget,firstCardId:data.blocks[0].id,mapInteractions}));
 }catch(e){console.error(e.stack);process.exitCode=1;}finally{if(app){await app.evaluate(({BrowserWindow,app})=>{for(const w of BrowserWindow.getAllWindows())w.destroy();app.quit();}).catch(()=>{});await app.close().catch(()=>{});}}})();
