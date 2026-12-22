// Compare a saved legacy qwen3 transcript with qwen-audio-3.1 (+ course
// hotwords) on the same recording. The legacy model is retired and cannot be
// called for a new upload, so pass --legacy-text <file> for comparisons.
// Nothing is written to the library: the shadow call neither creates a job nor
// adopts a transcript.
const {_electron:electron}=require('playwright'),firstWindow=require('../tests/electron-window.cjs');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const root=path.resolve(__dirname,'..');
const real=path.resolve(process.env.NOTE_ASSISTANT_REAL_LIBRARY||path.join(process.env.APPDATA||path.join(os.homedir(),'AppData','Roaming'),'学习笔记助手','library'));
const stamp=new Date().toISOString().replace(/[:.]/g,'-');
const reportPath=path.join(root,'verification','asr-shadow-'+stamp+'.json');
const args=process.argv.slice(2);
function option(name,fallback){const index=args.indexOf(name);return index>=0?args[index+1]:fallback;}
const targets=args.filter((value,index)=>!value.startsWith('--')&&!String(args[index-1]||'').startsWith('--'));
const models=option('--models','new').split(',').map(value=>value.trim()).filter(Boolean);
const legacyText=option('--legacy-text','');
if(models.includes('legacy'))throw Error('旧 qwen3 语音模型已停用；请用 --legacy-text 提供已保存的旧稿文本');
if(!targets.length)targets.push('肌细胞的收缩');
const LEGACY='qwen3-asr-flash-filetrans',NEW='qwen-audio-3.1-asr-flash-filetrans';
const glossaryPath=path.join(root,'verification','term-tables','动物生理学.json');
let app,page;const log=[];
function write(){fs.writeFileSync(reportPath,JSON.stringify({library:real,targets,started:stamp,models:{legacy:LEGACY,next:NEW},glossary:glossaryPath,log},null,2));}
async function request(method,params={}){return page.evaluate(({method,params})=>window.noteAssistant.request(method,params),{method,params});}
async function close(){if(app){await app.evaluate(({BrowserWindow,app})=>{for(const w of BrowserWindow.getAllWindows())w.destroy();app.quit();}).catch(()=>{});await app.close().catch(()=>{});app=null;}}
function normalise(value){return String(value||'').replace(/[\s，。、；：.!?,;:'"“”‘’()（）\[\]【】]/g,'');}
function shingles(value,size=3){const text=normalise(value);const set=new Set();for(let i=0;i+size<=text.length;i++)set.add(text.slice(i,i+size));return set;}
function similarity(a,b){if(!a.size&&!b.size)return 1;let inter=0;for(const item of a)if(b.has(item))inter++;return inter/Math.max(1,a.size+b.size-inter);}
function glossaryTerms(){
 try{
  const table=JSON.parse(fs.readFileSync(glossaryPath,'utf8'));
  const terms=(table.terms||[]).map(row=>row.zh).filter(value=>typeof value==='string'&&value.length>=2&&value.length<=10);
  return [...new Set(terms)];
 }catch{return [];}
}
function recall(text,terms){
 const body=normalise(text),found=[];
 for(const term of terms)if(body.includes(normalise(term)))found.push(term);
 return found;
}
(async()=>{try{
 if(!fs.existsSync(path.join(real,'provider-key.enc')))throw Error('本机没有保存 API 密钥');
 const env={...process.env,NOTE_ASSISTANT_TEST_MODE:'1',NOTE_ASSISTANT_DATA_DIR:real,NOTE_ASSISTANT_PAUSE_AUTOMATION:'1'};delete env.ELECTRON_RUN_AS_NODE;
 app=await electron.launch({args:[root],env,timeout:60000});page=await firstWindow(app);page.setDefaultTimeout(60000);await page.getByRole('button',{name:'设置',exact:true}).waitFor();
 const overview=await request('overview'),byTitle=new Map();
 for(const c of overview.courses)for(const l of c.lessons)byTitle.set(l.title,l);
 const terms=glossaryTerms();
 log.push({at:new Date().toISOString(),event:'glossary',terms:terms.length});
 for(const target of targets){
  const lesson=byTitle.get(target)||overview.courses.flatMap(c=>c.lessons).find(l=>l.id===target);
  if(!lesson)throw Error('找不到课次：'+target);
  const data=await request('lesson.get',{lessonId:lesson.id});
  const audio=(data.materials||[]).find(material=>material.kind==='audio');
  if(!audio)throw Error('本课没有录音：'+target);
  log.push({at:new Date().toISOString(),event:'lesson',lesson:lesson.title,lessonId:lesson.id,materialId:audio.id,name:audio.name});
  write();
  const runs={};
  if(legacyText&&!models.includes('legacy'))runs[LEGACY]={text:fs.readFileSync(legacyText,'utf8'),sentences:[],seconds:0};
  for(const model of [NEW]){
   const started=Date.now();
   log.push({at:new Date().toISOString(),event:'start',model});
   const result=await request('pipeline.asr_shadow',{materialId:audio.id,model});
   runs[model]=result;
   fs.writeFileSync(reportPath.replace(/\.json$/,'')+'-'+model+'.txt',String(result.text||''));
   const found=recall(result.text,terms);
   log.push({at:new Date().toISOString(),event:'done',model,seconds:result.seconds,sentences:(result.sentences||[]).length,chars:Array.from(normalise(result.text)).length,terms:found.length,cost:result.cost,estimatedCost:result.estimatedCost,elapsedMs:Date.now()-started,sample:Array.from(String(result.text||'')).slice(0,400).join('')});
   write();
  }
  const legacy=runs[LEGACY],next=runs[NEW];
  if(!next)throw Error('未取得新模型转写');
  if(legacy){
   const legacyTerms=new Set(recall(legacy.text,terms)),nextTerms=new Set(recall(next.text,terms));
   log.push({at:new Date().toISOString(),event:'compare',lesson:lesson.title,
    similarity:similarity(shingles(legacy.text),shingles(next.text)),
    terms:{legacy:legacyTerms.size,next:nextTerms.size,onlyNext:[...nextTerms].filter(t=>!legacyTerms.has(t)),onlyLegacy:[...legacyTerms].filter(t=>!nextTerms.has(t))},
    chars:{legacy:Array.from(normalise(legacy.text)).length,next:Array.from(normalise(next.text)).length},
    sentences:{legacy:legacy.sentences.length,next:next.sentences.length}});
  }else log.push({at:new Date().toISOString(),event:'compare-skipped',lesson:lesson.title,reason:'未提供 --legacy-text，已保存新模型影子转写'});
  write();
 }
 console.log('REPORT '+reportPath);
}catch(error){log.push({at:new Date().toISOString(),event:'error',error:error.message});write();console.error('FAILED '+error.message);process.exitCode=1;}
finally{await close();}})();
