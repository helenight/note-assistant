// One development-only, opt-in request. No worker, edits, history or gold text.
const fs=require('node:fs');
const path=require('node:path');
const {createCloud}=require('../desktop/cloud.cjs');
const pages=['01:35','14:23','16:00','19:34','21:19','24:17','24:27','35:28',
  '40:40','44:40','46:34','56:29','77:11','83:07','83:33','93:57'];
const model='deepseek-v4.1-flash-1214';
const cap=.30;

function project(source){
  const materialSegments=pages.map((time,i)=>{
    const rows=source.materialSegments.filter(s=>s.page.startsWith(time+'–'));
    if(rows.length!==1||!rows[0].text.trim())throw Error('样本无法唯一定位：'+time);
    const {text,page}=rows[0];
    return {id:'s'+i,page,text};
  });
  const referenceEvidence=source.referenceEvidence.filter(r=>r.useTerms!==false&&
    ['reference','textbook','slides'].includes(r.role)&&r.materialId!==source.materialId)
    .map(({text,reviewed},i)=>({id:'p'+i,text,reviewed:!!reviewed}));
  if(!referenceEvidence.length)throw Error('未找到允许使用的课内资料');
  return {action:'proofread',name:'细胞骨架·独立抽样',materialId:'sample',target:'pilot',
    materialSegments,referenceEvidence,evidence:[],blocks:[]};
}

function read(library){
  const {DatabaseSync}=require('node:sqlite');
  const db=new DatabaseSync(path.join(library,'courses.sqlite3'),{readOnly:true});
  try{
    db.exec('BEGIN');
    const rows=db.prepare(`SELECT j.id,j.snapshot,j.material_id FROM cloud_jobs j
      JOIN materials m ON m.id=j.material_id JOIN lessons l ON l.id=m.lesson_id
      WHERE m.kind='audio' AND l.title='细胞骨架' AND j.action='proofread' AND j.adopted
      AND json_extract(j.snapshot,'$.assistVersion') IS NULL ORDER BY j.created DESC`).all();
    if(new Set(rows.map(r=>r.material_id)).size!==1)throw Error('需唯一的历史录音');
    const job=rows[0];
    if(db.prepare("SELECT 1 FROM cloud_jobs WHERE material_id=? AND action='proofread' AND result LIKE '%未通过百炼内容检查%'").get(job.material_id))
      throw Error('本课含禁止重发的片段，停止试验');
    const config=JSON.parse(db.prepare("SELECT value FROM settings WHERE key='provider_config'").get()?.value||'{}');
    const input=project(JSON.parse(job.snapshot));
    return {parent:job.id,input,config:{workspaceId:config.workspaceId,textModel:model,onlineVerification:false}};
  }finally{db.close();}
}

async function experiment({input,config},readKey,send,transport=fetch){
  let finished,checkpoint,calls=0;
  const request=async(method,p)=>{
    switch(method){
      case 'settings.get':return config;
      case 'cloud.snapshot':return input;
      case 'cloud.list':return [];
      case 'cloud.quote':return {id:'blind'};
      case 'cloud.checkpoint':checkpoint=structuredClone(p.data.segments);return {};
      case 'cloud.finish':finished=p;return {};
      case 'cloud.budget':case 'cloud.claim':case 'cloud.check':case 'cloud.progress':return {};
      default:throw Error('试验不允许的操作：'+method);
    }
  };
  const cloud=createCloud({request,readKey:send?readKey:async()=>'offline',fetchImpl:async(url,opts)=>{
    if(!send||calls++!==0||!String(url).endsWith('/chat/completions'))throw Error('不允许额外调用');
    const body=JSON.parse(opts.body);
    if(body.model!==model||body.enable_search||body.enable_thinking||body.max_tokens>8192)throw Error('试验参数不匹配');
    return transport(url,opts);
  }});
  const quote=await cloud.prepare({action:'proofread',materialId:'sample'});
  const {sourceCount,batchCount,reserved}=quote;
  if(sourceCount!==pages.length||quote.model!==model||batchCount!==1||!(reserved>0&&reserved<=cap)||
     input.onlineVerification||quote.reusedBatches)throw Error('范围或费用不符，未提交');
  const summary={model,sourceCount,batchCount,reserved,refs:input.referenceUsedIds.length};
  console.log('预览',JSON.stringify(summary));
  if(!send)return summary;
  await cloud.start(quote.id);
  while(cloud.active.has(quote.id))await new Promise(resolve=>setTimeout(resolve,300));
  if(!finished)throw Error('未收到处理结果，请勿重复提交');
  return {...summary,calls,usage:finished.usage,cost:finished.cost,status:finished.status||'completed',
    error:finished.error,raw:checkpoint,segments:finished.result?.segments};
}

async function run(library,readKey,send){
  const context=read(library);
  if(!send)return experiment(context,readKey,false);
  const parentDir=path.resolve(library,'../backups');
  fs.mkdirSync(parentDir,{recursive:true});
  const dir=fs.mkdtempSync(path.join(parentDir,'blind-pilot-'));
  const file=path.join(dir,'result.json');
  console.log('本机实验记录',file);
  const result=await experiment(context,readKey,true);
  fs.writeFileSync(file,JSON.stringify({parent:context.parent,...result}),{flag:'wx'});
  console.log('实测',JSON.stringify({calls:result.calls,status:result.status,usage:result.usage,cost:result.cost}));
  if(result.error)throw Error(result.error);
}
module.exports={project,experiment,run,pages,read};
