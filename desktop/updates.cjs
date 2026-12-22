const fs=require('node:fs');
const path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const releases=require('./release-notes.json');
function compare(a,b){const x=a.split('.').map(Number),y=b.split('.').map(Number);for(let i=0;i<3;i++){if(x[i]!==y[i])return Math.sign(x[i]-y[i]);}return 0;}
async function digest(filename){const hash=createHash('sha256');for await(const part of fs.createReadStream(filename))hash.update(part);return hash.digest('hex');}
function createUpdates({app,dialog,request,openInstaller,quit}){
  const choices=new Map();
  function info(){return {version:app.getVersion(),releases:releases.releases,channel:'本机安装包',automaticUpdates:false};}
  async function prepare(window){
    const result=await dialog.showOpenDialog(window,{title:'选择新版学习笔记助手安装包',properties:['openFile'],filters:[{name:'学习笔记助手安装包',extensions:['exe']}]});
    if(result.canceled)return null;
    const filename=result.filePaths[0],match=/^NoteAssistant-(\d+\.\d+\.\d+)-Setup\.exe$/i.exec(path.basename(filename));
    if(!match||compare(match[1],app.getVersion())<=0)throw new Error('请选择版本高于当前软件的 NoteAssistant-版本号-Setup.exe 安装包');
    const file=await fs.promises.open(filename,'r');
    try{const header=Buffer.alloc(2);await file.read(header,0,2,0);if(header.toString()!=='MZ')throw new Error('所选文件不是有效的 Windows 安装包');}finally{await file.close();}
    const choice={id:randomUUID(),path:filename,version:match[1],sha256:await digest(filename)};choices.set(choice.id,choice);
    return {...choice,currentVersion:app.getVersion(),notice:'请确认安装包来自你信任的发布来源。开始升级前会备份学习资料，随后关闭软件并打开安装向导。当前没有联网自动下载服务。'};
  }
  async function install(id){
    const choice=choices.get(id);if(!choice)throw new Error('请重新选择安装包');
    if(await digest(choice.path)!==choice.sha256)throw new Error('安装包已变化，请重新选择');
    const jobs=await request('cloud.list',{light:true});if(jobs.some(x=>x.status==='running'))throw new Error('还有云端任务正在运行，请完成任务后再升级');
    const backup=await request('library.backup');
    await openInstaller(choice.path);
    choices.delete(id);quit();return backup;
  }
  return {info,prepare,install};
}
module.exports={createUpdates,compare,digest};
