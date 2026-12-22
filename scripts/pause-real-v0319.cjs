// Pause scheduling in the owned test library; in-flight responses may finish.
const {chromium}=require('playwright'),fs=require('node:fs'),path=require('node:path');
(async()=>{const root=path.resolve(__dirname,'..'),file=path.join(root,'output/real-lesson-v0319/run-location.json'),location=JSON.parse(fs.readFileSync(file,'utf8')),port=fs.readFileSync(path.join(location.library,'DevToolsActivePort'),'utf8').split('\n')[0];
 const browser=await chromium.connectOverCDP('http://127.0.0.1:'+port),page=browser.contexts()[0].pages()[0];
 await page.evaluate(async()=>{const config=await window.noteAssistant.getSettings();await window.noteAssistant.saveSettings({...config,automaticText:false,automaticNotes:false});});
 fs.writeFileSync(path.join(root,'verification/real-lesson-v0319/technical-pause.json'),JSON.stringify({at:new Date().toISOString(),reason:'Curve page receipt contains axis labels but no curve relationships; preserve current responses while adding visual-detail verification.',manualSourceConfirmations:0,manualNoteEdits:0}));
 console.log('Paused future scheduling; existing cloud requests remain active.');await browser.close();})();
