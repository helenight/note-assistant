// Run AI pre-proofreading for selected lessons through the real app cloud path.
const path=require('node:path'),fs=require('node:fs');
const {_electron:electron}=require('playwright');
const firstWindow=require('../tests/electron-window.cjs');
const root=path.resolve(__dirname,'..');
const library=require('node:path').join(process.env.APPDATA||process.env.USERPROFILE||'.','学习笔记助手','library');
const out=path.join(root,'verification','preproof-'+new Date().toISOString().replace(/[:.]/g,'-')+'.json');
const lessons=[
 {lessonId:'98a014d594f149398185812f97572ddf',title:'3 免疫平衡与免疫调节',materialIds:[]},
 {lessonId:'a1eba4c0053141d5a0d68c858351adab',title:'物质的跨膜运输',materialIds:[]},
 {lessonId:'5609eb211c5f434ca8572f59fa7922df',title:'细胞内膜系统',materialIds:[]},
 {lessonId:'cbb8641186e8462790b4d75f1873fa51',title:'细胞内蛋白分选',materialIds:[]},
 {lessonId:'51b1455a8d354ae6b54381a66b5b6081',title:'细胞内部结构',materialIds:[]},
];
let app,page;
const request=(method,params={})=>page.evaluate(({method,params})=>window.noteAssistant.request(method,params),{method,params});
async function close(){if(app){await app.evaluate(({BrowserWindow,app})=>{for(const w of BrowserWindow.getAllWindows())w.destroy();app.quit();}).catch(()=>{});await app.close().catch(()=>{});app=null;}}
(async()=>{const report={started:new Date().toISOString(),lessons:[]};try{
 app=await electron.launch({args:[root],env:{...process.env,NOTE_ASSISTANT_TEST_MODE:'1',NOTE_ASSISTANT_DATA_DIR:library},timeout:90000});
 page=await app.firstWindow();page.setDefaultTimeout(1800000);await page.getByRole('button',{name:'设置',exact:true}).waitFor();
 for(const target of lessons){
  const before=await request('lesson.get',{lessonId:target.lessonId});
  const ids=before.materials.filter(m=>m.materialRole?.role==='lecture'&&m.segments.some(s=>(s.text||'').trim())).map(m=>m.id);
  const entry={title:target.title,lessonId:target.lessonId,materialIds:ids,before:{segments:before.materials.filter(m=>ids.includes(m.id)).reduce((n,m)=>n+m.segments.length,0)}};
  report.lessons.push(entry);fs.writeFileSync(out,JSON.stringify(report,null,1));
  try{
   entry.auto=await request('pipeline.auto_prep',{lessonId:target.lessonId,materialIds:ids});
   const after=await request('lesson.get',{lessonId:target.lessonId});
   entry.materials=ids.map(id=>{const m=after.materials.find(x=>x.id===id);return{id,name:m.name,segments:m.segments.length,reviewed:m.segments.filter(s=>s.reviewed).length,pending:m.segments.filter(s=>!s.reviewed).length,status:m.status};});
  }catch(error){entry.error=String(error.message||error);}
  fs.writeFileSync(out,JSON.stringify(report,null,1));
  console.log('DONE '+target.title+' '+(entry.error||'ok'));
 }
 }catch(error){report.fatal=String(error&&error.message||error);}finally{report.finished=new Date().toISOString();fs.writeFileSync(out,JSON.stringify(report,null,1));console.log('REPORT '+out);await close();}})();
