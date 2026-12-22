// Desktop end-to-end check for in-card recording focus highlights.
// Real Electron + real Python worker; only the provider HTTP calls are mocked.
const {_electron:electron}=require('playwright');
const firstWindow=require('./electron-window.cjs');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..');
const output=path.join(root,'.test-artifacts','focus-desktop-'+Date.now());fs.mkdirSync(output,{recursive:true});
const library=path.join(output,'library');
const lecture=path.join(output,'课堂转写.txt');
fs.writeFileSync(lecture,'老师说：神经调节通过刺激产生兴奋、传递信息。这是重点，请理解调节机制。', 'utf8');
const python=path.join(root,'.venv','Scripts','python.exe');
const seeded=JSON.parse(execFileSync(python,['-c',`
import json,sys
sys.path.insert(0,sys.argv[1])
from pathlib import Path
from worker.main import Store,text_document
store=Store(Path(sys.argv[2]))
course=store.create_course('细胞生物学')
lesson=store.create_lesson(course['id'],'神经调节','第一章')
material=store.import_material(lesson['id'],sys.argv[3])['materials'][0]
for segment in material['segments']:store.confirm_segment(segment['id'],1)
with store.db:store.db.execute("UPDATE materials SET kind='audio' WHERE id=?",(material['id'],))
block=store.add_block(lesson['id'])['blocks'][0]
store.save_block(block['id'],'神经调节','概念',text_document('神经调节通过刺激产生兴奋并传递信息。这是重点，请理解调节机制。'),[material['segments'][0]['id']],1)
print(json.dumps({'courseId':course['id'],'lessonId':lesson['id'],'blockId':block['id'],'segmentId':material['segments'][0]['id']},ensure_ascii=False))
store.db.close()
`,root,library,lecture],{encoding:'utf8'}));
const env={...process.env,NOTE_ASSISTANT_TEST_MODE:'1',NOTE_ASSISTANT_DATA_DIR:library};delete env.ELECTRON_RUN_AS_NODE;
let app,page;const errors=[];
const request=(method,params={})=>page.evaluate(({method,params})=>window.noteAssistant.request(method,params),{method,params});
const data=()=>request('lesson.get',{lessonId:seeded.lessonId});
(async()=>{
 try{
  app=await electron.launch(process.env.NOTE_ASSISTANT_TEST_EXE?{executablePath:process.env.NOTE_ASSISTANT_TEST_EXE,args:[],env,timeout:60000}:{args:[root],env,timeout:60000});
  page=await firstWindow(app);page.setDefaultTimeout(30000);page.on('pageerror',value=>errors.push(value.message));
  await page.getByRole('button',{name:'设置',exact:true}).waitFor();
  await page.evaluate(()=>window.noteAssistant.saveSettings({onlineVerification:false,automaticText:false,apiKey:'offline-focus-fixture'}));
  await app.evaluate((_electron,{segmentText})=>{
    globalThis.fetch=async(url,options={})=>{
      if(!url.endsWith('/chat/completions'))throw new Error('Offline focus fixture rejects '+url);
      const body=JSON.parse(options.body),content=String(body.messages?.[1]?.content||'');
      const response=value=>new Response(JSON.stringify(value),{status:200});
      if(content.includes('"action":"focus_map"')){
        const payload=JSON.parse(content.split('\n').at(-1));
        return response({usage:{prompt_tokens:100,completion_tokens:20},choices:[{finish_reason:'stop',message:{content:JSON.stringify({highlights:[{focusIndex:1,blockId:payload.cards[0].id,quote:'这是重点，请理解调节机制'}]})}}]});
      }
      const marker='学习资料（sourceIds 使用 evidence.id）：\n';
      const at=content.lastIndexOf(marker);
      const source=JSON.parse(content.slice(at+marker.length)).evidence[0];
      return response({usage:{prompt_tokens:100,completion_tokens:50},choices:[{finish_reason:'stop',message:{content:JSON.stringify({focus:[{title:'神经调节机制',text:'神经调节通过刺激产生兴奋、传递信息。',quote:segmentText,detail:'老师明确强调理解调节机制。',sourceIds:[source.id]}]})}}]});
    };
  },{segmentText:'这是重点，请理解调节机制。'});
  await page.getByLabel('选择课程',{exact:true}).selectOption(seeded.courseId);await page.getByRole('button',{name:'神经调节',exact:true}).click();
  await page.getByRole('button',{name:'详细笔记',exact:true}).click();
  await page.getByRole('button',{name:'根据录音标出重点',exact:true}).click();
  await page.getByRole('button',{name:'发送资料并开始',exact:true}).click();
  await page.getByRole('button',{name:'采用这份草稿',exact:true}).click();
  await page.getByRole('button',{name:'关闭云端窗口',exact:true}).waitFor({state:'hidden'});
  await page.locator('mark[data-ai]').waitFor();
  const after=await data();
  assert.equal(after.blocks.length,1);
  assert.equal(after.blocks[0].important,0);
  assert.equal((await page.locator('mark[data-ai]').first().textContent()).includes('这是重点，请理解调节机制'),true);
  assert.equal(await page.locator('.ai-important-block').count(),0);
  assert.equal(await page.locator('.knowledge-block').getByText('录音重点建议',{exact:true}).count(),0);
  assert.equal(await page.locator('.knowledge-block').getByText('查看重点依据',{exact:true}).count(),0);
  await page.locator('.knowledge-block').first().click();
  await page.getByRole('button',{name:'标为重点',exact:true}).click();
  await page.getByRole('button',{name:'取消重点',exact:true}).waitFor();
  assert.equal((await data()).blocks[0].important,1);
  assert.equal(await page.locator('mark[data-ai]').count(),0);
  await page.getByRole('button',{name:'取消重点',exact:true}).click();
  await page.locator('mark[data-ai]').waitFor();
  assert.equal((await data()).blocks[0].important,0);
  assert.deepEqual(errors,[]);
  fs.writeFileSync(path.join(output,'result.json'),JSON.stringify({ok:true,errors},null,2));
  console.log('PASS focus highlights stay inside the existing card; no new card');
  console.log('ARTIFACTS '+output);
 }catch(error){
  console.error(error.stack||error);
  if(page&&!page.isClosed())await page.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});
  process.exitCode=1;
 }finally{
  if(app){await app.evaluate(({BrowserWindow,app})=>{for(const window of BrowserWindow.getAllWindows())window.destroy();app.quit();}).catch(()=>{});await app.close().catch(()=>{});}
 }
})();
