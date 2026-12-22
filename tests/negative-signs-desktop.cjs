const {_electron:electron}=require('playwright'),firstWindow=require('./electron-window.cjs');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'..'),output=path.join(root,'.test-artifacts','negative-signs-'+Date.now());fs.mkdirSync(output,{recursive:true});
const source=path.join(output,'课堂转写.txt');fs.writeFileSync(source,'静息膜电位为-70 mV。数量级为10^-3。神经调结传递信息，Ca2+进入细胞。');
const env={...process.env,NOTE_ASSISTANT_TEST_MODE:'1',NOTE_ASSISTANT_DATA_DIR:path.join(output,'library')};delete env.ELECTRON_RUN_AS_NODE;
let app,page;const checks=[],errors=[],check=name=>{checks.push(name);console.log('PASS',name);};
const req=(method,params={})=>page.evaluate(({method,params})=>window.noteAssistant.request(method,params),{method,params});
async function wait(fn){const began=Date.now();while(Date.now()-began<45000){if(await fn())return;await new Promise(r=>setTimeout(r,100));}throw Error('Timed out');}
(async()=>{try{
 app=await electron.launch(process.env.NOTE_ASSISTANT_TEST_EXE?{executablePath:process.env.NOTE_ASSISTANT_TEST_EXE,args:[],env,timeout:60000}:{args:[root],env,timeout:60000});page=await firstWindow(app);page.setDefaultTimeout(20000);page.on('pageerror',e=>errors.push(e.message));
 await app.evaluate(({BrowserWindow})=>{const w=BrowserWindow.getAllWindows()[0];w.webContents.setBackgroundThrottling(false);w.show();w.focus();});await page.getByRole('button',{name:'设置',exact:true}).waitFor();
 await app.evaluate(()=>{
  globalThis.__negativeCalls=0;globalThis.__negativeLecture=null;
  globalThis.fetch=async(url,options)=>{
   if(!url.endsWith('/chat/completions'))throw Error('Unexpected endpoint');
   globalThis.__negativeCalls++;const content=JSON.parse(options.body).messages[1].content;let result;
   if(content.includes('\n待校对片段：\n')){
    const parts=JSON.parse(content.split('\n待校对片段：\n')[1]);
    result={parts:parts.map(p=>({partId:p.partId,edits:[['-70 mV','70 mV','文字'],['10^-3','10-3','文字'],['神经调结','神经调节','文字'],['Ca2+','$\\mathrm{Ca}^{2+}$','符号公式']].map(([before,after,kind])=>({before,after,kind,occurrence:1,confidence:'较确定',reason:'模拟模型建议，包括故意删负号的错误建议',sourceIds:[]}))}))};
   }else if(content.includes('\n完整课堂转写：\n')){
    globalThis.__negativeLecture=JSON.parse(content.split('\n完整课堂转写：\n')[1]);const text=globalThis.__negativeLecture.map(s=>s.text).join('\n');
    if(!text.includes('-70 mV')||!text.includes('10^-3')||text.includes('改为“70 mV”')||text.includes('10-3'))throw Error('Unsafe numeric alternative entered note scope');
    result={topics:[{key:'topic-01',title:'膜电位与离子',section:'课堂知识',lectureSourceIds:globalThis.__negativeLecture.map(s=>s.id),allowedDetails:['保留负电位、数量级和离子电荷。'],unclearDetails:[]}]};
   }else if(content.includes('严格按课堂提纲生成完整知识卡片')){
    const s=globalThis.__negativeLecture[0];result={blocks:[{key:'topic-01',title:'膜电位与离子',section:'课堂知识',kind:'概念',text:'静息膜电位为 $-70\\,\\mathrm{mV}$。课堂给出的数量级为 $10^{-3}$，神经调节传递信息，并涉及 $\\mathrm{Ca}^{2+}$。',sourceIds:[s.id],lectureSourceIds:[s.id],relatedKeys:[],evidenceQuotes:[{sourceId:s.id,quote:'静息膜电位为-70 mV'}]}],summary:[{title:'复习摘要',text:'保留原始负号与数量级。',sourceIds:[s.id]}]};
   }else result={edits:[],missingBlocks:[]};
   return new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify(result)}}],usage:{prompt_tokens:500,completion_tokens:200}}),{status:200});
  };
 });
 const c=await req('course.create',{name:'公式负号保护'}),l=await req('lesson.create',{courseId:c.id,title:'负号自动校对'});
 await page.evaluate(()=>window.noteAssistant.saveSettings({automaticText:true,automaticNotes:true,onlineVerification:false,apiKey:'offline-negative-fixture'}));
 await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},source);
 await page.evaluate(id=>window.noteAssistant.importFiles(id),l.id);
 await wait(async()=>{const data=await req('lesson.get',{lessonId:l.id});if(data.automaticNotes?.state==='failed')throw Error(data.automaticNotes.error);return data.automaticNotes?.state==='ready';});
 const data=await req('lesson.get',{lessonId:l.id}),material=data.materials[0];assert.equal(material.pipeline.state,'ready');assert.equal(material.pipeline.applied,2);assert.match(material.segments[0].text,/-70 mV/);assert.match(material.segments[0].text,/10\^-3/);assert.match(material.segments[0].text,/神经调节/);assert.match(material.segments[0].text,/\\mathrm\{Ca\}\^\{2\+\}/);check('automatic proofreading preserves negative values and exponents while applying safe typo and formula formatting');
 const review=await req('proofread.list',{materialId:material.id}),edits=review.segments.flatMap(s=>s.edits);assert.equal(edits.filter(e=>e.state==='flagged').length,2);assert.equal(edits.filter(e=>e.state==='pending').length,0);assert(edits.filter(e=>e.state==='flagged').every(e=>e.reason.includes('正负号变化')));assert.equal(data.blocks.length,1);assert.match(JSON.stringify(data.blocks[0].content),/-70/);assert.match(JSON.stringify(data.blocks[0].content),/10\^\{-3\}/);check('protected suggestions remain visible and complete note generation continues without any user confirmation');
 await page.reload();await page.getByRole('combobox',{name:'选择课程',exact:true}).selectOption(c.id);await page.getByRole('button',{name:'负号自动校对',exact:true}).click();await page.getByRole('button',{name:'资料校对',exact:true}).click();
 const original=page.locator('.reference-text').first();await original.locator('del').first().waitFor();assert((await original.textContent()).includes('-70 mV'));assert((await original.textContent()).includes('待核验'));await page.getByText('此建议涉及数值或正负号变化',{exact:false}).first().waitFor();assert.equal(await page.getByRole('dialog').count(),0);await page.screenshot({path:path.join(output,'负号保护与校对建议.png')});check('review shows original negative text, highlighted alternatives and the explicit protection reason');
 await page.getByRole('button',{name:'详细笔记',exact:true}).click();await page.getByRole('heading',{name:'膜电位与离子',exact:true}).waitFor();const math=page.getByRole('math');assert((await math.allTextContents()).join('').includes('70'));assert.equal(await page.locator('.math-error').count(),0);await page.screenshot({path:path.join(output,'保留负号的知识卡片.png')});const fresh=await req('lesson.get',{lessonId:l.id});assert.match(JSON.stringify(fresh.blocks[0].content),/-70/);check('saved cards retain negative numbers and render valid formulas after reloading');
 assert.deepEqual(errors,[]);fs.writeFileSync(path.join(output,'results.json'),JSON.stringify({checks,errors,mockedCloud:true,realCloudSpend:0,packaged:Boolean(process.env.NOTE_ASSISTANT_TEST_EXE),userProfileChanged:false},null,2));console.log('ARTIFACTS',output);
 }catch(error){if(page&&!page.isClosed())await page.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});throw error;}finally{if(app){await app.evaluate(({BrowserWindow,app})=>{for(const w of BrowserWindow.getAllWindows())w.destroy();app.quit();}).catch(()=>{});await app.close().catch(()=>{});}}
})().catch(error=>{console.error(error);process.exitCode=1;});
