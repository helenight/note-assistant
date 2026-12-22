const fs=require('node:fs'),path=require('node:path'),{chromium}=require('playwright');
(async()=>{
 const root=path.resolve(__dirname,'..'),location=JSON.parse(fs.readFileSync(path.join(root,'output/real-lesson-20261015/run-location.json'),'utf8'));
 const port=fs.readFileSync(path.join(location.library,'DevToolsActivePort'),'utf8').split('\n')[0],browser=await chromium.connectOverCDP('http://127.0.0.1:'+port),page=browser.contexts()[0].pages()[0];
 const result=await page.evaluate(async()=>{const old=await window.noteAssistant.getSettings();await window.noteAssistant.saveSettings({...old,onlineVerification:false});return {onlineVerification:false,automaticText:old.automaticText,automaticNotes:old.automaticNotes};});
 fs.writeFileSync(path.join(location.out,'verification-setting-change.json'),JSON.stringify({...result,at:new Date().toISOString(),reason:'Keep ongoing transcript job intact; later reference processing uses supplied source material without optional web search.'},null,2));console.log(JSON.stringify(result));process.exit(0);
})().catch(error=>{console.error(String(error));process.exit(1);});
