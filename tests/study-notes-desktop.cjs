// Desktop end-to-end check for the default study_notes_v1 route.
// Real Electron + real Python worker; only the provider HTTP calls are mocked.
const {_electron:electron}=require('playwright');
const firstWindow=require('./electron-window.cjs');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..');
const output=path.join(root,'.test-artifacts','study-notes-desktop-'+Date.now());fs.mkdirSync(output,{recursive:true});
const library=path.join(output,'library');
const lecture=path.join(output,'课堂转写.txt');
const audio=path.join(output,'课堂录音.mp3');
fs.writeFileSync(audio,require('./audio-fixture.cjs')({vbr:true}));
const topics=['外膜受体TOM20','外膜通道TOM40','内膜通道TIM','基质导肽切除','分子伴侣作用','蛋白折叠限制','信号序列类型','过氧化物酶体信号','内质网信号肽','叶绿体转运','膜接触位点','转运能量条件'];
fs.writeFileSync(lecture,topics.map((title,index)=>`${title}第${index+1}段：TOM20识别导肽，TOM40形成通道，蛋白进入基质后导肽被切除。这一段还说明了膜转运的方向、条件和实验对照，属于课堂知识。`).join('\n\n'),'utf8');
const python=path.join(root,'.venv','Scripts','python.exe');
const seeded=JSON.parse(execFileSync(python,['-c',`
import json,sys
sys.path.insert(0,sys.argv[1])
from pathlib import Path
from worker.main import Store
store=Store(Path(sys.argv[2]))
course=store.create_course('细胞生物学')
lesson=store.create_lesson(course['id'],'细胞内蛋白分选','第一章')
material=store.import_material(lesson['id'],sys.argv[3])['materials'][0]
recording=store.import_material(lesson['id'],sys.argv[4])['materials'][-1]
mid=material['id']
store.dispatch('review.audio_link',dict(materialId=mid,audioId=recording['id']))
store.dispatch('review.timing',dict(segmentId=material['segments'][0]['id'],expectedVersion=1,start=.15,end=.65))
snap=store.dispatch('cloud.snapshot',dict(action='proofread',materialId=mid,automatic=True,handsFree=True))
job=store.dispatch('cloud.quote',dict(snapshot=snap,reserved=.1,model='fixture'))
store.dispatch('cloud.claim',dict(id=job['id']))
results=[]
for i,segment in enumerate(material['segments']):
    edits=[]
    for before,after in ([('识别','辨认'),('形成','构成')] if i==0 else [('通道','通路')] if i==1 else []):
        start=segment['text'].index(before)
        edits.append(dict(start=start,end=start+len(before),before=before,after=after,kind='文字',confidence='需确认',reason='请回听',sourceIds=[]))
    results.append(dict(segmentId=segment['id'],page=segment['page'],edits=edits))
    with store.db: store.db.execute('INSERT OR REPLACE INTO segment_sections VALUES(?,?,?)',(segment['id'],'第一节 细胞器',0))
store.dispatch('cloud.finish',dict(id=job['id'],result=dict(segments=results),cost=0))
store.dispatch('cloud.adopt',dict(id=job['id']))
store.dispatch('review.auto_apply',dict(materialId=mid))
store.dispatch('review.normalize_segments',dict(materialId=mid,items=[],confirmClean=True))
print(json.dumps({'lessonId':lesson['id'],'courseId':course['id'],'materialId':mid,'segmentIds':[segment['id'] for segment in material['segments']]},ensure_ascii=False))
store.db.close()
`,root,library,lecture,audio],{encoding:'utf8'}));
const env={...process.env,NOTE_ASSISTANT_TEST_MODE:'1',NOTE_ASSISTANT_DATA_DIR:library};delete env.ELECTRON_RUN_AS_NODE;
const checks=[],errors=[];let app,page;
const check=name=>{checks.push(name);console.log('PASS '+name);};
async function request(method,params={}){return page.evaluate(({method,params})=>window.noteAssistant.request(method,params),{method,params});}
async function wait(predicate,timeout=45000){const start=Date.now();while(Date.now()-start<timeout){if(await predicate())return;await new Promise(resolve=>setTimeout(resolve,100));}throw new Error('Timed out');}
(async()=>{
 try{
  app=await electron.launch(process.env.NOTE_ASSISTANT_TEST_EXE?{executablePath:process.env.NOTE_ASSISTANT_TEST_EXE,args:[],env,timeout:60000}:{args:[root],env,timeout:60000});
  page=await firstWindow(app);page.setDefaultTimeout(30000);page.on('pageerror',value=>errors.push(value.message));
  await page.getByRole('button',{name:'设置',exact:true}).waitFor();
  await page.evaluate(()=>window.noteAssistant.saveSettings({onlineVerification:false,automaticText:false,apiKey:'fake-key-for-study-notes-e2e'}));
  await app.evaluate((_electron,segmentIds)=>{
    const topics=['外膜受体TOM20','外膜通道TOM40','内膜通道TIM','基质导肽切除','分子伴侣作用','蛋白折叠限制','信号序列类型','过氧化物酶体信号','内质网信号肽','叶绿体转运','膜接触位点','转运能量条件'];
    const block=note=>{
      const number=Number(String(note.key).replace(/\D/g,''))||1;
      return {
        key:note.key,title:note.title,titleAnchor:note.title,kind:'概念',
        core:note.title+'的核心结论是课堂证据中的分选过程，必须保留方向、条件和结果。',
        sections:[
          {heading:'定义与条件',kind:'bullets',items:['TOM20识别N端导肽，TOM40形成外膜通道，TIM形成内膜通道，三者共同完成输入。','前体蛋白必须保持非折叠状态，分子伴侣帮助其通过狭窄的膜通道。']},
          {heading:'过程与结果',kind:'steps',items:['前体蛋白在细胞质基质中合成后结合分子伴侣，并被外膜受体识别。','蛋白经内外膜接触位点的通道进入基质，导肽被基质蛋白酶切除。']},
          {heading:'比较',kind:'table',columns:['维度','A','B'],rows:[['场所','细胞质','细胞核'],['方向','向内','向外']]},
          {heading:'过程',kind:'flow',items:['识别信号','停靠膜','转运入内']},
        ],
        terms:[{term:'TOM20',meaning:'线粒体外膜受体'}],example:{kind:'实验',text:'课堂用线粒体蛋白导入实验说明TOM40通道。'},
        confusion:'错误理解：所有信号都被切除 → 正确理解：过氧化物酶体PTS信号不切除 → 为什么：不同细胞器策略不同',
        cues:['TOM20做什么？','TOM40在哪里？','导肽何时切除？'],
        questions:[{q:'TOM20识别什么？',a:'识别线粒体前体蛋白的N端导肽。'},{q:'如果蛋白已经折叠会怎样？',a:'膜通道狭窄，折叠蛋白难以通过。'}],
        links:number<12?[{to:'n'+(number+1),type:'先修',reason:'下一步机制'}]:[],
        sourceIds:note.allowedSourceIds,doubts:[],
      };
    };
    const extras=cards=>{
      const ids=cards.flatMap(card=>card.sourceIds||[]);
      return {
        synthesis:['第一条总结','第二条总结','第三条总结','第四条总结','第五条总结'].map(text=>({text})),
        comparisons:[1,2,3,4].map(index=>({title:'对比'+index,target:'n'+index,left:'n'+index,right:'n'+(index+1),columns:['维度','对象A','对象B'],rows:[['信号','N端','C端'],['切除','是','否']],sourceIds:[ids[index-1]||ids[0]]})),
        confusions:Array.from({length:7},(_,index)=>({wrong:'错误'+index,right:'正确'+index,why:'原因'+index})),
        examQuestions:Array.from({length:8},(_,index)=>({type:'机制',question:'题目'+index,answer:'答案'+index,points:['得分点'],sourceIds:[ids[index]||ids[0]]})),
        reviewPlan:[['当天',10],['24小时内',20],['第3天',15],['第7天',15],['第21天',10]].map(([stage,minutes])=>({stage,minutes,task:'遮住正文复述'})),
      };
    };
    globalThis.__studyCalls={models:0};
    globalThis.fetch=async(url,options={})=>{
      if(!url.endsWith('/chat/completions'))throw new Error('Offline study fixture rejects '+url);
      globalThis.__studyCalls.models++;
      const body=JSON.parse(options.body),user=String(body.messages&&body.messages[1]&&body.messages[1].content||'');
      const parse=marker=>{const at=user.lastIndexOf(marker);if(at<0)return {};try{return JSON.parse(user.slice(at));}catch{return {};}};
      let result={items:[]};
      if(user.includes('{"lesson"')){
        result={throughLine:'蛋白靠信号序列被分选',bigQuestion:'细胞如何把蛋白送到正确位置？',questionChain:['信号是什么？'],
          notes:segmentIds.slice(0,12).map((id,index)=>({key:'n'+(index+1),title:topics[index],objective:'理解本段课堂内容',kind:'概念',sourceIds:[id]})),omissions:[]};
      }else if(user.includes('{"notes"')){
        result={blocks:(parse('{"notes"').notes||[]).map(block)};
      }else if(user.includes('{"synthesis"')){
        result=extras(parse('{"cards"').cards||[]);
      }else if(user.includes('{"cards"')){
        result={issues:[],edits:[],drops:[],coverage:[],linkFixes:[]};
      }else if(user.includes('{"nodes"')){
        result={nodes:topics.map((_,index)=>({key:'n'+(index+1),points:['要点'],relations:index<11?[{to:'n'+(index+2),type:'先修',reason:'下一步'}]:[]})),comparisons:[]};
      }else if(user.includes('{"titles"'))result={titles:[]};
      return new Response(JSON.stringify({usage:{prompt_tokens:100,completion_tokens:50},choices:[{finish_reason:'stop',message:{content:JSON.stringify(result)}}]}),{status:200,headers:{'Content-Type':'application/json'}});
    };
  },seeded.segmentIds);
  const button=(name,scope=page)=>scope.getByRole('button',{name,exact:true});
  const current=async()=>(await request('lesson.get',{lessonId:seeded.lessonId})).materials.find(m=>m.id===seeded.materialId);
  await page.getByLabel('选择课程',{exact:true}).selectOption(seeded.courseId);
  await button('细胞内蛋白分选').click();
  await button('资料校对').click();
  await page.getByLabel('选择校对资料',{exact:true}).selectOption(seeded.materialId);
  await page.getByLabel('只看需确认',{exact:false}).check();
  const row=i=>page.locator('#slide-review-'+seeded.segmentIds[i]);
  await button('回听本段',row(0)).click();
  await wait(()=>page.locator('audio').evaluate(a=>a.paused&&a.currentTime>=.65&&a.currentTime<1.1));
  check('录音定位并在本段结束处停止');
  await button('仅采用此条',row(0)).first().click();
  await button('采用建议并完成',row(0)).waitFor();
  let first=(await current()).segments[0];
  assert(!first.reviewed&&first.text.includes('辨认')&&first.text.includes('形成'));
  await button('忽略',row(0)).click();
  await row(0).locator('.proofread-suggestions').waitFor({state:'detached'});
  assert(!(await current()).segments[0].reviewed);
  await button('校对完成',row(0)).click();
  await wait(async()=>(await current()).segments[0].reviewed);
  await button('忽略',row(1)).click();
  await row(1).locator('.proofread-suggestions').waitFor({state:'detached'});
  assert(!(await current()).segments[1].reviewed);
  await assert.rejects(page.evaluate(id=>window.noteAssistant.prepareCloud({action:'notes',lessonId:id}),seeded.lessonId),/未确认/);
  assert.equal(await app.evaluate(()=>globalThis.__studyCalls.models),0);
  check('采用一条不丢其他建议，忽略后仍显示待确认，生成前拦截未核对段落');
  await button('逐段校对').click();
  const draft=page.getByLabel('校对文字',{exact:true});
  await draft.fill((await draft.inputValue())+'人工核对。');
  await button('校对完成').click();
  await wait(async()=>{const m=await current();return m.segments.every(s=>s.reviewed)&&m.segments[1].text.endsWith('人工核对。')&&m.pipeline.state==='ready';});
  check('人工修改、确认后课堂转写就绪');
  await button('笔记').click();
  await button('生成本课笔记').first().click();
  const send=button('发送资料并开始');
  await send.waitFor();
  await page.locator('.budget-preview').waitFor();
  assert.equal(await app.evaluate(()=>globalThis.__studyCalls.models),0);
  await button('取消',page.getByRole('dialog')).click();
  await wait(async()=>!(await request('lesson.get',{lessonId:seeded.lessonId})).automaticNotes);
  assert.equal(await app.evaluate(()=>globalThis.__studyCalls.models),0);
  check('手动生成先预览费用，取消不发送请求且可重新预览');
  await button('生成本课笔记').first().click();
  await send.click();
  await button('关闭',page.getByRole('dialog')).first().click();
  await wait(async()=>{
    const data=await request('lesson.get',{lessonId:seeded.lessonId});
    return data.blocks.length>=12;
  });
  const data=await request('lesson.get',{lessonId:seeded.lessonId});
  assert.equal(data.blocks.length,12,'12 atomic cards are saved');
  for(const block of data.blocks){
    const nodes=block.content.content;
    assert(nodes.some(node=>node.type==='table'),`${block.title} keeps a comparison table in the card body`);
    assert(nodes.some(node=>node.type==='paragraph'&&(node.attrs||{}).field==='flow'),`${block.title} keeps a flow paragraph in the card body`);
    assert(!nodes.some(node=>node.type==='noteDetails'&&(node.content||[]).some(child=>child.type==='table')),`${block.title} does not fold its table into noteDetails`);
    assert(!nodes.some(node=>node.type==='noteDetails'&&String((node.attrs||{}).title||'').includes('展开完整解释')),`${block.title} is not folded into expandable details`);
  }
  assert(data.blocks.some(item=>(item.links||[]).length>0),'automatic card links are stored');
  const jobs=(await request('cloud.list')).filter(j=>j.action==='notes');
  assert.equal(jobs.length,1);
  const job=await request('cloud.job',{id:jobs[0].id});
  const titles=(job.result&&job.result.summary||[]).map(item=>item.title);
  for(const title of ['本课总结','常见混淆','考试型自测','复习计划','覆盖与出处'])assert(titles.includes(title),title);
  assert.equal(job.result.quality.workflow,'study_notes_v1');
  assert.equal(job.result.quality.coverage.rate,1);
  assert(titles.includes('横向对比'),'横向对比');
  const summaryTab=page.getByRole('button',{name:'复习摘要',exact:true});
  await page.getByRole('button',{name:'复习',exact:true}).click();
  await summaryTab.waitFor();
  await summaryTab.click();
  await page.locator('.study-pack details').filter({hasText:'本课导航'}).locator('summary').click();
  await page.getByRole('heading',{name:'本课导航',exact:true}).waitFor();
  await page.getByRole('heading',{name:'横向对比',exact:true}).waitFor();
  await page.getByRole('heading',{name:'复习计划',exact:true}).waitFor();
  await page.getByRole('heading',{name:'覆盖与出处',exact:true}).waitFor();
  assert.equal(await page.locator('.study-pack').count(),1,'course-level study pack is rendered');
  assert.equal(await page.locator('.study-pack .knowledge-block').count(),0,'summary page has no per-card knowledge blocks');
  assert.equal(await page.locator('.study-pack .note-cue').count(),0,'summary page has no card recall cues');
  assert.equal(await page.locator('.study-pack .note-details').count(),0,'summary page has no card detail folds');
  assert.equal(await page.locator('.study-pack .note-callout-terms, .study-pack .note-callout-example, .study-pack .note-callout-confusion').count(),0,'summary page has no per-card term/example/confusion callouts');
  assert.equal(await page.locator('.study-pack .note-flow').count(),0,'summary page has no per-card flow blocks');
  await page.screenshot({path:path.join(output,'study-notes.png')});
  // Re-open the generated lesson from the sidebar so the notes view reloads the
  // cards saved by the direct IPC job above.
  await page.getByRole('button',{name:'细胞内蛋白分选',exact:true}).click();
  const table=page.locator('.knowledge-block .block-body table.study-note-table').first();
  await table.waitFor();
  assert.equal(await table.isVisible(),true,'comparison table is visible in the card body');
  const tableText=await table.innerText();
  assert(tableText.includes('细胞质')&&tableText.includes('细胞核'),'comparison table renders its cell text');
  const flow=page.locator('.knowledge-block .note-flow').first();
  await flow.waitFor();
  assert.equal(await flow.isVisible(),true,'flow is visible in the card body');
  const review=page.locator('.knowledge-block').first().locator('details.note-details').filter({has:page.locator('.note-cue')}).first();
  assert.equal(await review.getAttribute('open'),null,'review material is folded initially');
  const toggle=review.locator(':scope > summary');
  assert.equal(await toggle.innerText(),'复习材料');
  await toggle.click();
  const cue=review.locator('.note-cue');
  await cue.waitFor();
  assert.equal(await cue.isVisible(),true,'recall cues are visible in the card body');
  for(const field of ['terms','example','confusion']){
    const callout=page.locator(`.knowledge-block .block-body .note-callout-${field}`).first();
    await callout.waitFor();
    assert.equal(await callout.isVisible(),true,`${field} callout is visible in the card body`);
  }
  const folded=review.locator('details.note-details').first();
  await folded.waitFor();
  assert.equal(await folded.locator('summary').count(),1,'self-test answer is folded under a summary');
  assert.equal(await folded.getAttribute('open'),null,'self-test answer starts collapsed');
  assert.equal((await folded.locator('.note-details-content').textContent()).includes('识别线粒体前体蛋白的N端导肽。'),true,'self-test answer text lives inside the hidden details content');
  await folded.locator('summary').click();
  assert.equal(await folded.locator('.note-details-content').isVisible(),true);
  await folded.locator('summary').click();
  assert.equal(await folded.locator('.note-details-content').isVisible(),false);
  assert.equal(await page.locator('.knowledge-block details.note-details:not([open])').count()>0,true,'folded details exist inside the card body');
  await page.screenshot({path:path.join(output,'study-notes-detail.png')});
  check('study_notes_v1 通过现有桌面 IPC 生成并保存 12 张原子笔记');
  check('详细笔记正文直接渲染表格与箭头流程，术语、例子、混淆与回忆线索可见');
  check('自测答案保存在未展开的 details 中，摘要页不折叠正文');
  check('复习摘要页保持全课级：无逐卡学习笔记，导航、对比、复习计划与覆盖齐全');
  check('自动卡片链接写入 card_links 并在 lesson.get 中可用');
  assert.deepEqual(errors,[]);check('研究笔记桌面流程无脚本错误');
  fs.writeFileSync(path.join(output,'result.json'),JSON.stringify({checks,passed:checks.length,errors,offline:true,models:await app.evaluate(()=>globalThis.__studyCalls.models)},null,2));
  console.log('ARTIFACTS '+output);
 }catch(error){
  console.error(error.stack);if(page&&!page.isClosed())await page.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});
  fs.writeFileSync(path.join(output,'failure.json'),JSON.stringify({checks,errors,error:String(error)},null,2));process.exitCode=1;
 }finally{if(app){await app.evaluate(({BrowserWindow,app})=>{for(const window of BrowserWindow.getAllWindows())window.destroy();app.quit();}).catch(()=>{});await app.close().catch(()=>{});}}
})();
