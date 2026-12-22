// Conservative proofreading of shadow transcripts (homophones, punctuation).
// Reads the encrypted key through the app, writes only to the output file.
const {_electron:electron}=require('playwright'),firstWindow=require('../tests/electron-window.cjs');
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'..');
const real=path.resolve(process.env.NOTE_ASSISTANT_REAL_LIBRARY||require('node:path').join(process.env.APPDATA||process.env.USERPROFILE||'.','学习笔记助手','library'));
const args=process.argv.slice(2);
function option(name,fallback){const index=args.indexOf(name);return index>=0?args[index+1]:fallback;}
const lectureFile=option('--lectures');
const out=option('--out');
const style=option('--style','proofread');
let app,page;
async function request(method,params={}){return page.evaluate(({method,params})=>window.noteAssistant.request(method,params),{method,params});}
async function close(){if(app){await app.evaluate(({BrowserWindow,app})=>{for(const w of BrowserWindow.getAllWindows())w.destroy();app.quit();}).catch(()=>{});await app.close().catch(()=>{});app=null;}}
function glossaryTerms(){
 const directory=path.join(real,'glossaries'),terms=[];
 let names=[];try{names=fs.readdirSync(directory);}catch{return terms;}
 for(const name of names){
  if(!name.endsWith('.json'))continue;
  try{
   const table=JSON.parse(fs.readFileSync(path.join(directory,name),'utf8'));
   for(const row of table.terms||[]){const value=String(row.zh||'').trim();if(value.length>=2&&value.length<=10)terms.push(value);}
  }catch{}
 }
 return [...new Set(terms)];
}
function present(text,terms){
 const body=text.replace(/\s+/g,'');
 return terms.filter(term=>body.includes(term.replace(/\s+/g,'')));
}
(async()=>{try{
 if(!lectureFile||!out)throw Error('缺少 --lectures 或 --out');
 const lectures=JSON.parse(fs.readFileSync(lectureFile,'utf8'));
 const all=glossaryTerms(),log=[];
 const env={...process.env,NOTE_ASSISTANT_TEST_MODE:'1',NOTE_ASSISTANT_DATA_DIR:real,NOTE_ASSISTANT_PAUSE_AUTOMATION:'1'};delete env.ELECTRON_RUN_AS_NODE;
 app=await electron.launch({args:[root],env,timeout:60000});page=await firstWindow(app);page.setDefaultTimeout(900000);await page.getByRole('button',{name:'设置',exact:true}).waitFor();
 const result={};
 for(const [lesson,entry] of Object.entries(lectures)){
  const raw=String(entry.text||''),terms=present(raw,all).slice(0,200);
  const started=Date.now();
  const cleaned=await request('pipeline.transcript_cleanup',{text:raw,glossary:terms,style});
  const hitsBefore=present(raw,all).length,hitsAfter=present(cleaned.text,all).length;
  result[lesson]={name:entry.name,text:cleaned.text,raw,metrics:{charsBefore:raw.length,charsAfter:String(cleaned.text||'').length,termsBefore:hitsBefore,termsAfter:hitsAfter,uncertain:(String(cleaned.text||'').match(/〔\?〕/g)||[]).length,chunks:cleaned.chunks,kept:cleaned.usage?.kept||0,cost:cleaned.cost,elapsedMs:Date.now()-started}};
  log.push({lesson,...result[lesson].metrics});
  fs.writeFileSync(out,JSON.stringify(result,null,1));
  console.log('DONE '+lesson+' '+(Date.now()-started)+'ms');
 }
 fs.writeFileSync(out.replace(/\.json$/,'')+'-log.json',JSON.stringify({log},null,2));
 console.log('CLEAN '+out);
}catch(error){console.error('FAILED '+error.message);process.exitCode=1;}
finally{await close();}})();
