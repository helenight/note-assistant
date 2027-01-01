// Development-only, explicit live pilot. The app supplies its configured provider;
// the only writable course database is a fresh SQLite backup in a new directory.
const path=require('node:path'),fs=require('node:fs');
const {DatabaseSync,backup}=require('node:sqlite');
async function prepare(library){
  const parent=path.resolve(library,'../backups');
  fs.mkdirSync(parent,{recursive:true});
  const directory=fs.mkdtempSync(path.join(parent,'assist-250-'));
  const original=new DatabaseSync(path.join(library,'courses.sqlite3'),{readOnly:true});
  const file=path.join(directory,'courses.sqlite3');
  try{await backup(original,file,{rate:4096});}finally{original.close();}
  const db=new DatabaseSync(file);
  try{
    const lessons=['细胞骨架','细胞信号转导1'].map(title=>{
      const rows=db.prepare("select m.id from materials m join lessons l on l.id=m.lesson_id where m.kind='audio' and l.title=?").all(title);
      if(rows.length!==1)throw Error('课次不唯一');
      return {title,mid:rows[0].id};
    });
    const one=lessons[0];
    one.gold=new Map(db.prepare("select id,text from segments where material_id=? and active=1 and reviewed=1").all(one.mid).map(r=>[r.id,r.text]));
    const parent=db.prepare("select id,result,snapshot from cloud_jobs where material_id=? and action='proofread' and adopted=1 and json_extract(snapshot,'$.assistVersion') is null order by created desc limit 1").get(one.mid);
    const initial=JSON.parse(parent.result).segments;
    const anchors=JSON.parse(parent.snapshot).materialSegments;
    // Rebuild the historical pre-decision state without using any human fixes.
    db.exec('BEGIN');
    for(const s of initial){
      if(!one.gold.has(s.segmentId))continue;
      const orig=anchors.find(a=>a.id===s.segmentId);
      if(!orig)throw Error('缺少原始校对版本');
      db.prepare("update segments set text=?,version=?,reviewed=0 where id=?").run(orig.text,orig.version,s.segmentId);
      db.prepare('update proofread_reviews set base_text=?,version=? where job_id=? and segment_id=?').run(orig.text,orig.version,parent.id,s.segmentId);
      db.prepare('delete from segment_review_mode where segment_id=?').run(s.segmentId);
      db.prepare('delete from proofread_edits where job_id=? and segment_id=?').run(parent.id,s.segmentId);
      for(const e of s.edits)db.prepare("insert into proofread_edits(id,job_id,segment_id,detail,state) values(?,?,?,?,'pending')").run(require('node:crypto').randomUUID().replaceAll('-',''),parent.id,s.segmentId,JSON.stringify(e));
    }
    db.exec('COMMIT');
    return {directory,lessons};
  }finally{db.close();}
}
async function run({directory,lessons},cloud,request){
  console.log('隔离库',directory);
  let total=0;
  for(const l of lessons){
    const q=await cloud.prepare({action:'proofread',materialId:l.mid,assist:true});
    l.quote=q;total+=q.reserved;
    console.log(l.title,q.model,q.sourceCount,q.batchCount,'预估',q.reserved);
  }
  if(!Number.isFinite(total)||total>3||lessons.some(l=>!(l.quote.reserved>0)||!/^deepseek-.*flash/.test(l.quote.model))||!process.argv.includes('--send-assist-pilot'))return;
  // Start the smaller job first so both can claim their five-minute quotes.
  let spent=0;
  for(const l of [...lessons].sort((a,b)=>a.quote.batchCount-b.quote.batchCount)){
    const q=l.quote;
    if(spent+q.reserved>3)throw Error('试跑费用将超出预算，已停止');
    const initial=await request('proofread.list',{materialId:l.mid});
    const changedBefore=new Map(initial.segments.map(s=>[s.segmentId,s.baseText]));
    await cloud.start(q.id);
    while(cloud.active.has(q.id))await new Promise(resolve=>setTimeout(resolve,1000));
    const job=await request('cloud.job',{id:q.id});
    console.log(l.title,job.status,job.error,job.cost,job.result?.counts);
    if(job.status!=='completed'||job.stale)throw Error('未采用：任务失败或已过期');
    spent+=Number.isFinite(job.cost)?job.cost:q.reserved;
    if(l.gold){
      let ok=0,bad=0;
      for(const d of job.result.decisions.filter(d=>d.confirm)){
        const span=initial.segments.find(s=>s.segmentId===d.segmentId);
        let chars=Array.from(changedBefore.get(d.segmentId));
        for(const e of [...span.edits].reverse())if(d.edits.some(a=>a.editId===e.id&&a.decision==='accept'))chars.splice(e.start,e.end-e.start,...Array.from(e.after));
        if(chars.join('')===l.gold.get(d.segmentId))ok++;else bad++;
      }
      console.log('整段完全一致',ok,'有差异',bad);
    }else{
      const data=()=>request('lesson.get',{lessonId:job.target}).then(v=>v.materials.find(m=>m.id===l.mid).segments);
      const before=await data();
      await request('cloud.adopt',{id:q.id});
      const after=await data();
      if(before.some((s,i)=>s.reviewed&&(after[i].text!==s.text||!after[i].reviewed)))throw Error('确认稿变化');
      console.log('需确认段数',before.filter(s=>!s.reviewed).length,after.filter(s=>!s.reviewed).length);
      if(job.result.counts.accepted+job.result.counts.kept>0){
        await request('review.assist_undo',{jobId:q.id});
        const reverted=await data();
        if(before.some((s,i)=>s.text!==reverted[i].text||s.reviewed!==reverted[i].reviewed))throw Error('撤销校验失败');
        console.log('撤销核验通过');
      }
    }
  }
}
module.exports={prepare,run};
