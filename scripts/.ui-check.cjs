const {chromium}=require('playwright');
(async()=>{
 const b=await chromium.connectOverCDP('http://127.0.0.1:9222');
 const p=b.contexts()[0].pages()[0];p.setDefaultTimeout(30000);
 const course=p.getByLabel('选择课程');
 if(await course.count())await course.selectOption({label:'动物生理学'});
 await p.waitForTimeout(1500);
 const lesson=p.locator('.lesson-item').filter({hasText:'2 细胞与体液免疫应答'}).first();
 if(await lesson.count()){await lesson.click();await p.waitForTimeout(2500);}
 await p.getByRole('button',{name:'资料校对',exact:true}).click();
 await p.waitForTimeout(2000);
 console.log('markers',await p.getByText('录音时间标记').count(),'homework',await p.getByText('课程作业').count());
 await p.screenshot({path:require('node:path').join(__dirname,'..','verification','new-review.png')});
 await p.getByRole('button',{name:'设置',exact:true}).click();
 await p.waitForTimeout(900);
 const text=await p.locator('.settings-section').first().innerText();
 console.log('auto toggles',/自动校对并分点整理|自动生成笔记与摘要/.test(text));
 await p.screenshot({path:require('node:path').join(__dirname,'..','verification','new-settings.png')});
 await b.close();
})();
