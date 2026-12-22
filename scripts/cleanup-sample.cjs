// One-chunk readability check for the normalize style (costs about ¥0.01).
const {_electron:electron}=require('playwright'),firstWindow=require('../tests/electron-window.cjs');
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'..');
const real=path.resolve(process.env.NOTE_ASSISTANT_REAL_LIBRARY||require('node:path').join(process.env.APPDATA||process.env.USERPROFILE||'.','学习笔记助手','library'));
const file=process.argv[2],style=process.argv[3]||'normalize';
let app,page;
async function request(method,params={}){return page.evaluate(({method,params})=>window.noteAssistant.request(method,params),{method,params});}
(async()=>{try{
 const raw=fs.readFileSync(file,'utf8').slice(0,1200);
 const env={...process.env,NOTE_ASSISTANT_TEST_MODE:'1',NOTE_ASSISTANT_DATA_DIR:real,NOTE_ASSISTANT_PAUSE_AUTOMATION:'1'};delete env.ELECTRON_RUN_AS_NODE;
 app=await electron.launch({args:[root],env,timeout:60000});page=await firstWindow(app);page.setDefaultTimeout(300000);await page.getByRole('button',{name:'设置',exact:true}).waitFor();
 const result=await request('pipeline.transcript_cleanup',{text:raw,style,glossary:[]});
 fs.writeFileSync(path.join(root,'.test-artifacts','cleanup-sample.json'),JSON.stringify({raw,out:result.text,usage:result.usage,cost:result.cost},null,2));
 console.log('RAW\n'+raw.slice(0,400)+'\n---\nOUT\n'+String(result.text).slice(0,400));
}catch(error){console.error('FAILED '+error.message);process.exitCode=1;}
finally{if(app){await app.evaluate(({BrowserWindow,app})=>{for(const w of BrowserWindow.getAllWindows())w.destroy();app.quit();}).catch(()=>{});await app.close().catch(()=>{});}}})();
