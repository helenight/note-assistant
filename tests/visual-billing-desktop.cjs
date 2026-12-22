const {_electron:electron}=require('playwright'),firstWindow=require('./electron-window.cjs');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),output=path.join(root,'.test-artifacts','v038-'+Date.now());fs.mkdirSync(output,{recursive:true});
const deck=path.join(output,'图片与原生图表.pptx');
execFileSync(path.join(root,'.venv/Scripts/python.exe'),['-c',[
 'from pptx import Presentation','from pptx.chart.data import CategoryChartData','from pptx.enum.chart import XL_CHART_TYPE','from pptx.util import Inches','from PIL import Image','from pathlib import Path','import sys',
 'target=Path(sys.argv[1]); png=target.with_suffix(".png"); Image.new("RGB",(800,400),"#eff2fa").save(png)',
 'p=Presentation(); s=p.slides.add_slide(p.slide_layouts[6]); s.shapes.add_textbox(Inches(.2),Inches(.2),Inches(5),Inches(.6)).text="课堂已有内容：受体与配体"',
 's.shapes.add_picture(str(png),Inches(.2),Inches(1),width=Inches(4))',
 'd=CategoryChartData();d.categories=["对照","实验"];d.add_series("响应值",[10,25]);s.shapes.add_chart(XL_CHART_TYPE.COLUMN_CLUSTERED,Inches(5),Inches(1),Inches(4),Inches(3),d);p.save(target)',
].join('\n'),deck]);
const env={...process.env,NOTE_ASSISTANT_TEST_MODE:'1',NOTE_ASSISTANT_DATA_DIR:path.join(output,'library')};delete env.ELECTRON_RUN_AS_NODE;
let app,page;const checks=[],errors=[];const check=name=>{checks.push(name);console.log('PASS',name);};
const req=(method,params={})=>page.evaluate(({method,params})=>window.noteAssistant.request(method,params),{method,params});
async function wait(fn){const start=Date.now();while(Date.now()-start<45000){if(await fn())return;await new Promise(r=>setTimeout(r,100));}throw Error('Timed out');}
(async()=>{try{
 app=await electron.launch(process.env.NOTE_ASSISTANT_TEST_EXE?{executablePath:process.env.NOTE_ASSISTANT_TEST_EXE,args:[],env,timeout:60000}:{args:[root],env,timeout:60000});page=await firstWindow(app);page.setDefaultTimeout(30000);page.on('pageerror',error=>errors.push(error.message));
 await app.evaluate(({BrowserWindow})=>{const w=BrowserWindow.getAllWindows()[0];w.webContents.setBackgroundThrottling(false);w.show();w.focus();});
 await page.getByRole('button',{name:'设置',exact:true}).waitFor();
 await app.evaluate(()=>{
  globalThis.__visualCalls=0;globalThis.__webCalls=0;globalThis.fetch=async(url,options)=>{
   const body=JSON.parse(options.body);let result;
   if(url.endsWith('/generation')){
    globalThis.__webCalls++;if(!url.endsWith('/multimodal-generation/generation')||body.model!=='deepseek-v4.1-flash-1214')throw Error('Unexpected search route or model');
    if(!body.parameters.enable_search||!body.parameters.search_options.enable_source)throw Error('Search not enabled');
    if(!body.input.messages.every(message=>Array.isArray(message.content)&&typeof message.content[0].text==='string'))throw Error('Flash native messages must carry text arrays');
    const content=body.input.messages[1].content[0].text,proof=content.includes('\n待校对片段：\n');const parts=JSON.parse(content.split(proof?'\n待校对片段：\n':'\n待整理片段：\n')[1]);result={parts:parts.map(part=>({partId:part.partId,...(proof?{edits:[]}:{text:part.text})}))};
    return new Response(JSON.stringify({output:{choices:[{finish_reason:'stop',message:{content:JSON.stringify(result)}}],search_info:{search_results:[{index:1,title:'测试核验来源（模拟）',url:'https://example.edu/fixture'}]}},usage:{input_tokens:500,output_tokens:100,plugins:{search:{count:1}}}}),{status:200});
   }
   if(!url.endsWith('/chat/completions'))throw Error('Unexpected endpoint');
   const content=body.messages[1].content;
   if(Array.isArray(content)){
    globalThis.__visualCalls++;const ids=content.filter(item=>item.type==='text').map(item=>/imageId：([^；]+)/.exec(item.text)?.[1]).filter(Boolean);
    if(!content.some(item=>item.type==='image_url'&&item.image_url.url.startsWith('data:image/jpeg;base64,')))throw Error('No actual image');
    result={figures:ids.map(imageId=>({imageId,text:'模拟识别图示：受体与配体的对应关系，图中的箭头与标注已保留。'}))};
   }else if(content.includes('\n待整理片段：\n')){const parts=JSON.parse(content.split('\n待整理片段：\n')[1]);result={parts:parts.map(part=>({partId:part.partId,text:part.text}))};}
   else throw Error('Unexpected prompt');
   return new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify(result)}}],usage:{prompt_tokens:500,completion_tokens:100}}),{status:200});
  };
 });
 const c=await req('course.create',{name:'图表和账单界面测试'}),l=await req('lesson.create',{courseId:c.id,title:'图表识别测试'});
 await page.evaluate(()=>window.noteAssistant.saveSettings({automaticText:true,automaticNotes:false,onlineVerification:true,apiKey:'offline-visual-fixture'}));
 await app.evaluate(({dialog},filename)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[filename]});},deck);
 await page.evaluate(lessonId=>window.noteAssistant.importFiles(lessonId),l.id);
 await wait(async()=>{const rows=await req('pipeline.list',{lessonId:l.id});return rows.length&&rows.every(row=>row.state==='ready');});
 const data=await req('lesson.get',{lessonId:l.id});const material=data.materials[0];
 assert.equal(material.visualInfo.nativeCharts,1);assert.equal(material.visualInfo.needsRecognition,0);assert(material.segments[0].text.includes('模拟识别图示'));assert(material.segments[0].text.includes('| 实验 | 25 |'));check('PPTX image recognition preserves native chart data and finishes without page confirmation');
 const jobs=await req('cloud.list',{target:l.id});const proof=jobs.find(job=>job.action==='proofread');assert.equal(proof.result.verificationSources[0].url,'https://example.edu/fixture');assert.equal(proof.result.onlineVerification,true);check('automatic proofreading uses online verification and stores only returned sources');
 await page.reload();await page.getByRole('combobox',{name:'选择课程',exact:true}).selectOption(c.id);await page.getByRole('button',{name:'图表识别测试',exact:true}).click();
 await page.getByRole('button',{name:'资料校对',exact:true}).click();await page.getByText('已直接提取 1 个原生图表',{exact:false}).waitFor();check('review screen reports chart and image coverage');
 await page.screenshot({path:path.join(output,'图片图表识别.png')});
 await page.getByRole('button',{name:'设置',exact:true}).click();await page.getByText('本机累计费用估算',{exact:false}).waitFor();await page.getByText('费用未确定 · 估算上限',{exact:false}).waitFor();check('settings separates actual invoice, known estimates and task reserves');
 const summary=page.locator('.billing-summary');await summary.locator('summary').click();await page.getByLabel('控制台本月累计费用',{exact:true}).fill('1.83');await page.getByLabel('已确认是本月北京地域全部模型的累计费用',{exact:true}).check();await page.getByRole('button',{name:'记录账单金额',exact:true}).click();await wait(async()=>(await req('cloud.budget')).billAmount===1.83);assert.equal((await req('cloud.budget')).unreconciledEstimate,0);check('monthly invoice recording preserves historical job estimates and imposes no usage limit');
 await summary.scrollIntoViewIfNeeded();await page.screenshot({path:path.join(output,'账单与预留拆分.png')});
 assert.equal(errors.length,0);fs.writeFileSync(path.join(output,'results.json'),JSON.stringify({checks,errors,mockedCloud:true,realCloudSpend:0,packaged:Boolean(process.env.NOTE_ASSISTANT_TEST_EXE)},null,2));console.log('ARTIFACTS',output);
 }finally{if(app){await app.evaluate(({BrowserWindow,app})=>{for(const w of BrowserWindow.getAllWindows())w.destroy();app.quit();}).catch(()=>{});await app.close().catch(()=>{});}}
})().catch(error=>{console.error(error);process.exitCode=1;});
