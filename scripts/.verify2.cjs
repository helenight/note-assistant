const {chromium}=require('playwright');
(async()=>{
 const b=await chromium.connectOverCDP('http://127.0.0.1:9222');
 const p=b.contexts()[0].pages()[0];p.setDefaultTimeout(30000);
 const lat=await p.evaluate(async()=>{
  const time=async(fn)=>{const a=performance.now();const r=await fn();return {ms:Math.round(performance.now()-a),data:r};};
  const full=await time(()=>window.noteAssistant.request('lesson.get',{lessonId:'a0ccee89c2e646afa60ae672f1643d60'}));
  const textMaterial=full.data.materials.find(m=>m.kind==='text');
  const scoped=await time(()=>window.noteAssistant.request('lesson.get',{lessonId:'a0ccee89c2e646afa60ae672f1643d60',segmentsFor:textMaterial.id}));
  return {fullMs:full.ms,scopedMs:scoped.ms,fullBytes:JSON.stringify(full.data).length,scopedBytes:JSON.stringify(scoped.data).length};
 });
 console.log('LATENCY',JSON.stringify(lat));
 const course=p.getByLabel('选择课程');
 if(await course.count())await course.selectOption({label:'动物生理学'});
 await p.waitForTimeout(1200);
 const lesson=p.getByRole('button',{name:'2 细胞与体液免疫应答',exact:true}).first();
 if(await lesson.count()){await lesson.click();await p.waitForTimeout(2000);}
 await p.getByRole('button',{name:'资料校对',exact:true}).click();
 await p.waitForTimeout(1500);
 console.log('markers',await p.getByText('录音时间标记').count(),'homework',await p.getByText('课程作业').count());
 await p.screenshot({path:require('node:path').join(__dirname,'..','verification','new-review.png')});
 await p.getByRole('button',{name:'设置',exact:true}).click();
 await p.waitForTimeout(800);
 const text=await p.locator('.settings-section').first().innerText();
 console.log('auto toggles present',/自动校对并分点整理|自动生成笔记与摘要/.test(text));
 await p.screenshot({path:require('node:path').join(__dirname,'..','verification','new-settings.png')});
 await b.close();
})();
