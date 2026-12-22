const path=require('node:path');

// Import never starts paid processing: after the files are saved, the user
// opens a material and chooses the step they want, with its price preview.
async function scheduleImports({lessonId,materialIds,request}){
  const warnings=[];
  if(materialIds.length){
    try{await request('review.match_audio',{lessonId});}
    catch{warnings.push('录音关联未完成；成功资料已保留，可在对应文本中选择录音');}
  }
  return {automatic:false,warnings};
}

// Import is per file. Only after every outcome is known do we enqueue the
// successful sources together, so one failure cannot strand the whole batch.
async function importMaterials({lessonId,filePaths,request,role=null}){
  let data=await request('lesson.get',{lessonId});
  const known=new Set(data.materials.map(m=>m.id)),imported=[],reused=[],failures=[];
  for(const filePath of [...new Set(filePaths)]){
    const name=path.basename(filePath);
    try{
      const next=await request('material.import',{lessonId,path:filePath});
      const fresh=next.importedIds||[],old=next.reusedIds||[];
      const ids=[...fresh,...old];
      data=next;
      if(!ids.length)throw Error('未能确认本文件的导入结果，请检查本课资料后重试');
      for(const id of ids){
        const material=data.materials.find(m=>m.id===id);
        if(!material)throw Error('未能读取本文件的导入结果');
        if(material.status==='failed')failures.push({name,materialId:id,message:material.error||'文件内容无法读取，请检查后重新选择'});
        else if(fresh.includes(id))imported.push(id);else reused.push(id);
      }
      if(role){
        for(const id of ids){
          const material=data.materials.find(m=>m.id===id);
          if(!material)continue;
          try{data=await request('material.role_set',{materialId:id,role,expectedVersion:material.materialRole?.version||0});}
          catch(error){failures.push({name,materialId:id,message:error.message||'资料用途设置失败'});}
        }
      }
      for(const material of next.materials)known.add(material.id);
    }catch(error){failures.push({name,message:error.message||'文件无法读取，请检查后重新选择'});}
  }
  const {automatic,warnings}=await scheduleImports({lessonId,materialIds:imported,request});
  try{data=await request('lesson.get',{lessonId});}
  catch{warnings.push('资料列表暂未刷新，请重新打开本课查看已保存的内容');}
  return {...data,importedIds:[...new Set(imported)],reusedIds:[...new Set(reused)],importSummary:{selected:new Set(filePaths).size,imported:new Set([...imported,...reused]).size,newFiles:new Set(imported).size,reusedFiles:new Set(reused).size,failures,warnings,automatic}};
}
module.exports={importMaterials,scheduleImports};
