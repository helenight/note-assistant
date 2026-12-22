// The only owner of launch, completion and restart ordering for lesson notes.
function createNoteWorkflow({request,cloud,readKey,sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))}){
  const launching=new Map(),watching=new Map(),starting=new Map();let recovering;

  function watch(task){
    if(watching.has(task.id))return watching.get(task.id);
    const pending=(async()=>{
      try{
        let job;
        do{job=await request('cloud.job',{id:task.job_id,light:true});if(job.status==='running')await sleep(1000);}while(job.status==='running');
        const settled=await request('notes.settle',{taskId:task.id});
        if(['interrupted','failed'].includes(settled.state)&&task.automatic&&job.usage?.transientFailure&&await readKey()){
          await sleep(2000);
          const retry=await request('notes.auto_retry',{taskId:task.id});
          if(retry)await requestNotes({lessonId:retry.lesson_id,trigger:'automatic'});
        }
      }catch{/* Saving errors are persisted by notes.settle; a restart can finish locally. */}
      finally{watching.delete(task.id);}
    })();
    watching.set(task.id,pending);
    return pending;
  }

  async function start(id){
    if(starting.has(id))return starting.get(id);
    const pending=(async()=>{
      const job=await request('cloud.job',{id});
      if(job.notesTaskId&&job.status==='quoted')await request('notes.confirm',{taskId:job.notesTaskId}).catch(()=>{});
      if(!job.notesTaskId||job.status==='quoted')await cloud.start(id);
      else if(!['running','completed'].includes(job.status))throw Error('本课任务已经结束，请在本课重新生成');
      if(job.notesTaskId){const task=await request('notes.task',{taskId:job.notesTaskId});void watch(task);}
      return {id};
    })();
    starting.set(id,pending);
    try{return await pending;}finally{starting.delete(id);}
  }

  async function launch(params){
    let task=await request('notes.request',params);
    if(['running','saving'].includes(task.state)&&task.job_id){
      const job=await request('cloud.job',{id:task.job_id});
      if(job.status==='completed')task=await request('notes.settle',{taskId:task.id});
    }
    if(task.state==='waiting_key'){
      if(!await readKey())throw Error('请在设置中保存百炼密钥，已有结果已保留');
      await cloud.resumeNotes(task.id);void watch(task);return {task:await request('notes.task',{taskId:task.id})};
    }
    if(task.state==='draft')return {task,job:await request('cloud.job',{id:task.job_id})};
    if(!['preparing','quoted'].includes(task.state))return {task};
    try{
      if(!await readKey())throw Object.assign(Error('请在设置中保存百炼密钥，保存后继续生成'),{retryable:true});
      const quote=await cloud.prepare({action:'notes',notesTaskId:task.id});
      if(task.automatic){await start(quote.id);return {task:await request('notes.task',{taskId:task.id})};}
      return {task:await request('notes.task',{taskId:task.id}),quote};
    }catch(error){await request('notes.fail',{taskId:task.id,error:error.message,retryable:error.retryable===true}).catch(()=>{});throw error;}
  }

  async function requestNotes(params){
    const key=params.lessonId;
    if(launching.has(key))return launching.get(key);
    const pending=launch(params);launching.set(key,pending);
    try{return await pending;}finally{launching.delete(key);}
  }

  async function runNext(lessonId){
    const task=await request('notes.next',lessonId?{lessonId}:{});
    if(!task)return false;
    try{
      const result=await requestNotes({lessonId:task.lesson_id,trigger:'automatic'});
      if(result.task.job_id&&watching.has(result.task.id))await watching.get(result.task.id);
    }catch{/* The task holds its failure; other lessons may still proceed. */}
    return true;
  }

  async function recover(){
    if(recovering)return recovering;
    recovering=(async()=>{
      const tasks=await request('notes.recover',{skipTaskIds:[...watching.keys()],skipLessonIds:[...launching.keys()],skipJobIds:[...(cloud.active?.keys()||[])]});
      for(const task of tasks){
        if(watching.has(task.id))continue;
        try{
          if(!task.job_id){if(await readKey())await requestNotes({lessonId:task.lesson_id,trigger:task.trigger,preview:!task.automatic});}
          else if(task.state!=='waiting_key'||await readKey()){await cloud.resumeNotes(task.id);void watch(task);}
        }catch(error){await request('notes.fail',{taskId:task.id,error:error.message}).catch(()=>{});}
      }
    })();
    try{return await recovering;}finally{recovering=null;}
  }

  return {request:requestNotes,start,runNext,recover,idle:async()=>{while(launching.size||watching.size)await Promise.all([...launching.values(),...watching.values()]);}};
}
module.exports={createNoteWorkflow};
