const reviewTools=require('./review-tools.cjs');
const {_electron:electron}=require('playwright');
const firstWindow=require('./electron-window.cjs');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=path.resolve(__dirname,'..');
const output=path.join(root,'.test-artifacts','features-desktop-'+Date.now());fs.mkdirSync(output,{recursive:true});
const library=path.join(output,'library');
const audio=path.join(output,'课堂录音.m4a');
const mvhd=Buffer.alloc(28);mvhd.writeUInt32BE(28,0);mvhd.write('mvhd',4);mvhd.writeUInt32BE(1000,20);mvhd.writeUInt32BE(90000,24);
const moov=Buffer.alloc(8);moov.writeUInt32BE(36,0);moov.write('moov',4);fs.writeFileSync(audio,Buffer.concat([moov,mvhd]));
const transcript='神经调节通过刺激产生兴奋、传递信息。这是重点，请理解调节机制。课后完成第一题，下周交。';
const env={...process.env,NOTE_ASSISTANT_TEST_MODE:'1',NOTE_ASSISTANT_DATA_DIR:library};delete env.ELECTRON_RUN_AS_NODE;
const checks=[],errors=[];let app,page,courseId,lessonId;
const checked=name=>{checks.push(name);console.log('PASS '+name);};
async function request(method,params={}){return page.evaluate(({method,params})=>window.noteAssistant.request(method,params),{method,params});}
async function data(){return request('lesson.get',{lessonId});}
async function wait(predicate,timeout=20000){const start=Date.now();while(Date.now()-start<timeout){if(await predicate())return;await new Promise(resolve=>setTimeout(resolve,100));}throw new Error('Timed out');}
async function close(){if(app){await app.evaluate(({BrowserWindow,app})=>{for(const w of BrowserWindow.getAllWindows())w.destroy();app.quit();}).catch(()=>{});await app.close().catch(()=>{});app=null;}}
async function open(){
  app=await electron.launch(process.env.NOTE_ASSISTANT_TEST_EXE?{executablePath:process.env.NOTE_ASSISTANT_TEST_EXE,args:[],env,timeout:60000}:{args:[root],env,timeout:60000});
  page=await firstWindow(app);page.setDefaultTimeout(20000);page.on('pageerror',e=>errors.push(e.message));
  await app.evaluate(({BrowserWindow})=>{const w=BrowserWindow.getAllWindows()[0];w.webContents.setBackgroundThrottling(false);w.showInactive();w.focus();w.webContents.focus();});
  await page.getByRole('button',{name:'设置',exact:true}).waitFor();await page.evaluate(()=>window.noteAssistant.saveSettings({onlineVerification:false,automaticText:false}));
}
async function adopt(recognition=false){await page.getByRole('button',{name:'发送资料并开始',exact:true}).click();await page.getByRole('button',{name:recognition?'采用结果，进入校对':'采用这份草稿',exact:true}).click();await page.getByRole('button',{name:'关闭云端窗口',exact:true}).waitFor({state:'hidden'});}
async function maintenance(){await page.getByRole('button',{name:'版本与升级',exact:true}).click();return page.getByRole('dialog',{name:'版本与升级',exact:true});}
async function dismissModal(){await page.getByRole('button',{name:'关闭对话框',exact:true}).click();}
(async()=>{try{
  await open();await page.getByRole('button',{name:'动物生理学',exact:true}).click();await page.getByRole('button',{name:'添加课次',exact:true}).click();
  await page.getByLabel('课次标题',{exact:true}).fill('第一课 神经调节');await page.getByLabel('所属章节',{exact:true}).fill('第一章');await page.getByRole('button',{name:'创建课次',exact:true}).click();
  await page.getByRole('heading',{name:'第一课 神经调节',exact:true}).waitFor();const course=(await request('overview')).courses[0];courseId=course.id;lessonId=course.lessons[0].id;
  assert.equal(await page.getByRole('navigation',{name:'工作台页面'}).getByRole('button').count(),6);assert.equal(await page.getByRole('button',{name:'作业与重点',exact:true}).count(),0);
  await page.getByRole('region',{name:'课程作业栏'}).waitFor();checked('作业栏位于课程侧栏，工作台保留原有页面并新增复习卡片');
  await page.getByRole('button',{name:'设置',exact:true}).click();await page.getByLabel('API 密钥',{exact:true}).fill('offline-features-fixture');await page.getByRole('button',{name:'保存设置',exact:true}).click();
  await app.evaluate((_context,transcript)=>{
    globalThis.fetch=async(url,options={})=>{
      const response=value=>new Response(JSON.stringify(value),{status:200});
      if(url.includes('/uploads?'))return response({data:{upload_dir:'offline-fixture',oss_access_key_id:'temp',signature:'sig',policy:'policy',x_oss_object_acl:'private',x_oss_forbid_overwrite:'true',upload_host:'https://offline-fixture.oss-cn-beijing.aliyuncs.com'}});
      if(url.includes('offline-fixture.oss-'))return new Response('',{status:200});
      if(url.endsWith('/transcription'))return response({output:{task_id:'fixture',task_status:'PENDING'}});
      if(url.includes('/api/v1/tasks/'))return response({output:{task_status:'SUCCEEDED',result:{transcription_url:'https://offline-result.oss-cn-beijing.aliyuncs.com/result.json'}},usage:{seconds:90}});
      if(url.includes('offline-result.oss-'))return response({transcripts:[{channel_id:0,sentences:[{begin_time:0,end_time:8000,text:transcript}]}]});
      if(!url.endsWith('/chat/completions'))throw new Error('Offline fixture rejects unknown network calls');
      const body=JSON.parse(options.body),content=body.messages[1].content;
      if(content.includes('"action":"focus_map"')){const cards=JSON.parse(content.split('\n').at(-1)).cards||[];return response({usage:{prompt_tokens:500,completion_tokens:100},choices:[{finish_reason:'stop',message:{content:JSON.stringify({highlights:[{focusIndex:1,blockId:cards[0].id,quote:'这是重点，请理解调节机制'}]})}}]});}
      const marker='\n学习资料（sourceIds 使用 evidence.id）：\n';
      const snap=JSON.parse(content.slice(content.indexOf(marker)+marker.length)),sourceIds=[snap.evidence[0].id];let result;
      if(snap.action==='assignments')result={assignments:[{title:'第一题课后作业',text:'完成第一题',quote:'课后完成第一题，下周交。',detail:'截止时间：下周；提交方式未说明。',sourceIds}]};
      else if(snap.action==='focus')result={focus:[{title:'神经调节机制',text:'神经调节通过刺激产生兴奋、传递信息。',quote:'这是重点，请理解调节机制。',detail:'老师明确强调理解调节机制。',sourceIds}]};
      else throw new Error('Unexpected fixture action '+snap.action);
      return response({usage:{prompt_tokens:1000,completion_tokens:500},choices:[{finish_reason:'stop',message:{content:JSON.stringify(result)}}]});
    };
  },transcript);
  await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},audio);
  await page.getByRole('button',{name:'导入资料',exact:true}).first().click();await reviewTools(page);await page.getByRole('button',{name:'重新转写录音',exact:true}).click();await adopt(true);
  await page.getByRole('button',{name:'保存并确认校对',exact:true}).click();await wait(async()=>(await data()).materials[0].segments[0].reviewed===1);
  await page.getByRole('button',{name:'详细笔记',exact:true}).click();const beforeCard=await data();const segId=beforeCard.materials[0].segments[0].id;const added=await request('block.add',{lessonId});const card=added.blocks.at(-1);await request('block.save',{blockId:card.id,title:'神经调节',kind:'概念',content:{type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'神经调节通过刺激产生兴奋、传递信息。这是重点，请理解调节机制。'}]}]},sources:[segId],expectedVersion:1});await page.getByRole('button',{name:'根据录音标出重点',exact:true}).click();await adopt();
  await page.locator('mark[data-ai]').waitFor();assert.equal((await data()).blocks.length,1);assert.equal((await data()).blocks[0].important,0);assert((await page.locator('mark[data-ai]').first().textContent()).includes('这是重点，请理解调节机制'));assert.equal(await page.locator('.ai-important-block').count(),0);assert.equal(await page.getByText('录音重点建议',{exact:true}).count(),0);assert.equal(await page.getByText('查看重点依据',{exact:true}).count(),0);await page.screenshot({path:path.join(output,'blue-focus.png')});
  const block=page.locator('.knowledge-block').first();await block.click();await page.getByRole('button',{name:'编辑',exact:true}).click();assert.equal(await page.locator('.tiptap mark[data-ai]').count(),1);
  await page.getByRole('button',{name:'完成编辑',exact:true}).click();await page.getByRole('button',{name:'标为重点',exact:true}).click();await wait(async()=>(await data()).blocks[0].important===1);
  assert.equal(await page.locator('mark[data-ai]').count(),0);assert.equal(await page.locator('.block-body mark:not([data-ai])').count(),1);checked('录音重点只高亮已有卡片，不新增卡片；确认后转为黄色');
  await page.getByRole('button',{name:'取消重点',exact:true}).click();await wait(async()=>(await data()).blocks[0].important===0);assert.equal(await page.locator('mark[data-ai]').count(),1);
  await page.getByRole('button',{name:'编辑',exact:true}).click();await page.getByLabel('知识块正文',{exact:true}).locator('p').first().click();await page.keyboard.press('Control+Home');await page.keyboard.press('Control+Shift+End');assert((await page.evaluate(()=>getSelection().toString())).includes('神经调节'));await page.getByRole('button',{name:'高亮重点',exact:true}).click();
  await page.getByRole('button',{name:'立即保存',exact:true}).click();await wait(async()=>JSON.stringify((await data()).blocks[0].content).includes('highlight'));await page.getByRole('button',{name:'完成编辑',exact:true}).click();checked('编辑正文选中文字高亮并保存');
  await page.getByRole('button',{name:'提取当前课次作业',exact:true}).click();await adopt();await page.getByRole('button',{name:'已完成 第一题课后作业',exact:true}).waitFor();
  await page.screenshot({path:path.join(output,'homework-and-highlight.png')});
  if(process.env.NOTE_ASSISTANT_STYLE_QA==='1')await require('./visual-review.cjs')({page,output});
  await page.getByRole('button',{name:'新建课程',exact:true}).click();await page.getByLabel('课程名称',{exact:true}).fill('细胞生物学');await page.getByRole('button',{name:'创建课程',exact:true}).click();await page.getByRole('heading',{name:'添加第一节课',exact:true}).waitFor();assert.equal(await page.getByRole('button',{name:'已完成 第一题课后作业',exact:true}).count(),0);
  await page.getByLabel('选择课程',{exact:true}).selectOption(courseId);await page.getByRole('button',{name:'已完成 第一题课后作业',exact:true}).click();await wait(async()=>(await request('study.list',{courseId})).length===0);checked('每门课程作业相互隔离，点击已完成后从栏中移除');
  await page.getByRole('button',{name:'提取当前课次作业',exact:true}).click();await adopt();assert.equal((await request('study.list',{courseId})).length,0);checked('重复提取保留完成记录，不重复出现');
  let dialog=await maintenance();await dialog.getByLabel('版本名称',{exact:true}).fill('课后整理完成');await dialog.getByRole('button',{name:'保存本课笔记版本',exact:true}).click();await dialog.getByText('课后整理完成',{exact:true}).waitFor();await dismissModal();
  await page.getByRole('button',{name:'添加知识块',exact:true}).click();await page.getByLabel('知识块标题',{exact:true}).fill('新增后续笔记');await page.getByRole('button',{name:'完成编辑',exact:true}).click();await wait(async()=>(await data()).blocks.length===2);
  dialog=await maintenance();await dialog.getByRole('button',{name:'查看这一版',exact:true}).first().click();await dialog.getByRole('button',{name:'恢复为当前笔记',exact:true}).click();await wait(async()=>(await data()).blocks.length===1);
  assert.equal((await request('versions.list',{lessonId})).length,2);await page.screenshot({path:path.join(output,'note-versions.png')});await dialog.getByRole('button',{name:'回收站',exact:true}).click();await dialog.getByRole('button',{name:'恢复',exact:true}).first().click();await wait(async()=>(await data()).blocks.length===2);await dismissModal();checked('命名版本恢复自动保存当前版，新增知识块可从回收站恢复');
  await page.locator('.knowledge-block').filter({hasText:'新增后续笔记'}).click();await page.getByRole('button',{name:'删除知识块',exact:true}).click();await page.getByRole('button',{name:'移入回收站',exact:true}).click();await wait(async()=>(await data()).blocks.length===1);
  await page.getByRole('button',{name:'删除章节 第一章',exact:true}).click();await page.getByRole('button',{name:'移入回收站',exact:true}).click();await wait(async()=>(await request('overview')).courses.find(c=>c.id===courseId).lessons.length===0);
  dialog=await maintenance();await dialog.getByRole('button',{name:'回收站',exact:true}).click();await dialog.locator('.history-entry').filter({hasText:'章节：第一章'}).getByRole('button',{name:'恢复',exact:true}).click();await wait(async()=>(await data()).blocks.length===1);await dismissModal();checked('删除知识块与章节可恢复；章节恢复保留此前单独删除的笔记状态');
  await page.locator('.lesson-menu summary').click();await page.getByRole('button',{name:'清空本课笔记',exact:true}).click();await page.getByRole('button',{name:'移入回收站',exact:true}).click();await wait(async()=>(await data()).blocks.length===0);
  dialog=await maintenance();await dialog.getByRole('button',{name:'回收站',exact:true}).click();await dialog.locator('.history-entry').filter({hasText:'笔记：第一课 神经调节'}).getByRole('button',{name:'恢复',exact:true}).click();await wait(async()=>(await data()).blocks.length===1);await dismissModal();checked('清空本课笔记不删除资料，回收站可完整恢复');
  dialog=await maintenance();await dialog.getByRole('button',{name:'软件升级',exact:true}).click();await dialog.getByRole('button',{name:'立即备份资料',exact:true}).click();await dialog.getByText('备份位置：',{exact:false}).waitFor();assert(fs.readdirSync(path.join(library,'backups')).some(name=>name.startsWith('before-upgrade-')));
  const currentVersion=(await page.evaluate(()=>window.noteAssistant.versionInfo())).version;const parts=currentVersion.split('.').map(Number);parts[2]++;const nextVersion=parts.join('.');const installer=path.join(output,'NoteAssistant-'+nextVersion+'-Setup.exe');fs.writeFileSync(installer,'MZoffline-upgrade-fixture');await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},installer);
  await dialog.getByRole('button',{name:'选择新版安装包',exact:true}).click();await dialog.getByRole('heading',{name:currentVersion+' 升级到 '+nextVersion,exact:true}).waitFor();await page.screenshot({path:path.join(output,'software-upgrade.png')});await dismissModal();checked('软件版本记录、本地备份与升级安装包预览；测试未执行安装包');
  await close();await open();await page.getByRole('heading',{name:'神经调节机制',exact:true}).waitFor();assert.equal((await request('study.list',{courseId})).length,0);assert.equal(await page.locator('.block-body mark:not([data-ai])').count(),1);assert.equal((await data()).materials.length,1);checked('重启后保留高亮、资料、笔记版本与作业完成状态');
  assert.deepEqual(errors,[]);checked('新增功能流程无页面脚本错误');
  fs.writeFileSync(path.join(output,'result.json'),JSON.stringify({checks,passed:checks.length,errors,offline:true,packaged:Boolean(process.env.NOTE_ASSISTANT_TEST_EXE)},null,2));console.log('ARTIFACTS '+output);
}catch(e){console.error(e.stack);if(page&&!page.isClosed())await page.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});fs.writeFileSync(path.join(output,'failure.json'),JSON.stringify({checks,errors,error:String(e)},null,2));process.exitCode=1;}finally{await close();}})();
