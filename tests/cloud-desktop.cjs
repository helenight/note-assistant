const reviewTools=require('./review-tools.cjs');
const {_electron:electron}=require('playwright');
const firstWindow=require('./electron-window.cjs');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..');
const output=path.join(root,'.test-artifacts','cloud-desktop-'+Date.now());fs.mkdirSync(output,{recursive:true});
const original=path.join(output,'课堂转写.txt');fs.writeFileSync(original,'老师讲解神经调节：刺激产生兴奋，传递信息。', 'utf8');
const photo=path.join(output,'课本.png');
execFileSync(path.join(root,'.venv','Scripts','python.exe'),['-c','from PIL import Image; import sys; Image.new("RGB", (640,480), "white").save(sys.argv[1])',photo]);
const audio=path.join(output,'课堂录音.m4a');
const mvhd=Buffer.alloc(28);mvhd.writeUInt32BE(28,0);mvhd.write('mvhd',4);mvhd.writeUInt32BE(1000,20);mvhd.writeUInt32BE(90000,24);
const moov=Buffer.alloc(8);moov.writeUInt32BE(36,0);moov.write('moov',4);fs.writeFileSync(audio,Buffer.concat([moov,mvhd]));
const env={...process.env,NOTE_ASSISTANT_TEST_MODE:'1',NOTE_ASSISTANT_DATA_DIR:path.join(output,'library')};delete env.ELECTRON_RUN_AS_NODE;
const checks=[],errors=[];let app,page;
const check=name=>{checks.push(name);console.log('PASS '+name);};
async function request(method,params={}){return page.evaluate(({method,params})=>window.noteAssistant.request(method,params),{method,params});}
async function data(){const course=(await request('overview')).courses[0];return request('lesson.get',{lessonId:course.lessons[0].id});}
async function wait(predicate,timeout=20000){const start=Date.now();while(Date.now()-start<timeout){if(await predicate())return;await new Promise(resolve=>setTimeout(resolve,100));}throw new Error('Timed out');}
async function importFile(file){await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},file);await page.getByRole('button',{name:'导入资料',exact:true}).first().click();await page.getByRole('heading',{name:'资料校对',exact:true}).waitFor();}
async function runAndAdopt(recognition=false){await page.getByRole('button',{name:'发送资料并开始',exact:true}).click();const adopt=page.getByRole('button',{name:recognition?'采用结果，进入校对':'采用这份草稿',exact:true});await adopt.waitFor();await adopt.click();await page.getByRole('button',{name:'关闭云端窗口',exact:true}).waitFor({state:'hidden'});}
(async()=>{
try{
  app=await electron.launch(process.env.NOTE_ASSISTANT_TEST_EXE?{executablePath:process.env.NOTE_ASSISTANT_TEST_EXE,args:[],env,timeout:60000}:{args:[root],env,timeout:60000});
  if(process.env.NOTE_ASSISTANT_DEBUG_BOOT==='1'){app.process().stderr.on('data',data=>console.error(data.toString()));console.log(await app.evaluate(({app,BrowserWindow})=>({path:app.getAppPath(),windows:BrowserWindow.getAllWindows().map(w=>w.webContents.getURL())})));}
  page=await firstWindow(app);
  await app.evaluate(({BrowserWindow})=>{const window=BrowserWindow.getAllWindows()[0];window.webContents.setBackgroundThrottling(false);window.showInactive();});
  page.setDefaultTimeout(20000);page.on('pageerror',value=>errors.push(value.message));
  await page.getByRole('button',{name:'设置',exact:true}).waitFor();await page.evaluate(()=>window.noteAssistant.saveSettings({onlineVerification:false,automaticText:false}));
  await page.getByRole('button',{name:'动物生理学',exact:true}).click();await page.getByRole('button',{name:'添加课次',exact:true}).click();
  await page.getByLabel('课次标题',{exact:true}).fill('第一课 神经调节');await page.getByLabel('所属章节',{exact:true}).fill('第一章');await page.getByRole('button',{name:'创建课次',exact:true}).click();
 await page.getByRole('button',{name:'设置',exact:true}).click();await page.getByLabel('API 密钥',{exact:true}).fill('fake-key-for-offline-desktop-check');await page.getByLabel('业务空间 ID 或 API Host',{exact:true}).fill('llm-fixture');await page.getByRole('button',{name:'保存设置',exact:true}).click();
  const settings=await page.evaluate(()=>window.noteAssistant.getSettings());assert.equal(settings.monthlyBudget,undefined);assert.equal(settings.region,'cn-beijing');assert(!JSON.stringify(settings).includes('fake-key'));
  await app.evaluate(()=>{
    globalThis.__cloudCalls={models:0,uploads:0,submissions:0};
    globalThis.fetch=async(url,options={})=>{
      const response=value=>new Response(JSON.stringify(value),{status:200});
      if(url.includes('/uploads?'))return response({data:{upload_dir:'offline-fixture',oss_access_key_id:'temporary-fixture',signature:'signature',policy:'policy',x_oss_object_acl:'private',x_oss_forbid_overwrite:'true',upload_host:'https://offline-fixture.oss-cn-beijing.aliyuncs.com'}});
      if(url.includes('offline-fixture.oss-')){globalThis.__cloudCalls.uploads++;return new Response('',{status:200});}
      if(url.endsWith('/transcription')){globalThis.__cloudCalls.submissions++;return response({output:{task_id:'fixture-'+globalThis.__cloudCalls.submissions,task_status:'PENDING'}});}
      if(url.includes('/api/v1/tasks/'))return response({output:{task_status:'SUCCEEDED',result:{transcription_url:'https://offline-result.oss-cn-beijing.aliyuncs.com/result.json'}},usage:{seconds:90}});
      if(url.includes('offline-result.oss-'))return response({transcripts:[{channel_id:0,sentences:[{begin_time:0,end_time:3000,text:'神经调节的课堂转写。'},{begin_time:62000,end_time:64000,text:'第二段机制说明。'}]}]});
      if(!url.endsWith('/chat/completions'))throw new Error('Offline fixture rejects all unknown network calls');
      globalThis.__cloudCalls.models++;
      const body=JSON.parse(options.body);let result;
      if(Array.isArray(body.messages[1].content))result={segments:[{page:'照片识别结果',text:'课本中的神经调节说明。\n待确认：模糊箭头。'}]};
      else{
        const content=body.messages[1].content,marker='\n学习资料（sourceIds 使用 evidence.id）：\n';
        if(!content.includes(marker))result={ok:true};
        else{
          const snap=JSON.parse(content.slice(content.indexOf(marker)+marker.length));const sourceIds=[snap.evidence[0].id];
          const point={title:'神经调节的机制',kind:'机制',text:'刺激产生兴奋，传递信息。',sourceIds};
          if(snap.action==='notes')result={blocks:[point],summary:[{...point,title:'复习重点'}]};
          if(snap.action==='summary')result={summary:[{...point,title:'复习重点'}]};
          if(snap.action==='map')result={nodes:[{...point,id:'chapter',parentId:null,title:'第一章'},{...point,id:'concept',parentId:'chapter'}]};
          if(snap.action==='quiz')result={questions:[{type:'单选',prompt:'根据课堂资料，刺激首先产生什么？',options:['兴奋','选项二','选项三','选项四'],answer:'A',explanation:'依据已确认课堂文字',points:['产生兴奋'],sourceIds},{type:'简答',prompt:'说明课堂讲到的神经调节过程。',answer:'刺激产生兴奋，传递信息。',explanation:'依据已确认课堂文字',points:['产生兴奋','传递信息'],sourceIds}]};
          if(snap.action==='grade')result={points:[{earned:1,reason:'包含产生兴奋'},{earned:0,reason:'遗漏传递信息'}],feedback:'补充信息传递过程。'};
        }
      }
      return response({usage:{prompt_tokens:1000,completion_tokens:500},choices:[{finish_reason:'stop',message:{content:JSON.stringify(result)}}]});
    };
  });
  check('北京配置、无本机额度限制和密钥隔离');
  await importFile(original);await page.getByRole('button',{name:'保存并确认校对',exact:true}).click();await wait(async()=>(await data()).materials[0].segments[0].reviewed===1);
  await page.getByRole('button',{name:'笔记',exact:true}).click();await page.getByRole('button',{name:'生成详细笔记与摘要',exact:true}).click();
  await page.getByRole('button',{name:'发送资料并开始',exact:true}).waitFor();await page.screenshot({path:path.join(output,'cost-preview.png')});assert(await page.getByText('本次费用估算上限',{exact:false}).isVisible());assert.equal(await app.evaluate(()=>globalThis.__cloudCalls.models),0);
  await runAndAdopt();assert.equal((await data()).blocks.length,1);await page.getByRole('heading',{name:'神经调节的机制',exact:true}).waitFor();
  await page.screenshot({path:path.join(output,'cloud-notes.png')});check('费用预览先于调用、结果草稿与带出处笔记采用');
  await page.getByRole('button',{name:'复习',exact:true}).click();await page.getByRole('button',{name:'复习摘要',exact:true}).click();await page.getByRole('heading',{name:'复习重点',exact:true}).waitFor();check('摘要随笔记生成并持久保存');
  await page.getByRole('button',{name:'复习测试',exact:true}).click();await page.getByLabel('题目数量',{exact:true}).fill('2');
  for(const type of ['判断','名词解释','机制说明'])await page.getByLabel(type,{exact:true}).uncheck();
  await page.getByRole('button',{name:'生成试卷',exact:true}).click();await runAndAdopt();await page.getByRole('heading',{name:'1. 单选',exact:true}).waitFor();
  await page.getByLabel('A. 兴奋',{exact:true}).check();await page.getByRole('button',{name:'保存作答并批改',exact:true}).click();await page.getByText('得分：1 / 1',{exact:true}).waitFor();
  await page.getByLabel('第2题作答',{exact:true}).fill('刺激产生兴奋');await page.getByRole('button',{name:'AI 按要点批改',exact:true}).click();await runAndAdopt();await page.getByText('得分：1 / 2',{exact:true}).waitFor();
  await page.getByLabel('调整评分',{exact:true}).last().fill('1.5');await page.getByRole('button',{name:'保存人工评分',exact:true}).last().click();await page.getByText('人工评分：1.5 / 2',{exact:true}).waitFor();
  await page.screenshot({path:path.join(output,'review-test.png')});check('自定义试卷、客观题批改、主观题要点评分与人工修正');
  await page.getByRole('button',{name:'复习',exact:true}).click();await page.getByRole('button',{name:'课程导图',exact:true}).click();await page.locator('.react-flow__node').filter({hasText:'神经调节的机制'}).waitFor();
  const modelsBeforeMap=await app.evaluate(()=>globalThis.__cloudCalls.models);await page.locator('.react-flow__node').filter({hasText:'神经调节的机制'}).click();await page.getByRole('heading',{name:'神经调节的机制',exact:true}).waitFor();assert.equal(await app.evaluate(()=>globalThis.__cloudCalls.models),modelsBeforeMap);await page.getByRole('button',{name:'复习',exact:true}).click();await page.getByRole('button',{name:'课程导图',exact:true}).click();
  const exported=path.join(output,'课程导图.mm');await app.evaluate(({dialog},destination)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:destination});},exported);await page.getByRole('button',{name:'导出 FreeMind',exact:true}).click();await wait(()=>fs.existsSync(exported));assert(fs.readFileSync(exported,'utf8').startsWith('<map version="1.0.1">'));
  await page.screenshot({path:path.join(output,'ai-map.png')});check('知识体系导图、节点出处与FreeMind导出');
  await page.getByRole('button',{name:'笔记',exact:true}).click();await importFile(photo);await reviewTools(page);await page.getByRole('button',{name:'识别图片',exact:true}).click();await runAndAdopt(true);await page.getByRole('textbox',{name:'校对文字',exact:true}).fill('校对后的课本神经调节说明。');await page.getByRole('button',{name:'保存并确认校对',exact:true}).click();await wait(async()=>(await data()).materials.find(m=>m.kind==='image').original_cleared);assert(fs.existsSync(photo));check('图片识别后人工校对与临时副本清理');
  await importFile(audio);await reviewTools(page);await page.getByRole('button',{name:'重新转写录音',exact:true}).click();await runAndAdopt(true);const transcript=(await data()).materials.find(m=>m.kind==='text');assert.equal(transcript.segments.length,2);assert.equal((await data()).materials.find(m=>m.kind==='audio').segments.length,0);assert.equal(await page.getByLabel('选择校对资料').locator('option').count(),2);await page.getByRole('button',{name:'逐段校对',exact:true}).click();assert(await page.locator('audio').isVisible());assert((await page.locator('.reference-text').textContent()).includes('神经调节的课堂转写'));
  await page.screenshot({path:path.join(output,'audio-comparison.png')});await reviewTools(page);await page.getByRole('button',{name:'重新转写录音',exact:true}).click();await runAndAdopt(true);assert.equal(await app.evaluate(()=>globalThis.__cloudCalls.submissions),2);check('M4A附在对应文本中、异步转写和时间标记；新任务重新转写，录音不作为独立资料显示');
  await page.getByRole('button',{name:'设置',exact:true}).click();await page.screenshot({path:path.join(output,'bailian-settings.png')});const jobs=await request('cloud.list');assert(jobs.length>=6);assert(jobs.every(j=>!('snapshot' in j)&&!('task_id' in j)));check('处理记录可回看，原始路径与云端任务凭证不返回页面');
  assert.deepEqual(errors,[]);check('云端流程界面无脚本错误');
  fs.writeFileSync(path.join(output,'result.json'),JSON.stringify({checks,passed:checks.length,errors,offline:true,packaged:Boolean(process.env.NOTE_ASSISTANT_TEST_EXE)},null,2));console.log('ARTIFACTS '+output);
}catch(error){console.error(error.stack);if(page&&!page.isClosed())await page.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});fs.writeFileSync(path.join(output,'failure.json'),JSON.stringify({checks,errors,error:String(error)},null,2));process.exitCode=1;}
finally{if(app){await app.evaluate(({BrowserWindow,app})=>{for(const window of BrowserWindow.getAllWindows())window.destroy();app.quit();}).catch(()=>{});await app.close().catch(()=>{});}}
})();
