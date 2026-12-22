const reviewTools=require('./review-tools.cjs');
const {_electron:electron}=require('playwright');
const firstWindow=require('./electron-window.cjs');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..');
const output=path.join(root,'.test-artifacts','workflow-desktop-'+Date.now());fs.mkdirSync(output,{recursive:true});
const deck=path.join(output,'课堂课件.pptx');
execFileSync(path.join(root,'.venv/Scripts/python.exe'),['-c',`from pptx import Presentation
from pptx.util import Inches
import sys
p=Presentation()
for i,text in enumerate(['神经调节：刺激产生兴奋。','体液调节：激素参与调节。','','第四页的教师备注']):
 s=p.slides.add_slide(p.slide_layouts[6])
 if text:s.shapes.add_textbox(Inches(1),Inches(1),Inches(5),Inches(2)).text=text
 if i==3:s.notes_slide.notes_text_frame.text='老师补充说明'
p.save(sys.argv[1])`,deck]);
const audio=path.join(output,'课堂录音.MP3');fs.writeFileSync(audio,require('./audio-fixture.cjs')({vbr:true}));
const env={...process.env,NOTE_ASSISTANT_TEST_MODE:'1',NOTE_ASSISTANT_DATA_DIR:path.join(output,'library')};delete env.ELECTRON_RUN_AS_NODE;
if(process.env.NOTE_ASSISTANT_TEST_EXE)delete env.NOTE_ASSISTANT_PYTHON;
let app,page,lessonId;const checks=[],errors=[];
const check=name=>{checks.push(name);console.log('PASS '+name);};
async function request(method,params={}){return page.evaluate(({method,params})=>window.noteAssistant.request(method,params),{method,params});}
const data=()=>request('lesson.get',{lessonId});
async function wait(fn,timeout=25000){const start=Date.now();while(Date.now()-start<timeout){if(await fn())return;await new Promise(resolve=>setTimeout(resolve,100));}if(page&&!page.isClosed())console.error(await page.locator('audio').evaluateAll(list=>list.map(a=>({readyState:a.readyState,networkState:a.networkState,error:a.error&&{code:a.error.code,message:a.error.message},src:a.currentSrc,duration:a.duration}))));throw new Error('Timed out');}
async function open(){app=await electron.launch(process.env.NOTE_ASSISTANT_TEST_EXE?{executablePath:process.env.NOTE_ASSISTANT_TEST_EXE,args:[],env,timeout:60000}:{args:[root],env,timeout:60000});page=await firstWindow(app);page.setDefaultTimeout(25000);page.on('pageerror',e=>errors.push(e.message));await app.evaluate(({BrowserWindow})=>{const w=BrowserWindow.getAllWindows()[0];w.webContents.setBackgroundThrottling(false);w.show();w.focus();w.webContents.focus();});await page.getByRole('button',{name:'设置',exact:true}).waitFor();await page.evaluate(()=>window.noteAssistant.saveSettings({onlineVerification:false,automaticText:false}));}
async function close(){if(app){await app.evaluate(({BrowserWindow,app})=>{for(const w of BrowserWindow.getAllWindows())w.destroy();app.quit();}).catch(()=>{});await app.close().catch(()=>{});app=null;}}
async function importFile(file){await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async(_w,options)=>{globalThis.__importExtensions=options.filters[0].extensions;return {canceled:false,filePaths:[file]};};},file);await page.getByRole('button',{name:'导入资料',exact:true}).first().click();await page.getByRole('heading',{name:'资料校对',exact:true}).waitFor();}
async function mockCloud(holdUpload=false){await app.evaluate((_electron,hold)=>{
  globalThis.__stage='PENDING';globalThis.__calls={uploads:0,submissions:0,queries:0};
  globalThis.fetch=async(url,options={})=>{
    const response=value=>new Response(JSON.stringify(value),{status:200});
    if(url.endsWith('/chat/completions')){const body=JSON.parse(options.body),parts=JSON.parse(body.messages[1].content.split('\n待整理片段：\n')[1]);return response({usage:{prompt_tokens:500,completion_tokens:300},choices:[{finish_reason:'stop',message:{content:JSON.stringify({parts:parts.map(part=>({partId:part.partId,text:'知识点\n• '+part.text}))})}}]});}
    if(url.includes('/uploads?')){if(hold)await new Promise(resolve=>{globalThis.__releaseUpload=resolve;});return response({data:{upload_dir:'offline-workflow',oss_access_key_id:'temporary',signature:'signed',policy:'policy',x_oss_object_acl:'private',x_oss_forbid_overwrite:'true',upload_host:'https://offline-workflow.oss-cn-beijing.aliyuncs.com'}});}
    if(url.includes('offline-workflow.oss-')){globalThis.__calls.uploads++;const file=options.body.get('file');if(!file.name.endsWith('.mp3')||file.type!=='audio/mpeg')throw new Error('MP3 format was lost');return new Response('',{status:200});}
    if(url.endsWith('/transcription')){globalThis.__calls.submissions++;if(!JSON.parse(options.body).input.file_url.endsWith('.mp3'))throw new Error('Wrong recording extension');return response({output:{task_id:'persisted-mp3-task'}});}
    if(url.includes('/api/v1/tasks/')){globalThis.__calls.queries++;if(!url.endsWith('/persisted-mp3-task'))throw new Error('Task was not preserved');const status=globalThis.__stage;return response({output:{task_status:status,...(status==='SUCCEEDED'?{result:{transcription_url:'https://offline-transcript.oss-cn-beijing.aliyuncs.com/result.json'}}:{})},usage:{seconds:3}});}
    if(url.includes('offline-transcript.oss-'))return response({transcripts:[{channel_id:0,sentences:[{begin_time:0,end_time:2600,text:'MP3课堂转写：神经调节。'}]}]});
    throw new Error('Offline workflow rejects all external calls');
  };
},holdUpload);}
(async()=>{try{
  await open();await page.getByRole('button',{name:'动物生理学',exact:true}).click();await page.getByRole('button',{name:'添加课次',exact:true}).click();await page.getByLabel('课次标题',{exact:true}).fill('课堂效率测试');await page.getByLabel('所属章节',{exact:true}).fill('第一章');await page.getByRole('button',{name:'创建课次',exact:true}).click();lessonId=(await request('overview')).courses[0].lessons[0].id;
  await importFile(deck);assert.equal(await page.locator('.slide-edit textarea').count(),4);assert.equal(await page.getByLabel('选择资料页',{exact:true}).count(),0);
  const original=(await data()).materials[0];
  await page.getByRole('button',{name:'设置',exact:true}).click();await page.getByLabel('API 密钥',{exact:true}).fill('offline-workflow-fixture-key');await page.getByRole('button',{name:'保存设置',exact:true}).click();await mockCloud();
  await reviewTools(page);await page.getByRole('button',{name:'AI 初步分点整理',exact:true}).click();let organize=page.getByRole('dialog',{name:'AI 初步分点整理',exact:true});await organize.getByText('3 段文字，分 1 批整理',{exact:false}).waitFor();assert.deepEqual((await data()).materials[0].segments,original.segments);await page.screenshot({path:path.join(output,'organize-cost-preview.png')});
  await organize.getByRole('button',{name:'发送资料并开始',exact:true}).click();await organize.getByRole('button',{name:'采用分点稿，进入校对',exact:true}).waitFor();await page.screenshot({path:path.join(output,'organize-draft-preview.png')});await organize.getByRole('button',{name:'采用分点稿，进入校对',exact:true}).click();await page.getByText('已采用分点稿，请对照原文校对后确认。',{exact:true}).waitFor();
  const organized=(await data()).materials[0];assert.equal(organized.segments[0].text,'知识点\n• '+original.segments[0].text);assert.equal(organized.segments[0].original,original.segments[0].original);assert(organized.segments.every(span=>!span.reviewed));assert.equal(organized.segments[2].version,1);await page.locator('.page').evaluate(el=>el.scrollTop=0);await page.screenshot({path:path.join(output,'organize-slides-review.png')});check('未确认课件可先预览费用和分点稿，采用后保留原文、页码与待校对状态');

  await page.getByLabel('幻灯片 1 校对文字',{exact:true}).fill('修订后的神经调节：刺激产生兴奋。');await page.getByLabel('幻灯片 2 校对文字',{exact:true}).fill('修订后的体液调节：激素参与调节。');
  await page.getByRole('button',{name:'详细笔记',exact:true}).click();await wait(async()=>(await data()).materials[0].segments[1].version===3);await page.getByRole('button',{name:'资料校对',exact:true}).click();assert.equal(await page.locator('.slide-edit textarea').count(),4);
  assert.equal((await data()).materials[0].segments[0].original,original.segments[0].original);check('PPT默认整份校对，多页集中修改，切换页面前自动保存');
  await page.getByRole('button',{name:'确认整份文字页',exact:true}).click();await wait(async()=>(await data()).materials[0].segments.filter(s=>s.reviewed).length===3);assert.equal((await data()).materials[0].segments[2].reviewed,0);await page.getByText('已确认 3 页文字；另有 1 页待补充或校对。',{exact:true}).waitFor();
  assert.equal(await page.getByRole('alert').count(),0);await page.locator('.page').evaluate(el=>{el.scrollTop=0;});await page.screenshot({path:path.join(output,'slides-bulk-review.png')});check('一次确认全部文字页，空白图表页保留待补充');
  await page.getByLabel('查找课件文字',{exact:true}).fill('老师补充');assert.equal(await page.locator('.slide-edit textarea').count(),1);await page.getByLabel('跳转课件页',{exact:true}).selectOption(original.segments[2].id);await page.getByLabel('幻灯片 3 校对文字',{exact:true}).fill('人工补充图表文字');await page.getByRole('button',{name:'确认整份文字页',exact:true}).click();await wait(async()=>(await data()).materials[0].status==='confirmed');
  await page.getByRole('button',{name:'逐页校对',exact:true}).click();await page.getByLabel('选择资料页',{exact:true}).selectOption(original.segments[2].id);await wait(async()=>await page.getByLabel('校对文字',{exact:true}).inputValue()==='人工补充图表文字');assert.deepEqual((await data()).materials[0].segments.map(s=>s.id),original.segments.map(s=>s.id));check('课件文字查找、跳页与逐页模式保持页级出处');
  await importFile(audio);assert((await app.evaluate(()=>globalThis.__importExtensions)).includes('mp3'));await wait(async()=>page.locator('audio').evaluate(el=>el.readyState>0&&Number.isFinite(el.duration)&&el.duration>0));const duration=await page.locator('audio').evaluate(el=>el.duration);assert(duration>2&&duration<4);assert.equal((await data()).materials[1].kind,'audio');
  await page.getByRole('button',{name:'设置',exact:true}).click();await page.getByLabel('API 密钥',{exact:true}).fill('offline-workflow-fixture-key');await page.getByRole('button',{name:'保存设置',exact:true}).click();await mockCloud(true);
  await reviewTools(page);await page.getByRole('button',{name:'重新转写录音',exact:true}).click();await page.getByRole('button',{name:'发送资料并开始',exact:true}).waitFor();await page.getByRole('button',{name:'发送资料并开始',exact:true}).click();let dialog=page.getByRole('dialog',{name:'录音转写',exact:true});await dialog.getByRole('progressbar',{name:'录音处理阶段'}).waitFor();assert.equal(await dialog.getByRole('progressbar').getAttribute('aria-valuenow'),'0');check('MP3可导入和本机播放，并进入带时长预算预览的转写流程');
  await wait(()=>app.evaluate(()=>typeof globalThis.__releaseUpload==='function'));await app.evaluate(()=>globalThis.__releaseUpload());await dialog.getByText('任务正在云端排队',{exact:true}).waitFor();assert.equal(await dialog.getByRole('progressbar').getAttribute('aria-valuenow'),'2');await page.screenshot({path:path.join(output,'audio-progress-dialog.png')});await dialog.getByRole('button',{name:'关闭',exact:true}).click();
  await page.getByText('任务正在云端排队',{exact:true}).waitFor();await app.evaluate(()=>globalThis.__stage='RUNNING');await page.getByText('百炼正在转写录音',{exact:true}).waitFor();await page.getByLabel('进行中的 AI 任务').getByRole('button',{name:'查看任务',exact:true}).click();await dialog.getByText('上次查询',{exact:false}).waitFor();await page.screenshot({path:path.join(output,'audio-progress-page.png')});await dialog.getByRole('button',{name:'关闭',exact:true}).click();check('底部紧凑进度显示阶段与等待时间，详细任务保留上次查询时间');
  await app.evaluate(()=>globalThis.__stage='UNKNOWN');await wait(async()=>(await request('cloud.list'))[0].canResume);const paused=(await request('cloud.list'))[0];assert.equal(paused.progress.stage,'transcribe');assert(!('task_id' in paused));await close();await open();await page.getByRole('button',{name:'资料校对',exact:true}).click();await page.getByLabel('选择校对资料',{exact:true}).selectOption((await data()).materials[1].id);await mockCloud();await app.evaluate(()=>globalThis.__stage='SUCCEEDED');await page.getByRole('button',{name:'查看转写任务',exact:true}).click();dialog=page.getByRole('dialog',{name:'录音转写',exact:true});await dialog.getByRole('button',{name:'继续查询',exact:true}).click();await dialog.getByRole('button',{name:'采用结果，进入校对',exact:true}).waitFor();assert.equal(await dialog.getByRole('progressbar').getAttribute('aria-valuenow'),'4');const calls=await app.evaluate(()=>globalThis.__calls);assert.equal(calls.uploads,0);assert.equal(calls.submissions,0);assert.equal(calls.queries,1);await page.screenshot({path:path.join(output,'audio-progress-complete.png')});await dialog.getByRole('button',{name:'采用结果，进入校对',exact:true}).click();
  const asrSpan=(await data()).materials[1].segments[0];await reviewTools(page);await page.getByRole('button',{name:'AI 初步分点整理',exact:true}).click();organize=page.getByRole('dialog',{name:'AI 初步分点整理',exact:true});await organize.getByRole('button',{name:'发送资料并开始',exact:true}).click();await organize.getByRole('button',{name:'采用分点稿，进入校对',exact:true}).click();await page.getByText('已采用分点稿，请对照原文校对后确认。',{exact:true}).waitFor();const preparedSpan=(await data()).materials[1].segments[0];assert.equal(preparedSpan.id,asrSpan.id);assert.equal(preparedSpan.page,asrSpan.page);assert.equal(preparedSpan.original,asrSpan.original);assert.equal(preparedSpan.reviewed,0);assert.equal(await page.getByLabel('校对文字',{exact:true}).inputValue(),'知识点\n• '+asrSpan.text);check('录音转写采用后可分点整理，时间片段和转写原文保持可核对');
  await page.getByRole('button',{name:'保存并确认校对',exact:true}).click();await wait(async()=>(await data()).materials[1].status==='confirmed');check('进度记录重启后保留，继续查询使用原任务，不重复上传或付费提交');
  assert.deepEqual(errors,[]);check('批量课件与MP3转写流程无页面脚本错误');
  fs.writeFileSync(path.join(output,'result.json'),JSON.stringify({passed:checks.length,checks,errors,offline:true,packaged:Boolean(process.env.NOTE_ASSISTANT_TEST_EXE)},null,2));console.log('ARTIFACTS '+output);
}catch(error){console.error(error.stack);if(page&&!page.isClosed())await page.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});fs.writeFileSync(path.join(output,'failure.json'),JSON.stringify({checks,errors,error:String(error)},null,2));process.exitCode=1;}finally{await close();}})();
