// Real process restart: seed received replies with the real worker, then recover
// them in the packaged desktop with no saved key and without another model call.
const {_electron:electron}=require('playwright'),firstWindow=require('./electron-window.cjs');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {spawn}=require('node:child_process'),{createInterface}=require('node:readline');
const {createCloud}=require('../desktop/cloud.cjs');
const root=path.resolve(__dirname,'..'),output=path.join(root,'.test-artifacts','notes-recovery-'+Date.now()),library=path.join(output,'library');fs.mkdirSync(output,{recursive:true});
const child=spawn(path.join(root,'.venv/Scripts/python.exe'),[path.join(root,'worker/main.py'),'--data-dir',library],{windowsHide:true,env:{...process.env,PYTHONUTF8:'1'},stdio:['pipe','pipe','pipe']});
let seq=0;const pending=new Map();
createInterface({input:child.stdout}).on('line',line=>{const v=JSON.parse(line),p=pending.get(v.id);if(p){pending.delete(v.id);v.ok?p.resolve(v.result):p.reject(Error(v.error));}});
const request=(method,params={})=>new Promise((resolve,reject)=>{const id=String(++seq);pending.set(id,{resolve,reject});child.stdin.write(JSON.stringify({id,method,params})+'\n');});
async function wait(fn){const began=Date.now();while(Date.now()-began<45000){if(await fn())return;await new Promise(r=>setTimeout(r,50));}throw Error('Timed out');}
let app,page,source,calls=0;const checks=[],errors=[];
const check=value=>{checks.push(value);console.log('PASS',value);};
const closeApp=async()=>{if(app){await app.evaluate(({BrowserWindow,app})=>{for(const w of BrowserWindow.getAllWindows())w.destroy();app.quit();}).catch(()=>{});await app.close().catch(()=>{});app=null;}};
(async()=>{try{
  const c=await request('course.create',{name:'重启恢复验证'}),l=await request('lesson.create',{courseId:c.id,title:'无需重复请求的笔记'});
  const file=path.join(output,'lecture.txt');fs.writeFileSync(file,'细胞膜的运输方式包括被动运输和主动运输，二者的能量来源与方向不同。');
  const imported=await request('material.import',{lessonId:l.id,path:file});for(const s of imported.materials[0].segments)await request('segment.confirm',{segmentId:s.id,expectedVersion:s.version});
  const task=await request('notes.request',{lessonId:l.id});
  // This fixture represents an old four-stage task at upgrade time. Freeze
  // its old policy explicitly; current new-task policy is tested separately.
  const legacyRequest=async(m,p)=>{const value=await request(m,p);return m==='cloud.snapshot'&&p.notesTaskId?{...value,notesPolicyVersion:1}:value;};
  const cloud=createCloud({request:(m,p)=>m==='cloud.finish'?Promise.reject(Error('模拟最终结果保存前退出')):legacyRequest(m,p),readKey:async()=>'offline-key',nativeImage:{},fetchImpl:async(_url,options)=>{
    calls++;const content=JSON.parse(options.body).messages[1].content;let result;
    if(content.includes('\n完整课堂转写：\n')){source=JSON.parse(content.split('\n完整课堂转写：\n')[1])[0];result={topics:[{key:'topic-01',title:'膜运输的能量与方向',section:'运输机制',lectureSourceIds:[source.id],allowedDetails:['老师比较被动运输与主动运输。'],unclearDetails:[]}]};}
    else if(content.includes('严格按课堂提纲生成完整知识卡片'))result={blocks:[{key:'topic-01',title:'膜运输的能量与方向',section:'运输机制',kind:'机制',text:'被动运输与主动运输的能量来源和方向不同。',sourceIds:[source.id],lectureSourceIds:[source.id],relatedKeys:[]}],summary:[{title:'运输方式比较',text:'比较能量来源和运输方向。',sourceIds:[source.id]}]};
    else result={edits:[],missingBlocks:[]};
    return new Response(JSON.stringify({usage:{prompt_tokens:100,completion_tokens:20},choices:[{finish_reason:'stop',message:{content:JSON.stringify(result)}}]}));
  }});
  const quote=await cloud.prepare({action:'notes',notesTaskId:task.id});await cloud.start(quote.id);await wait(()=>!cloud.active.has(quote.id));assert.equal(calls,4);
  // Prevent background material work; the already-started task keeps its own policy.
  await request('settings.save',{key:'provider_config',value:{providerName:'阿里云百炼',automaticText:false,automaticNotes:false}});
  assert(!fs.existsSync(path.join(library,'provider-key.enc')));child.kill();await new Promise(r=>child.exitCode!==null?r():child.once('exit',r));
  const env={...process.env,NOTE_ASSISTANT_TEST_MODE:'1',NOTE_ASSISTANT_DATA_DIR:library};delete env.ELECTRON_RUN_AS_NODE;
  const launch=async()=>{app=await electron.launch(process.env.NOTE_ASSISTANT_TEST_EXE?{executablePath:process.env.NOTE_ASSISTANT_TEST_EXE,args:[],env,timeout:60000}:{args:[root],env,timeout:60000});page=await firstWindow(app);page.on('pageerror',e=>errors.push(e.message));await page.getByRole('button',{name:'设置',exact:true}).waitFor();};
  await launch();
  const req=(method,params={})=>page.evaluate(({method,params})=>window.noteAssistant.request(method,params),{method,params});
  await wait(async()=>(await req('lesson.get',{lessonId:l.id})).automaticNotes.state==='ready');
  const data=await req('lesson.get',{lessonId:l.id}),jobs=await req('cloud.list');assert.equal(data.blocks.length,1);assert.equal(jobs.length,1);assert.equal(jobs[0].id,quote.id);assert.equal(jobs[0].adopted,1);assert.equal(jobs[0].usage.batchesCompleted,4);assert(jobs[0].result.summary.length);assert(jobs[0].cost>0);
  check('a different desktop process recovers all received replies and saves cards plus summary without a saved key');
  await page.getByRole('combobox',{name:'选择课程',exact:true}).selectOption(c.id);await page.getByRole('heading',{name:'膜运输的能量与方向',exact:true}).waitFor();await page.screenshot({path:path.join(output,'重启后笔记已恢复.png')});
  const id=data.blocks[0].id;await closeApp();await launch();
  const again=await req('lesson.get',{lessonId:l.id});assert.equal(again.blocks.length,1);assert.equal(again.blocks[0].id,id);assert.equal((await req('cloud.list')).length,1);assert.equal((await req('versions.list',{lessonId:l.id})).length,0);assert.deepEqual(errors,[]);
  check('a second restart keeps the same edition and does not duplicate cards, versions or request records');
  fs.writeFileSync(path.join(output,'results.json'),JSON.stringify({checks,errors,packaged:Boolean(process.env.NOTE_ASSISTANT_TEST_EXE),realCloudSpend:0,mockedCloud:true,userProfileChanged:false,receivedModelCalls:calls},null,2));console.log('ARTIFACTS',output);
}finally{if(child.exitCode===null)child.kill();await closeApp();}})().catch(error=>{console.error(error);process.exitCode=1;});
