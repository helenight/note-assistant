// Detached launcher for local support sessions: starts the dev build on the real
// library and exits. Logs go to a file so a closed pipe can never crash the app.
const {spawn}=require('node:child_process'),fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'..'),logDir=path.join(root,'verification');fs.mkdirSync(logDir,{recursive:true});
const log=path.join(logDir,'app-run.log');
const out=fs.openSync(log,'a');
const err=fs.openSync(log,'a');
spawn(path.join(root,'node_modules','electron','dist','electron.exe'),['.'],{
  cwd:root,
  env:{...process.env,NOTE_ASSISTANT_DATA_DIR:require('node:path').join(process.env.APPDATA||process.env.USERPROFILE||'.','学习笔记助手','library')},
  detached:true,stdio:['ignore',out,err],
}).unref();
