const fs=require('node:fs'),path=require('node:path'),{chromium}=require('playwright');
(async()=>{const root=path.resolve(__dirname,'..'),location=JSON.parse(fs.readFileSync(path.join(root,'output/real-lesson-20261015/run-location.json'),'utf8')),port=fs.readFileSync(path.join(location.library,'DevToolsActivePort'),'utf8').split('\n')[0];
 const browser=await chromium.connectOverCDP('http://127.0.0.1:'+port),page=browser.contexts()[0].pages()[0];
 const data=await page.evaluate(async lessonId=>{const d=await window.noteAssistant.request('lesson.get',{lessonId}),m=d.materials.find(m=>m.kind==='text');return window.noteAssistant.request('proofread.list',{materialId:m.id});},location.lessonId);
 fs.writeFileSync(path.join(root,'verification/real-lesson-20261015/proofread-review.json'),JSON.stringify(data,null,2));const counts={};for(const s of data.segments)for(const e of s.edits)counts[e.state]=(counts[e.state]||0)+1;console.log(JSON.stringify({counts,unresolved:data.unresolved,segments:data.segments.length}));process.exit(0);
})().catch(error=>{console.error(String(error));process.exit(1);});
