// Local response cache for the four-stage note pipeline.
// It only reuses a response for an identical model/messages/maxTokens request;
// prompt or evidence changes produce a different key. This is a pilot for
// avoiding repeat charges when re-running after unrelated UI/plumbing changes.
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');

function createNoteCache(directory){
  const root=path.join(directory,'notes-cache');
  fs.mkdirSync(root,{recursive:true});
  const key=(model,maxTokens,messages)=>crypto.createHash('sha256').update(JSON.stringify({model,maxTokens,messages})).digest('hex');
  function file(id){return path.join(root,id+'.json');}
  function get(id){
    try{
      const value=JSON.parse(fs.readFileSync(file(id),'utf8'));
      if(!value||typeof value.created!=='number'||Date.now()-value.created>30*24*60*60*1000){try{fs.unlinkSync(file(id));}catch{}return null;}
      return value.response||null;
    }catch{return null;}
  }
  function prune(){
    try{
      const files=fs.readdirSync(root).filter(name=>name.endsWith('.json'));
      if(files.length<=800)return;
      files.map(name=>({name,time:fs.statSync(path.join(root,name)).mtimeMs})).sort((a,b)=>a.time-b.time).slice(0,files.length-800).forEach(item=>{try{fs.unlinkSync(path.join(root,item.name));}catch{}});
    }catch{}
  }
  function put(id,response){
    try{
      const value=JSON.stringify({created:Date.now(),response});
      if(value.length>2_000_000)return;
      const target=file(id),temporary=target+'.tmp';
      fs.writeFileSync(temporary,value);fs.renameSync(temporary,target);prune();
    }catch{}
  }
  return {key,get,put};
}
module.exports={createNoteCache};
