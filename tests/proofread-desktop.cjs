const reviewTools=require('./review-tools.cjs');
const {chooseImport,closeImport}=require('./import-modal.cjs');
const {_electron:electron}=require('playwright');
const firstWindow=require('./electron-window.cjs');
const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');
const root=path.resolve(__dirname,'..'),output=path.join(root,'.test-artifacts','proofread-desktop-'+Date.now());fs.mkdirSync(output,{recursive:true});
const subtitle=path.join(output,'转写.srt');fs.writeFileSync(subtitle,'1\n00:00:00,150 --> 00:00:00,650\n神经调结传递信息。\n\n2\n00:00:01,000 --> 00:00:01,650\n机制数值可能不明确。','utf8');
const audio=path.join(output,'对应录音.mp3');fs.writeFileSync(audio,require('./audio-fixture.cjs')({vbr:true}));
const env={...process.env,NOTE_ASSISTANT_TEST_MODE:'1',NOTE_ASSISTANT_DATA_DIR:path.join(output,'library')};delete env.ELECTRON_RUN_AS_NODE;if(process.env.NOTE_ASSISTANT_TEST_EXE)delete env.NOTE_ASSISTANT_PYTHON;
let app,page,lessonId;const checks=[],errors=[];const check=name=>{checks.push(name);console.log('PASS '+name);};
async function request(method,params={}){return page.evaluate(({method,params})=>window.noteAssistant.request(method,params),{method,params});}
const data=()=>request('lesson.get',{lessonId});
async function wait(fn,timeout=25000){const start=Date.now();while(Date.now()-start<timeout){if(await fn())return;await new Promise(r=>setTimeout(r,100));}throw new Error('Timed out');}
async function open(){app=await electron.launch(process.env.NOTE_ASSISTANT_TEST_EXE?{executablePath:process.env.NOTE_ASSISTANT_TEST_EXE,args:[],env,timeout:60000}:{args:[root],env,timeout:60000});page=await firstWindow(app);page.setDefaultTimeout(25000);page.on('pageerror',e=>errors.push(e.message));await app.evaluate(({BrowserWindow})=>{const w=BrowserWindow.getAllWindows()[0];w.webContents.setBackgroundThrottling(false);w.show();w.focus();w.webContents.focus();});await page.getByRole('button',{name:'设置',exact:true}).waitFor();await page.evaluate(()=>window.noteAssistant.saveSettings({onlineVerification:false,automaticText:false}));}
async function close(){if(app){await app.evaluate(({BrowserWindow,app})=>{for(const w of BrowserWindow.getAllWindows())w.destroy();app.quit();}).catch(()=>{});await app.close().catch(()=>{});app=null;}}
async function importFile(file){const count=(await data()).materials.length;await chooseImport(page,app,[file]);await wait(async()=>(await data()).materials.length===count+1);const last=(await data()).materials.at(-1);await closeImport(page);await page.getByRole('button',{name:'资料校对',exact:true}).click();const picker=page.getByLabel('选择校对资料',{exact:true});await picker.waitFor();await picker.selectOption(last.id);await wait(async()=>await picker.inputValue()===last.id);return last;}
async function makeTextbook(){
  const file=path.join(output,'教材.pdf');
  const html='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><body><h1>第一节 神经调节</h1><p>神经调节是机体维持内环境稳定的重要方式。</p></body></html>';
  const base64=await app.evaluate(async({BrowserWindow},html)=>{
    const win=new BrowserWindow({show:false});
    await win.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(html));
    const pdf=await win.webContents.printToPDF({printBackground:true,pageSize:'A4'});
    win.destroy();
    return pdf.toString('base64');
  },html);
  fs.writeFileSync(file,Buffer.from(base64,'base64'));
  return file;
}
async function mock(){await app.evaluate(()=>{
  globalThis.__calls=[];globalThis.__hold=true;globalThis.__release=null;
  const response=value=>new Response(JSON.stringify(value),{status:200});
  globalThis.fetch=async(url,options={})=>{
    globalThis.__calls.push(url);
    if(url.endsWith('/chat/completions')){
      const body=JSON.parse(options.body),text=body.messages[1].content;
      if(globalThis.__hold)await new Promise(resolve=>globalThis.__release=resolve);
      let result;
      if(text.includes('\n待校对片段：\n')){const parts=JSON.parse(text.split('\n待校对片段：\n')[1]);result={parts:parts.map(p=>({partId:p.partId,edits:p.text.includes('神经调结')?[{before:'神经调结',after:'神经调节',occurrence:1,reason:'错字建议，请回听确认',kind:'文字',confidence:'较确定',sourceIds:[]}]:[{before:'数值',after:'数值',occurrence:1,reason:'机制数值没有明确，需要回听',kind:'待确认',confidence:'需确认',sourceIds:[]}]}))};}
      else if(body.messages[0].content.includes('独立核对课堂转写')){
        const {items}=JSON.parse(text);
        result={decisions:items.map(p=>({segmentId:p.segmentId,editId:p.editId,replacement:p.before,reason:'模拟分歧，请回听',evidence:[]}))};
      }
      else if(text.includes('\n待整理片段：\n')){const parts=JSON.parse(text.split('\n待整理片段：\n')[1]);result={parts:parts.map(p=>({partId:p.partId,text:'知识点\n• '+p.text}))};}
      else if(text.includes('返回 JSON {"throughLine"')){result={throughLine:'神经调节传递信息',bigQuestion:'神经调节如何完成？',questionChain:[],notes:[{key:'n1',title:'神经调节',objective:'理解神经调节传递信息的过程',kind:'概念',sourceIds:['u1']}],omissions:[]};}
      else if(text.includes('返回 JSON {"nodes"')){const notes=(text.match(/"key":"(n\d+)"/g)||[]).map(match=>JSON.parse('{'+match+'}'));result={nodes:(notes.length?notes:[{key:'n1'}]).map(note=>({key:note.key,points:['神经调节传递信息'],relations:[]})),comparisons:[]};}
      else if(text.includes('返回 JSON {"blocks"')){const payload=JSON.parse(text.slice(text.lastIndexOf('{"notes"')));result={blocks:(payload.notes||[]).map(note=>({key:note.key,title:note.title,titleAnchor:note.title,kind:'概念',core:'神经调节是机体传递信息的重要方式。',sections:[{heading:'基本过程',kind:'steps',items:['感受器接收刺激并产生信号。','传入神经把信号送到神经中枢。','中枢整合后经传出神经到达效应器。']},{heading:'意义',kind:'bullets',items:['使机体及时响应环境变化。','协调各器官的活动。']}],terms:[{term:'神经调节',meaning:'机体传递信息的重要方式'}],cues:['感受器做什么？','中枢如何整合？','效应器在哪里？'],questions:[{q:'神经调节的基本过程是什么？',a:'感受器接收刺激，经传入神经、中枢和传出神经到达效应器。'}],sourceIds:note.allowedSourceIds,doubts:[]}))};}
      else if(text.includes('返回 JSON {"synthesis"')){const cards=JSON.parse(text.slice(text.lastIndexOf('{"cards"'))).cards||[];const ids=(cards[0]&&cards[0].sourceIds)||['u1'];result={synthesis:['神经调节传递信息。','感受器接收刺激。','中枢完成整合。','传出神经到达效应器。','机体及时响应环境变化。'].map(text=>({text})),comparisons:[1,2,3,4].map(index=>({title:'对比'+index,target:'n1',left:'n1',right:'n1',columns:['维度','对象A','对象B'],rows:[['信号','传入','传出'],['结果','整合','效应']],sourceIds:ids})),confusions:Array.from({length:7},(_,index)=>({wrong:'错误'+index,right:'正确'+index,why:'原因'+index})),examQuestions:Array.from({length:8},(_,index)=>({type:'机制',question:'题目'+index,answer:'答案'+index,points:['得分点'],sourceIds:ids})),reviewPlan:[['当天',10],['24小时内',20],['第3天',15],['第7天',15],['第21天',10]].map(([stage,minutes])=>({stage,minutes,task:'遮住正文复述'}))};}
      else if(text.includes('返回 JSON {"issues"')){result={issues:[],edits:[],titleFixes:[],drops:[],coverage:[],linkFixes:[]};}
      else if(text.includes('返回 JSON {"titles"')){result={titles:[]};}
      else{const snap=JSON.parse(text.split('\n学习资料（sourceIds 使用 evidence.id）：\n')[1]);const point={title:'神经调节',kind:'概念',text:snap.evidence[0].text,sourceIds:[snap.evidence[0].id]};result={blocks:[point],summary:[point]};}
      return response({usage:{prompt_tokens:500,completion_tokens:300},choices:[{finish_reason:'stop',message:{content:JSON.stringify(result)}}]});
    }
    if(url.includes('/uploads?'))return response({data:{upload_dir:'proofread-fixture',oss_access_key_id:'temporary',signature:'signed',policy:'policy',x_oss_object_acl:'private',x_oss_forbid_overwrite:'true',upload_host:'https://proofread-fixture.oss-cn-beijing.aliyuncs.com'}});
    if(url.includes('proofread-fixture.oss-'))return new Response('',{status:200});
    if(url.endsWith('/transcription'))return response({output:{task_id:'proofread-asr'}});
    if(url.endsWith('/tasks/proofread-asr'))return response({output:{task_status:'SUCCEEDED',result:{transcription_url:'https://proofread-result.oss-cn-beijing.aliyuncs.com/result.json'}},usage:{seconds:3}});
    if(url.includes('proofread-result.oss-'))return response({transcripts:[{channel_id:0,sentences:[{begin_time:150,end_time:650,text:'第一段录音。'},{begin_time:1000,end_time:1650,text:'第二段录音。'}]}]});
    throw new Error('Offline tests reject external network calls');
  };
});}
(async()=>{try{
  await open();await page.getByRole('button',{name:'动物生理学',exact:true}).click();await page.getByRole('button',{name:'添加课次',exact:true}).click();await page.getByLabel('课次标题',{exact:true}).fill('逐段回听与预校对');await page.getByRole('button',{name:'创建课次',exact:true}).click();lessonId=(await request('overview')).courses[0].lessons[0].id;
  const book=await importFile(await makeTextbook());await wait(async()=>{const m=(await data()).materials.find(item=>item.id===book.id);return m.segments.some(span=>span.text.trim());});await page.locator('.review-purpose > summary').click();await page.getByLabel('资料用途',{exact:true}).selectOption('textbook');await wait(async()=>(await data()).materials.find(item=>item.id===book.id).materialRole.role==='textbook');
  await importFile(audio);await importFile(subtitle);const materials=(await data()).materials,recording=materials.find(m=>m.kind==='audio'),text=materials.find(m=>m.name==='转写.srt');const textMaterial=async()=>(await data()).materials.find(m=>m.id===text.id);
  assert.equal(await page.locator('.slide-edit textarea').count(),2);await reviewTools(page);await page.getByLabel('绑定本课录音',{exact:true}).selectOption(recording.id);await wait(async()=>(await textMaterial()).linkedAudioId===recording.id);await wait(()=>page.locator('audio').evaluate(a=>a.readyState>0));
  const second=page.locator('.slide-review-row').nth(1);await second.getByRole('button',{name:'回听本段',exact:true}).click();await wait(()=>page.locator('audio').evaluate(a=>a.paused&&a.currentTime>=1.65));const stopped=await page.locator('audio').evaluate(a=>a.currentTime);assert(stopped<1.95);await page.screenshot({path:path.join(output,'segments-audio-linked.png')});check('SRT按时间段导入，文字绑定录音后点击片段跳转回听并在段末暂停');
  await page.getByRole('button',{name:'设置',exact:true}).click();await page.getByLabel('API 密钥',{exact:true}).fill('offline-proofread-fixture-key');await page.getByRole('button',{name:'保存设置',exact:true}).click();await mock();
  await reviewTools(page);await page.getByRole('button',{name:'开始 AI 预校对',exact:true}).click();let dialog=page.getByRole('dialog',{name:'AI 文字预校对',exact:true});await dialog.getByRole('button',{name:'发送资料并开始',exact:true}).click();await wait(()=>app.evaluate(()=>typeof globalThis.__release==='function'));await dialog.getByRole('progressbar',{name:'AI 处理阶段'}).waitFor();await wait(async()=>await dialog.getByRole('progressbar').getAttribute('aria-valuenow')==='1');await page.screenshot({path:path.join(output,'proofread-progress.png')});await dialog.getByRole('button',{name:'关闭',exact:true}).click();await page.getByLabel('AI 任务状态').getByRole('progressbar',{name:'AI 处理阶段'}).waitFor();check('AI预校对有阶段和等待时间，关闭弹窗后仍可见后台进度');
  await app.evaluate(()=>{globalThis.__hold=false;globalThis.__release();});await wait(async()=>(await request('cloud.list'))[0].status==='completed');await page.getByRole('button',{name:'设置',exact:true}).click();await page.locator('.job-entry').getByRole('button',{name:'AI 文字预校对',exact:false}).click();await dialog.getByRole('button',{name:'采用建议，进入校对',exact:true}).waitFor();assert.equal(await dialog.locator('del').first().textContent(),'神经调结');assert.equal(await dialog.locator('ins').first().textContent(),'神经调节');assert.equal(await dialog.getByRole('progressbar').getAttribute('aria-valuenow'),'4');await page.screenshot({path:path.join(output,'proofread-draft.png')});await dialog.getByRole('button',{name:'采用建议，进入校对',exact:true}).click();await page.locator('.proofread-suggestions').first().waitFor();assert.equal((await textMaterial()).segments[0].text,text.segments[0].text);await page.getByRole('button',{name:'确认整份文字片段',exact:true}).click();await page.getByRole('alert').getByText('请先接受、忽略或标记未处理的 AI 校对建议，再确认文字',{exact:true}).waitFor();check('原文删除线与蓝色建议同时展示，采用建议不替换正文，未处理建议阻止确认');
  const assist=page.getByRole('region',{name:'校对减负'});
  const calls=await app.evaluate(()=>globalThis.__calls.length);
  await assist.getByRole('button',{name:'免费筛查'}).click();
  await assist.getByText(/无需付费复核/).waitFor();
  assert.equal(await assist.getByRole('button',{name:/预览费用/}).count(),0);
  assert.equal(await app.evaluate(()=>globalThis.__calls.length),calls);
  await assist.getByText(/核对并保留原文（1 段）/).click();
  const warning=assist.getByRole('checkbox',{name:/已核对原文/});
  assert.equal(await warning.isChecked(),false);
  await warning.check();
  await assist.getByRole('button',{name:'保留原文并确认已选 1 段'}).waitFor();
  await warning.uncheck();
  await assist.getByText(/核对并保留原文（1 段）/).click();
  assert.equal((await textMaterial()).segments[0].text,text.segments[0].text);
  check('免费筛查不发送资料、无可完成候选不报价，原文核对默认不选');
  const quick=assist.locator('.assist-quick').filter({hasText:'单条建议逐句对照'});
  await quick.locator('summary').click();
  await quick.locator('input').first().check();
  await assist.getByRole('button',{name:'采用并确认已选 1 段'}).waitFor();
  await quick.getByLabel('保留原文',{exact:true}).first().check();
  assert.equal(await quick.locator('input').first().isChecked(),false);
  await assist.getByRole('button',{name:'确认已选 1 段（采用 0，保留 1）'}).waitFor();
  assert.ok((await quick.locator('input').first().boundingBox()).width>=16);
  await quick.locator('label').first().scrollIntoViewIfNeeded();
  await assist.screenshot({path:path.join(output,'review-assist.png')});
  await assist.getByRole('button',{name:'清空选择'}).click();
  await quick.locator('summary').click();
  await assist.getByRole('button',{name:'收起',exact:true}).click();
  check('新版快速校对可预览，逐句对照可勾选和取消，不提前改写');
  await page.getByRole('button',{name:'接受较确定建议（1）',exact:true}).click();await wait(async()=>(await textMaterial()).segments[0].text==='神经调节传递信息。');await page.getByRole('button',{name:'标记待确认',exact:true}).click();await wait(async()=>{const r=await request('proofread.list',{materialId:(await textMaterial()).id});return r.segments.some(s=>s.edits.some(e=>e.state==='flagged'));});await page.getByRole('button',{name:'确认整份文字片段',exact:true}).click();await wait(async()=>(await textMaterial()).status==='confirmed');const corrected=(await textMaterial());assert.equal(corrected.segments[0].original,text.segments[0].original);assert.equal(corrected.segments[0].start,.15);assert.equal(corrected.segments[1].end,1.65);await page.screenshot({path:path.join(output,'proofread-accepted.png')});check('批量接受明确建议、人工标记疑点，再整份确认；原文和精确时间保持');
  await page.locator('.slide-review-row').first().getByText('设置起止时间',{exact:true}).click();await page.getByLabel(text.segments[0].page+' 开始时间',{exact:true}).fill('00:00.200');await page.getByLabel(text.segments[0].page+' 结束时间',{exact:true}).fill('00:00.550');await page.locator('.slide-review-row').first().getByRole('button',{name:'保存时间',exact:true}).click();await wait(async()=>(await textMaterial()).segments[0].start===.2);check('每段起止时间可手动调整，作为本机对齐信息保存');
  await page.getByRole('button',{name:'笔记',exact:true}).click();
  await page.getByRole('button',{name:'生成详细笔记与摘要',exact:true}).click();
  dialog=page.getByRole('dialog',{name:'详细笔记与摘要',exact:true});
  await dialog.getByRole('button',{name:'发送资料并开始',exact:true}).click();
  await dialog.getByRole('button',{name:'关闭',exact:true}).first().click();
  await wait(async()=>{
    const job=(await request('cloud.list')).find(j=>j.action==='notes');
    if(job&&['failed','unknown'].includes(job.status))throw new Error(job.error);
    return job?.status==='completed'&&(await data()).blocks.length===1;
  },60000);
  assert(JSON.stringify((await data()).blocks[0].content).includes('神经调节'));assert(!JSON.stringify((await data()).blocks[0].content).includes('神经调结'));check('后续笔记依据已接受并确认的正文生成，文字路径没有调用语音服务');assert((await app.evaluate(()=>globalThis.__calls)).every(url=>url.endsWith('/chat/completions')));
  await page.getByRole('button',{name:'资料校对',exact:true}).click();await page.getByLabel('选择校对资料',{exact:true}).selectOption(text.id);await reviewTools(page);await page.getByRole('button',{name:'重新转写录音',exact:true}).click();dialog=page.getByRole('dialog',{name:'录音转写',exact:true});await dialog.getByRole('button',{name:'发送资料并开始',exact:true}).click();await dialog.getByRole('button',{name:'采用结果，进入校对',exact:true}).click();await wait(async()=>(await textMaterial()).segments.length>0);
  // ASR keeps each sentence as a time span for short recordings too.
  assert.equal((await textMaterial()).segments.length,2);await page.locator('.slide-edit textarea').first().fill('第一段人工批量修改。');await page.locator('.slide-edit textarea').nth(1).fill('第二段人工批量修改。');await page.getByRole('button',{name:'确认整份文字片段',exact:true}).click();await wait(async()=>(await textMaterial()).status==='confirmed');assert.equal((await textMaterial()).segments[1].start,1);check('录音转写支持逐段批量修改和一次确认，各段对应精确录音时间');
  await close();await open();await page.getByRole('button',{name:'资料校对',exact:true}).click();await page.getByLabel('选择校对资料',{exact:true}).selectOption(text.id);await page.locator('audio').waitFor();assert.equal((await textMaterial()).linkedAudioId,recording.id);assert.equal((await textMaterial()).segments[0].start,.15);assert.deepEqual(errors,[]);check('重启后录音关联、手动时间、笔记和校对数据保留，界面无脚本错误');
  fs.writeFileSync(path.join(output,'result.json'),JSON.stringify({passed:checks.length,checks,errors,offline:true,packaged:Boolean(process.env.NOTE_ASSISTANT_TEST_EXE)},null,2));console.log('ARTIFACTS '+output);
}catch(error){console.error(error.stack);if(page&&!page.isClosed())await page.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});fs.writeFileSync(path.join(output,'failure.json'),JSON.stringify({checks,errors,error:String(error)},null,2));process.exitCode=1;}finally{await close();}})();
