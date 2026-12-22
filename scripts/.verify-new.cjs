const {chromium}=require('playwright');
(async()=>{
 const b=await chromium.connectOverCDP('http://127.0.0.1:9222');
 const p=b.contexts()[0].pages()[0];p.setDefaultTimeout(30000);
 const lat=await p.evaluate(async()=>{
  const t=async(fn)=>{const a=performance.now();const r=await fn();return [Math.round(performance.now()-a),r];};
  const [full,d]=await t(()=>window.noteAssistant.request('lesson.get',{lessonId:'a0ccee89c2e646afa60ae672f1643d60'}));
  const [scoped]=await t(()=>window.noteAssistant.request('lesson.get',{lessonId:'a0ccee89c2e646afa60ae672f1643d60',segmentsFor:d.materials.find(m=>m.kind==='text').id}));
  return {full,scoped};
 });
 console.log('latency ms',JSON.stringify(lat));
 await p.getByRole('button',{name:'设置',exact:true}).click();
 await p.waitForTimeout(800);
 const text=await p.locator('.settings-section').first().innerText();
 console.log('has auto toggles',/自动校对并分点整理|自动生成笔记与摘要/.test(text));
 await p.locator('.settings-section').screenshot({path:require('node:path').join(__dirname,'..','verification','new-settings.png')}).catch(()=>{});
 await p.keyboard.press('Escape');
 await p.waitForTimeout(400);
 await p.getByRole('button',{name:'资料校对',exact:true}).click();
 await p.waitForTimeout(1500);
 await p.screenshot({path:require('node:path').join(__dirname,'..','verification','new-review.png')});
 console.log('markers panel',await p.getByText('录音时间标记').count(),'homework',await p.getByText('课程作业').count());
 await b.close();
})();
