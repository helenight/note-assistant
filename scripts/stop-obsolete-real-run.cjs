// Close only the owned private test window after its source-analysis receipts
// are complete. Do not adopt, confirm, or alter any classroom or card content.
const {chromium}=require('playwright'),fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
(async()=>{const root=path.resolve(__dirname,'..'),location=JSON.parse(fs.readFileSync(path.join(root,'output/real-lesson-v0319/run-location.json'),'utf8'));
 const probe=JSON.parse(execFileSync(path.join(root,'.venv/Scripts/python.exe'),['-c','import sqlite3,json,sys\nfrom pathlib import Path\ndb=sqlite3.connect(Path(sys.argv[1]).as_uri()+"?mode=ro",uri=True);snap=json.loads(db.execute("SELECT snapshot FROM cloud_jobs WHERE action=\'notes\' ORDER BY created DESC LIMIT 1").fetchone()[0]);rows=db.execute("SELECT stage,state FROM notes_receipts WHERE task_id=? ORDER BY stage",(snap["notesTaskId"],)).fetchall();print(json.dumps(dict(taskId=snap["notesTaskId"],stages=rows)));db.close()',path.join(location.library,'courses.sqlite3')],{cwd:root,encoding:'utf8',windowsHide:true}));
 if(![1,2,3,4,5].every(n=>probe.stages.some(s=>s[0]===n&&s[1]==='received')))throw Error('Source-analysis prefix is not complete');
 fs.writeFileSync(path.join(root,'verification/real-lesson-v0319/intentional-v0321-stop.json'),JSON.stringify({at:new Date().toISOString(),reason:'Use the corrected recording-quote locator and reuse all five completed source-analysis responses; old candidate note bodies will not be adopted.',...probe,manualSourceConfirmations:0,manualNoteEdits:0},null,2));
 const port=fs.readFileSync(path.join(location.library,'DevToolsActivePort'),'utf8').split('\n')[0],browser=await chromium.connectOverCDP('http://127.0.0.1:'+port),page=browser.contexts()[0].pages()[0];
 await page.evaluate(async()=>{const config=await window.noteAssistant.getSettings();await window.noteAssistant.saveSettings({...config,automaticText:false,automaticNotes:false});});
 await page.evaluate(()=>window.close()).catch(()=>{});console.log('Owned test window closed after durable source stages; all original inputs and receipts retained.');process.exit(0);
})().catch(e=>{console.error(String(e));process.exit(1);});
