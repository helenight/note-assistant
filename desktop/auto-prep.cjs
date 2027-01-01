// Automatic pre-processing before a person opens the proofreading page.
// Recognize/transcribe all participating sources -> organize (document
// transcripts) -> proofread -> auto-accept deterministic edits -> confirm
// clean lines. Notes are NOT generated here.
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function createAutoPrep({request,cloud,readKey,onChanged=()=>{},wait=sleep}){
  const running=new Map(),cancelled=new Set(),activeJobs=new Map();

  async function waitJob(id,lessonId){
    for(let attempt=0;attempt<3600;attempt++){
      if(cancelled.has(lessonId)){
        await cloud.cancel(id).catch(()=>{});
        return {id,status:'failed',error:'预校对已取消'};
      }
      const job=await request('cloud.job',{id,light:true});
      if(job.status!=='running'){
        // Leave the last successful review active until the missing parts
        // have been recovered or the user explicitly chooses this draft.
        if(job.action==='proofread'&&job.usage?.incompleteCount)return job;
        if(job.status==='completed'){
          try{await request('cloud.adopt',{id});}catch{/* the job keeps its result for retry */ }
        }
        return job;
      }
      await wait(1000);
    }
    return null;
  }

  async function startJob(action,params,lessonId){
    if(cancelled.has(lessonId))return {status:'failed',error:'预校对已取消'};
    const run=async()=>{
      const quote=await cloud.prepare({action,...params});
      const ids=activeJobs.get(lessonId)||new Set();ids.add(quote.id);activeJobs.set(lessonId,ids);
      try{
        await cloud.start(quote.id);
        return await waitJob(quote.id,lessonId);
      }finally{
        ids.delete(quote.id);
        if(!ids.size)activeJobs.delete(lessonId);
      }
    };
    let job=await run();
    // A failed proofread can have billed batches. Only an explicit new
    // request may resume it; never immediately replay a rejected call.
    if(job&&job.status==='failed'&&action==='organize'){
      try{job=await run();}catch{/* keep the first failure for the UI */}
    }
    return job;
  }

  function referenceNeedsRecognition(material){
    const role=material.materialRole||{},use=role.use||{};
    const participates=role.role==='textbook'||role.contentAuthority==='textbook'||role.contentAuthority==='courseware'||role.displayRole==='courseware';
    if(!participates||!['pdf','slides','image'].includes(material.kind))return false;
    if(!use.terms&&!use.figures&&!use.tables)return false;
    const hasText=(material.segments||[]).some(segment=>String(segment.text||'').trim());
    // Text is enough for terminology/structure. Image recognition is only
    // required when figures/tables are actually used, or when there is no text.
    if(!hasText)return true;
    if(!use.figures&&!use.tables)return false;
    const pending=Number(material.pdfInfo?.needsRecognition||0)+Number(material.visualInfo?.needsRecognition||0);
    return pending>0;
  }
  async function recognizeReferences(lessonId,data,referenceIds=null,imageModes={}){
    // Proofreading uses courseware and textbook wording. Finish their image
    // recognition first; otherwise the suggestions are built on a half-empty
    // reference set and have to be re-run after a late recognition.
    for(let material of data.materials||[]){
      if(cancelled.has(lessonId))return {ready:false,cancelled:true,data};
      if(referenceIds&&!referenceIds.includes(material.id))continue;
      if(imageModes[material.id]===false)continue;
      // A free local OCR pass handles text-dominant scanned pages before any
      // paid visual call. Figure-heavy pages stay pending and continue below.
      if(material.kind==='pdf'&&Number(material.pdfInfo?.needsRecognition||0)>0){
        try{
          const local=await request('material.local_ocr',{materialId:material.id});
          if(local&&local.pages){
            data=await request('lesson.get',{lessonId});
            const refreshed=data.materials.find(item=>item.id===material.id);
            if(refreshed)material=refreshed;
          }
        }catch{/* leave the page for paid recognition */}
      }
      if(!referenceNeedsRecognition(material))continue;
      const job=await startJob('image',{materialId:material.id},lessonId);
      if(!job||job.status!=='completed'){
        return {ready:false,material,error:job?.error||'教材或课件识别未完成'};
      }
      data=await request('lesson.get',{lessonId});
      const refreshed=data.materials.find(item=>item.id===material.id);
      if(!refreshed||referenceNeedsRecognition(refreshed)){
        return {ready:false,material:refreshed||material,error:'识别结果尚未保存'};
      }
    }
    return {ready:true,data};
  }
  async function run({lessonId,materialIds,referenceIds=null,imageModes={}}){
    if(!lessonId||!materialIds?.length)return {skipped:'no-materials'};
    if(running.has(lessonId))return running.get(lessonId);
    const task=(async()=>{
      if(cancelled.has(lessonId))return {done:false,lessonId,cancelled:true};
      if(!await readKey())return {skipped:'no-key'};
      let data=await request('lesson.get',{lessonId});
      const references=await recognizeReferences(lessonId,data,referenceIds,imageModes);
      if(!references.ready){
        onChanged(lessonId);
        return references.cancelled?{done:false,lessonId,cancelled:true}:{done:false,lessonId,error:`${references.material.name}：${references.error}`};
      }
      data=references.data;
      for(const materialId of materialIds){
        if(cancelled.has(lessonId))return {done:false,lessonId,cancelled:true};
        try{
        let material=data.materials.find(item=>item.id===materialId);
        if(!material||material.materialRole?.role!=='lecture')continue;
        const needsTranscription=material.kind==='audio'&&!material.segments?.some(segment=>segment.text.trim());
        if(needsTranscription){
          const job=await startJob('audio',{materialId,referenceIds},lessonId);
          if(!job||job.status!=='completed')continue;
          data=await request('lesson.get',{lessonId});
          material=data.materials.find(item=>item.id===materialId);
        }
        if(!material?.segments?.some(segment=>segment.text.trim()))continue;
        // Document transcripts benefit from the point-organising pass; ASR
        // transcripts are already split by timestamp, so only proofread them.
        const segments=material.segments||[];
        const averageChars=segments.length?segments.reduce((sum,segment)=>sum+(segment.text||'').length,0)/segments.length:0;
        // Organising is for long document paragraphs. A transcript that is
        // already split into hundreds of sentences skips it; a failed organise
        // pass must never stop the proofreading that follows.
        if(material.kind==='text'&&segments.length<=200&&averageChars>=250){
          await startJob('organize',{materialId},lessonId);
          data=await request('lesson.get',{lessonId});
          material=data.materials.find(item=>item.id===materialId);
        }
        // Align the transcript to the textbook before a person sees it.
        try{await request('review.group_sections',{materialId});}catch{}
        const proof=await startJob('proofread',{materialId,referenceIds},lessonId);
        if(!proof||proof.status!=='completed'||proof.usage?.incompleteCount){onChanged(lessonId);continue;}
        await request('review.auto_decide',{materialId});
        await request('review.auto_apply',{materialId});
        await request('review.normalize_segments',{materialId,items:[],confirmClean:true});
        onChanged(lessonId);
        }catch{/* one material must not stop the rest of the lesson */}
      }
      if(cancelled.has(lessonId))return {done:false,lessonId,cancelled:true};
      data=await request('lesson.get',{lessonId});
      onChanged(lessonId);
      return {done:true,lessonId};
    })().finally(()=>{running.delete(lessonId);cancelled.delete(lessonId);activeJobs.delete(lessonId);});
    running.set(lessonId,task);
    return task;
  }

  async function cancel(lessonId){
    if(!lessonId)return {cancelled:false};
    cancelled.add(lessonId);
    for(const id of activeJobs.get(lessonId)||[])await cloud.cancel(id).catch(()=>{});
    return {cancelled:true,lessonId};
  }

  return {run,cancel};
}

module.exports={createAutoPrep};
