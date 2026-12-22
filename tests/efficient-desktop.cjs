// Packaged desktop, real worker and queue; generic deterministic model fixtures.
const {_electron:electron}=require('playwright'),firstWindow=require('./electron-window.cjs');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),out=path.join(root,'.test-artifacts','efficient-desktop-'+Date.now()),library=path.join(out,'library');fs.mkdirSync(out,{recursive:true});
const file=path.join(out,'课堂转写.txt');fs.writeFileSync(file,'课堂解释结构与功能的联系。课堂解释机制的方向和步骤。\n'.repeat(220));
const seed=JSON.parse(execFileSync(path.join(root,'.venv/Scripts/python.exe'),['-c','import json,sys;from pathlib import Path;from worker.main import Store\ns=Store(Path(sys.argv[1]));c=s.create_course("新版分组流程");l=s.create_lesson(c["id"],"自动课堂卡片");print(json.dumps(dict(courseId=c["id"],lessonId=l["id"])));s.db.close()',library],{encoding:'utf8',cwd:root}));
const env={...process.env,NOTE_ASSISTANT_TEST_MODE:'1',NOTE_ASSISTANT_DATA_DIR:library};delete env.ELECTRON_RUN_AS_NODE;
let app,page;const errors=[];const request=(method,params={})=>page.evaluate(({method,params})=>window.noteAssistant.request(method,params),{method,params});
const wait=async fn=>{const end=Date.now()+90000;while(Date.now()<end){if(await fn())return;await new Promise(r=>setTimeout(r,100));}throw Error('Desktop workflow timed out');};
(async()=>{try{
 app=await electron.launch({executablePath:process.env.NOTE_ASSISTANT_TEST_EXE||path.join(root,'release/v0.3.37/win-unpacked/学习笔记助手.exe'),args:[],env,timeout:60000});page=await firstWindow(app);page.on('pageerror',e=>errors.push(e.message));
 await app.evaluate(({BrowserWindow})=>{const w=BrowserWindow.getAllWindows()[0];w.webContents.setBackgroundThrottling(false);w.hide();globalThis.__paidFixtureCalls=0;globalThis.fetch=async(url,options)=>{
  if(!url.endsWith('/chat/completions'))throw Error('Offline desktop test refuses external network');globalThis.__paidFixtureCalls++;
  const body=JSON.parse(options.body),prompt=body.messages.map(m=>m.content).join('\n'),between=(a,b)=>JSON.parse(prompt.split(a)[1].split(b)[0]);let raw;
  const text=['课堂解释结构与功能的联系。','课堂解释机制的方向和步骤。'];
  if(prompt.includes('待校对片段：\n'))raw={parts:JSON.parse(prompt.split('待校对片段：\n')[1]).map(p=>({partId:p.partId,edits:[]}))};
  else if(prompt.includes('建立完整课堂内容提纲')){const sources=between('完整课堂转写：\n','\n这是整节课的连续一部分');raw={topics:text.map((s,i)=>({title:i?'机制与方向':'结构与功能',lectureSourceIds:sources.map(s=>s.id),allowedDetails:[s]})),sourceChecks:sources.map(s=>({sourceId:s.id,topicKeys:['topic-01','topic-02']}))};}
  else if(prompt.includes('仅合并同一课堂主题')){const topics=JSON.parse(prompt.split('\n').at(-1));raw={groups:['结构与功能','机制与方向'].map(title=>({title,topicKeys:topics.filter(t=>t.title===title).map(t=>t.key)}))};}
  else if(prompt.includes('课堂图表对齐：')){const group=between('课堂主题：\n','\n原始资料：');raw={topics:group.topics.map(t=>({key:t.key,details:[{text:t.allowedDetails[0],kind:'lecture',lectureQuotes:[{sourceId:t.lectureSourceIds[0],quote:t.allowedDetails[0]}]}]}))};}
  else if(prompt.includes('按本组完整知识单元')){const group=between('课堂知识单元：\n','\n定位证据：');raw={blocks:group.topics.map(t=>({key:t.key,title:t.title,text:'### 课堂解释\n'+t.details[0].text,kind:'机制',sourceIds:t.lectureSourceIds,evidenceQuotes:[{sourceId:t.lectureSourceIds[0],quote:t.details[0].text}],relatedKeys:[]})),summary:[]};}
  else if(prompt.includes('这是本组逐细节核对')){const group=between('本组细节：\n','\n录音：');raw={edits:[],missingBlocks:[],detailChecks:group.topics.flatMap(t=>t.details.map(d=>({id:d.id,noteQuote:d.text})))};}
  else if(prompt.includes('本组卡片：\n')){const cards=JSON.parse(prompt.split('本组卡片：\n')[1]);raw={edits:[],cardChecks:cards.map((b,index)=>({index,key:b.key,checked:true}))};}
  else if(prompt.includes('本轮独立科学风险卡片：\n')){const cards=JSON.parse(prompt.split('本轮独立科学风险卡片：\n')[1]);raw={risks:[],cardChecks:cards.map((b,index)=>({index,key:b.key,checked:true}))};}
  else if(prompt.includes('建立具体的概念'))raw={links:[]};
  else throw Error('Unhandled offline stage '+prompt.slice(-180));
  return new Response(JSON.stringify({usage:{prompt_tokens:100,completion_tokens:30},choices:[{finish_reason:'stop',message:{content:JSON.stringify(raw)}}]}));
 };});
 await page.getByRole('button',{name:'设置',exact:true}).waitFor();if(process.env.NOTE_ASSISTANT_EXPECT_VERSION)await page.locator('.build-badge').filter({hasText:process.env.NOTE_ASSISTANT_EXPECT_VERSION}).waitFor();await page.evaluate(()=>window.noteAssistant.saveSettings({apiKey:'offline-efficient-fixture',automaticText:true,automaticNotes:true,onlineVerification:false}));
 await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},file);await page.getByRole('button',{name:'导入资料',exact:true}).first().click();
 const data=()=>request('lesson.get',{lessonId:seed.lessonId});await wait(async()=>(await data()).automaticNotes?.state==='ready');
 const first=await data(),jobs=await request('cloud.list',{target:seed.lessonId}),job=jobs.find(j=>j.action==='notes');assert.equal(job.adopted,1);assert.equal(job.result.quality.workflow,'grounded_cards_v3');assert.equal(first.blocks.length,2);assert(first.materials[0].segments.every(s=>s.reviewed));assert.equal(job.result.summary.length,2);assert.equal(await page.getByRole('dialog').count(),0);
 await request('card.annotation_add',{blockId:first.blocks[0].id,text:'重生成后保留的个人批注'});
 const count=await app.evaluate(()=>globalThis.__paidFixtureCalls);await request('notes.request',{lessonId:seed.lessonId});await wait(async()=>{const all=await request('cloud.list',{target:seed.lessonId});return all.filter(j=>j.action==='notes'&&j.adopted).length===2;});
 const after=await data(),all=await request('cloud.list',{target:seed.lessonId}),latest=all.find(j=>j.action==='notes');assert.equal(await app.evaluate(()=>globalThis.__paidFixtureCalls),count);assert.equal(latest.usage.prompt_tokens,0);assert(latest.usage.reusedSourceBatches>0);assert(after.blocks.some(b=>b.annotations.some(a=>a.text==='重生成后保留的个人批注')));
 assert.deepEqual(errors,[]);await page.screenshot({path:path.join(out,'新版宽幅卡片.png')});fs.writeFileSync(path.join(out,'results.json'),JSON.stringify({packaged:true,manualSourceConfirmations:0,automaticImportToNotes:true,unchangedRegenerationNewCalls:0,annotationsPreserved:true,firstCalls:count,errors,paidCloudRequests:0},null,2));console.log('PASS packaged import, automatic notes, cross-task reuse and annotations');console.log('ARTIFACTS '+out);
 }finally{if(app){await app.evaluate(({BrowserWindow,app})=>{for(const w of BrowserWindow.getAllWindows())w.destroy();app.quit();}).catch(()=>{});await app.close().catch(()=>{});}}
})().catch(error=>{console.error(error);process.exitCode=1;});
