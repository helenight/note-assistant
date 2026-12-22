// Build a blind scoring packet: production cards and P5.1 shadow cards from the
// same lessons, stripped of their origin and shuffled. The shadow route creates
// no job and adopts nothing; only the packet and the sealed key are written.
const {_electron:electron}=require('playwright'),firstWindow=require('../tests/electron-window.cjs');
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..');
const real=path.resolve(process.env.NOTE_ASSISTANT_REAL_LIBRARY||require('node:path').join(process.env.APPDATA||process.env.USERPROFILE||'.','学习笔记助手','library'));
const stamp=new Date().toISOString().replace(/[:.]/g,'-');
const directory=path.join(root,'verification','blind-eval-'+stamp);
const targets=process.argv.slice(2).length?process.argv.slice(2):['细胞内部结构','循环1','肌细胞的收缩'];
const backup=path.join(real,'backups','before-blind-'+stamp+'.sqlite3');
let app,page;const log=[];
function write(){fs.writeFileSync(path.join(directory,'log.json'),JSON.stringify({started:stamp,targets,backup,log},null,2));}
async function request(method,params={}){return page.evaluate(({method,params})=>window.noteAssistant.request(method,params),{method,params});}
async function close(){if(app){await app.evaluate(({BrowserWindow,app})=>{for(const w of BrowserWindow.getAllWindows())w.destroy();app.quit();}).catch(()=>{});await app.close().catch(()=>{});app=null;}}
function textOf(node){
 if(!node||typeof node!=='object')return '';
 if(node.type==='noteDetails')return '';
 if(node.type==='text')return String(node.text||'');
 return (node.content||[]).map(textOf).join(node.type==='doc'?'\n':'');
}
function isFallback(value){return /^本单元整理未完整返回|^本单元自动写作未完成/.test(String(value).trim());}
// Deterministic shuffle so the packet can be regenerated from the same key.
function seeded(seed){let value=seed>>>0;return()=>{value=(value*1664525+1013904223)>>>0;return value/4294967296;};}
(async()=>{try{
 fs.mkdirSync(directory,{recursive:true});
 const copy=spawnSync(process.execPath,[path.join(root,'scripts','python.cjs'),path.join(root,'scripts','copy-library.py'),'--source',path.join(real,'courses.sqlite3'),'--target',backup],{encoding:'utf8'});
 if(copy.status!==0)throw Error('备份资料库失败：'+String(copy.stderr||copy.stdout).slice(0,400));
 const env={...process.env,NOTE_ASSISTANT_TEST_MODE:'1',NOTE_ASSISTANT_DATA_DIR:real,NOTE_ASSISTANT_PAUSE_AUTOMATION:'1'};delete env.ELECTRON_RUN_AS_NODE;
 app=await electron.launch({args:[root],env,timeout:60000});page=await firstWindow(app);page.setDefaultTimeout(60000);await page.getByRole('button',{name:'设置',exact:true}).waitFor();
 const overview=await request('overview'),byTitle=new Map();
 for(const c of overview.courses)for(const l of c.lessons)byTitle.set(l.title,l);
 const items=[],key=[],lectures={};
 for(const target of targets){
  const lesson=byTitle.get(target)||overview.courses.flatMap(c=>c.lessons).find(l=>l.id===target);
  if(!lesson)throw Error('找不到课次：'+target);
  const data=await request('lesson.get',{lessonId:lesson.id});
  const production=data.blocks.filter(block=>!isFallback(textOf(block.content))).map(block=>({title:block.title,kind:block.kind||'',text:textOf(block.content)}));
  // One lecture excerpt per lesson, identical for every card, so coverage and
  // fidelity can be judged without revealing which pipeline wrote the card.
  const lectureMaterial=(data.materials||[]).find(material=>(material.materialRole||{}).role==='lecture'&&(material.segments||[]).some(segment=>String(segment.text||'').trim()))
    ||(data.materials||[]).find(material=>material.kind==='text'&&(material.segments||[]).some(segment=>String(segment.text||'').trim()));
  const lectureText=(lectureMaterial?.segments||[]).map(segment=>String(segment.text||'')).join('\n').replace(/\n{3,}/g,'\n\n');
  lectures[lesson.title]={name:lectureMaterial?lectureMaterial.name:'',text:lectureText};
  log.push({at:new Date().toISOString(),event:'lesson',lesson:lesson.title,production:production.length,lectureChars:lectureText.length});
  write();
  const started=Date.now();
  const shadowResult=await request('pipeline.notes_shadow',{lessonId:lesson.id});
  const shadow=shadowResult.blocks.map(block=>({title:block.title,kind:block.kind||'',text:String(block.text||'')}));
  log.push({at:new Date().toISOString(),event:'shadow',lesson:lesson.title,cards:shadow.length,cost:shadowResult.cost,usage:shadowResult.usage,quality:shadowResult.quality,elapsedMs:Date.now()-started});
  write();
  for(const [origin,cards] of [['production',production],['shadow',shadow]]){
   for(const card of cards)items.push({lesson:lesson.title,origin,title:card.title,kind:card.kind,text:card.text});
  }
 }
 const random=seeded(20261025);
 const order=items.map((item,index)=>({item,index}));
 for(let i=order.length-1;i>0;i--){const j=Math.floor(random()*(i+1));[order[i],order[j]]=[order[j],order[i]];}
 const packet=order.map(({item,index},position)=>{
  const id='C'+String(position+1).padStart(3,'0');
  key.push({id,lesson:item.lesson,origin:item.origin,index});
  return {id,lesson:item.lesson,title:item.title,kind:item.kind,text:item.text};
 });
 fs.writeFileSync(path.join(directory,'packet.json'),JSON.stringify({stamp,lectures,items:packet},null,1));
 fs.writeFileSync(path.join(directory,'key.json'),JSON.stringify({stamp,key},null,1));
 log.push({at:new Date().toISOString(),event:'packet',items:packet.length,production:items.filter(i=>i.origin==='production').length,shadow:items.filter(i=>i.origin==='shadow').length});
 write();
 console.log('PACKET '+path.join(directory,'packet.json'));
}catch(error){log.push({at:new Date().toISOString(),event:'error',error:error.message});write();console.error('FAILED '+error.message);process.exitCode=1;}
finally{await close();}})();
