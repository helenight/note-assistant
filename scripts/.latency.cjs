const {chromium}=require('playwright');
(async()=>{
 const b=await chromium.connectOverCDP('http://127.0.0.1:9222');
 const p=b.contexts()[0].pages()[0];p.setDefaultTimeout(30000);
 try{
  const lat=await p.evaluate(async()=>{
   const time=async(fn)=>{const a=performance.now();const r=await fn();return {ms:Math.round(performance.now()-a),r};};
   const full=await time(()=>window.noteAssistant.request('lesson.get',{lessonId:'a0ccee89c2e646afa60ae672f1643d60'}));
   const textMaterial=full.r.materials.find(m=>m.kind==='text');
   const scoped=await time(()=>window.noteAssistant.request('lesson.get',{lessonId:'a0ccee89c2e646afa60ae672f1643d60',segmentsFor:textMaterial.id}));
   return {fullMs:full.ms,scopedMs:scoped.ms,fullKB:Math.round(JSON.stringify(full.r).length/1024),scopedKB:Math.round(JSON.stringify(scoped.r).length/1024)};
  });
  console.log('LATENCY',JSON.stringify(lat));
 }catch(e){console.log('ERR',e.message.slice(0,200));}
 await b.close();
})();
