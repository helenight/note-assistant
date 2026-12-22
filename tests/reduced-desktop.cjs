// Real packaged Electron + bundled worker + automatic queue, all cloud responses
// supplied locally. Never uses the user's data directory or provider key.
const {_electron:electron}=require('playwright'),firstWindow=require('./electron-window.cjs');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),out=path.join(root,'.test-artifacts','reduced-desktop-'+Date.now()),library=path.join(out,'library');fs.mkdirSync(out,{recursive:true});
const version=require('../package.json').version,flash1017=process.env.NOTE_ASSISTANT_TEST_FLASH_1017==='1';
const file=path.join(out,'课堂转写.txt');fs.writeFileSync(file,'课堂解释结构与功能的联系。课堂解释机制的方向和步骤。\n'.repeat(120));
const seed=JSON.parse(execFileSync(path.join(root,'.venv/Scripts/python.exe'),['-c','import json,sys;from pathlib import Path;from worker.main import Store\ns=Store(Path(sys.argv[1]));c=s.create_course("B方案离线验证");l=s.create_lesson(c["id"],"自动知识卡片");print(json.dumps(dict(courseId=c["id"],lessonId=l["id"])));s.db.close()',library],{encoding:'utf8',cwd:root}));
const env={...process.env,NOTE_ASSISTANT_TEST_MODE:'1',NOTE_ASSISTANT_DATA_DIR:library,NOTE_ASSISTANT_PAUSE_AUTOMATION:'1'};delete env.ELECTRON_RUN_AS_NODE;
let app,page,child;const errors=[],request=(method,params={})=>page.evaluate(({method,params})=>window.noteAssistant.request(method,params),{method,params});
const wait=async fn=>{const end=Date.now()+60000;while(Date.now()<end){if(await fn())return;await new Promise(r=>setTimeout(r,100));}throw Error('Offline desktop timed out');};
(async()=>{try{
 app=await electron.launch({executablePath:process.env.NOTE_ASSISTANT_TEST_EXE||path.join(root,'release','v'+version,'win-unpacked/学习笔记助手.exe'),args:[],env,timeout:60000});child=app.process();page=await firstWindow(app);page.on('pageerror',e=>errors.push(e.message));
 await app.evaluate(({BrowserWindow})=>{
  const w=BrowserWindow.getAllWindows()[0];w.webContents.setBackgroundThrottling(false);w.hide();globalThis.__fixtureCalls=0;globalThis.__unexpectedNetwork=[];
  globalThis.fetch=async(url,options)=>{
   if(!String(url).endsWith('/chat/completions')){globalThis.__unexpectedNetwork.push(String(url));throw Error('All external requests disabled by offline fixture');}
   globalThis.__fixtureCalls++;const body=JSON.parse(options.body);if(process.env.NOTE_ASSISTANT_TEST_FLASH_1017==='1'&&body.model==='deepseek-v4.1-flash-1017'){if(body.enable_thinking!==false||body.thinking_budget!==undefined||body.response_format?.type!=='json_object')throw Error('Invalid Flash request protocol');}const prompt=body.messages.map(m=>m.content).join('\n'),last=()=>{const p=JSON.parse(prompt.split('\n').at(-1));if(p.v===1){const sources=new Map(p.sources);p.spans=p.spans.map(([id,sourceId,text])=>({id,sourceId,role:sources.get(sourceId),text:p.texts[text]}));}return p;};let raw;
   const statements=['课堂解释结构与功能的联系。','课堂解释机制的方向和步骤。'];
   if(prompt.includes('待校对片段：\n'))raw={parts:JSON.parse(prompt.split('待校对片段：\n')[1]).map(p=>({partId:p.partId,edits:[]}))};
   else if(prompt.includes('建立完整课堂内容提纲')){const sources=JSON.parse(prompt.split('完整课堂转写：\n')[1].split('\n这是整节课')[0]);raw={topics:statements.map((s,i)=>({title:i?'机制与方向':'结构与功能',lectureSourceIds:sources.map(s=>s.id),allowedDetails:[s]}))};}
   else if(prompt.includes('仅合并同一课堂主题')){const topics=last();raw={groups:['结构与功能','机制与方向'].map(title=>({title,topicKeys:topics.filter(t=>t.title===title).map(t=>t.key)}))};}
   else if(prompt.includes('建立有出处的课堂事实')){const p=last();raw={units:p.units.map(u=>({key:u.key,facts:[{text:u.outline[0],kind:'lecture',spanIds:[p.spans.find(s=>s.role==='lecture'&&s.text.includes(u.outline[0])).id]}],visualSourceIds:[]}))};}
   else if(prompt.includes('生成证据知识卡片')){const p=last();raw={blocks:p.units.map(u=>({key:u.key,title:u.title,kind:'机制',text:'### 课堂解释\n'+u.facts.map(f=>f.text).join('\n'),factSpans:[]}))};}
   else if(prompt.includes('独立反向覆盖核查')){const p=last();raw={cards:p.cards.map(b=>{const u=p.units.find(u=>u.key===b.key);return{key:b.key,checked:true,scopeChecked:true,referenceOnlyAdditions:[],factChecks:u.facts.map(f=>({id:f.id,covered:true,quote:f.text})),sourceChecks:u.sourceSpanIds.map(spanId=>({spanId,checked:true}))};})};}
   else if(prompt.includes('本轮独立科学风险卡片：\n')){const cards=JSON.parse(prompt.split('本轮独立科学风险卡片：\n')[1]);raw={risks:[],cardChecks:cards.map((b,index)=>({key:b.key,index,checked:true}))};}
   else if(prompt.includes('每卡最多4项')){const p=last();raw={links:p.length>1?[{from:p[0].key,to:p[1].key}]:[]};}
   else throw Error('Unrecognized offline fixture stage '+prompt.slice(-180));
   return new Response(JSON.stringify({usage:{prompt_tokens:100,completion_tokens:30},choices:[{finish_reason:'stop',message:{content:JSON.stringify(raw)}}]}));
  };
  process.env.NOTE_ASSISTANT_PAUSE_AUTOMATION='0';
 });
 await page.getByRole('button',{name:'设置',exact:true}).waitFor();await page.locator('.build-badge').filter({hasText:version}).waitFor();
 await page.evaluate(flash=>window.noteAssistant.saveSettings({apiKey:'offline-b-fixture-no-real-key',automaticText:true,automaticNotes:true,onlineVerification:false,...(flash?{notesModel:'deepseek-v4.1-flash-1017',figureModel:'deepseek-v4.1-flash-1017'}:{})}),flash1017);
 await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},file);await page.getByRole('button',{name:'导入资料',exact:true}).first().click();
 const data=()=>request('lesson.get',{lessonId:seed.lessonId});await wait(async()=>(await data()).automaticNotes?.state==='ready');
 const first=await data(),jobs=await request('cloud.list',{target:seed.lessonId}),job=jobs.find(j=>j.action==='notes');
 assert.equal(job.adopted,1);assert.equal(job.result.quality.workflow,'evidence_cards_v4');assert.equal(job.result.quality.unitTransportVersion,1);assert.equal(job.result.quality.outputIncomplete,false);assert.equal(first.blocks.length,2);assert(first.materials[0].segments.every(s=>s.reviewed));assert.equal(job.result.summary.length,2);assert.equal(await page.getByRole('dialog').count(),0);
 const [one,two]=first.blocks;assert(one.links.some(l=>l.targetId===two.id));
 await request('card.annotation_add',{blockId:one.id,text:'增量更新时保留的个人批注'});await request('card.link_remove',{blockId:one.id,targetId:two.id});
 const count=await app.evaluate(()=>globalThis.__fixtureCalls);await request('notes.request',{lessonId:seed.lessonId});
 await wait(async()=>{const all=await request('cloud.list',{target:seed.lessonId});return all.filter(j=>j.action==='notes'&&j.adopted).length===2;});
 const after=await data(),all=await request('cloud.list',{target:seed.lessonId}),latest=all.find(j=>j.action==='notes');
 assert.equal(await app.evaluate(()=>globalThis.__fixtureCalls),count);assert.equal(latest.usage.prompt_tokens,0);assert.equal(latest.result.quality.incremental.reusedUnits,2);assert.deepEqual(after.blocks.map(b=>b.id),first.blocks.map(b=>b.id));
 assert(after.blocks[0].annotations.some(a=>a.text==='增量更新时保留的个人批注'));assert.equal(after.blocks[0].links.length,0);assert.equal(after.blocks[1].links.length,0);
 assert.deepEqual(errors,[]);assert.deepEqual(await app.evaluate(()=>globalThis.__unexpectedNetwork),[]);
 await page.getByRole('button',{name:'详细笔记',exact:true}).click();await page.getByText('结构与功能',{exact:true}).first().waitFor();
 if(flash1017)assert(jobs.some(j=>j.model==='deepseek-v4.1-flash-1017'));
 const result={packaged:true,version,flash1017,manualSourceConfirmations:0,automaticImportToNotes:true,workflow:job.result.quality.workflow,unchangedRegenerationNewRequests:0,annotationsPreserved:true,stableCardIds:true,deletedLinksStayDeleted:true,firstFixtureRequests:count,errors,paidCloudRequests:0,modelSemanticQualityValidated:false,library};
 const png=await Promise.race([app.evaluate(async({BrowserWindow})=>(await BrowserWindow.getAllWindows()[0].capturePage(undefined,{stayHidden:false,stayAwake:true})).toPNG().toString('base64')).catch(()=>null),new Promise(r=>setTimeout(()=>r(null),6000))]);
 if(png){fs.writeFileSync(path.join(out,'B方案离线知识卡片.png'),Buffer.from(png,'base64'));result.screenshot='B方案离线知识卡片.png';}else result.screenshot='hidden-window-capture-unavailable';
 fs.writeFileSync(path.join(out,'results.json'),JSON.stringify(result,null,2));console.log('PASS '+JSON.stringify(result));console.log('ARTIFACTS '+out);
 }catch(error){if(page)await page.screenshot({path:path.join(out,'failure.png')}).catch(()=>{});throw error;}
 finally{if(app){await Promise.race([app.close().catch(()=>{}),new Promise(r=>setTimeout(r,4000))]);if(child&&child.exitCode===null&&!child.killed)child.kill();}}
})().catch(error=>{console.error(error);process.exitCode=1;});

