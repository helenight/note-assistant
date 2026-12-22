const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {createUpdates,compare}=require('../desktop/updates.cjs');
const dir=path.join(__dirname,'..','.test-artifacts','updates');fs.mkdirSync(dir,{recursive:true});
function setup(version='0.3.1'){
 const filename=path.join(dir,`NoteAssistant-${version}-Setup.exe`);fs.writeFileSync(filename,'MZoffline-fake-installer-never-executed');
 const calls=[];let running=false;
 const updater=createUpdates({app:{getVersion:()=> '0.3.0'},dialog:{showOpenDialog:async()=>({canceled:false,filePaths:[filename]})},request:async method=>{calls.push(method);return method==='cloud.list'?(running?[{status:'running'}]:[]):{path:'backup'};},openInstaller:async file=>{calls.push('open:'+file)},quit:()=>calls.push('quit')});
 return {filename,calls,updater,setRunning:()=>{running=true}};
}
test('version order compares numeric components and rejects old installer',async()=>{assert.equal(compare('0.10.0','0.3.0'),1);const h=setup('0.2.0');await assert.rejects(h.updater.prepare(null),/高于/);assert.equal(h.calls.length,0)});
test('changed package is rejected before backup or execution',async()=>{const h=setup();const q=await h.updater.prepare(null);fs.appendFileSync(h.filename,'changed');await assert.rejects(h.updater.install(q.id),/变化/);assert.equal(h.calls.length,0)});
test('running cloud job blocks installer',async()=>{const h=setup();const q=await h.updater.prepare(null);h.setRunning();await assert.rejects(h.updater.install(q.id),/正在运行/);assert.deepEqual(h.calls,['cloud.list'])});
test('backup completes before installer opens and app quits',async()=>{const h=setup();const q=await h.updater.prepare(null);await h.updater.install(q.id);assert.deepEqual(h.calls,['cloud.list','library.backup','open:'+h.filename,'quit'])});
