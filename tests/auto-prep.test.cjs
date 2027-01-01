const {test}=require('node:test'),assert=require('node:assert/strict');
const {createAutoPrep}=require('../desktop/auto-prep.cjs');

test('a lecture document is organised, proofread, auto-decided and confirmed without a click',async()=>{
 const calls=[];
 const material={id:'M',kind:'text',materialRole:{role:'lecture'},segments:[{text:'第一段。'.repeat(100)}]};
 const request=async(method,params={})=>{
  calls.push(method+(params.materialId?':'+params.materialId:''));
  if(method==='lesson.get')return {materials:[material]};
  if(method==='cloud.job')return {status:'completed'};
  return {};
 };
 const cloud={prepare:async(params)=>{calls.push('prepare:'+params.action);return{id:'J'};},start:async(id)=>{calls.push('start:'+id);}};
 const prep=createAutoPrep({request,cloud,readKey:async()=>true});
 const result=await prep.run({lessonId:'L',materialIds:['M']});
 assert.equal(result.done,true);
 const order=['prepare:organize','start:J','review.group_sections:M','prepare:proofread','start:J','review.auto_decide:M','review.normalize_segments:M'];
 let cursor=0;
 for(const expected of order){
  const found=calls.indexOf(expected,cursor);
  assert.ok(found>=cursor,'missing or out of order: '+expected+' in '+calls.join(','));
  cursor=found+1;
 }
});

test('an incomplete proof draft cannot replace an existing review or confirm clean lines',async()=>{
 const calls=[];
 const request=async method=>{
  calls.push(method);
  if(method==='lesson.get')return {materials:[{id:'M',kind:'audio',materialRole:{role:'lecture'},segments:[{text:'转写'}]}]};
  if(method==='cloud.job')return {status:'completed',action:'proofread',usage:{incompleteCount:1}};
 };
 const cloud={prepare:async()=>({id:'J'}),start:async()=>{}};
 await createAutoPrep({request,cloud,readKey:async()=>true}).run({lessonId:'L',materialIds:['M']});
 assert.ok(calls.includes('cloud.job'));
 assert.ok(!calls.some(m=>['cloud.adopt','review.auto_apply','review.normalize_segments'].includes(m)));
});
test('an audio lecture is transcribed before proofreading',async()=>{
 const calls=[];
 let first=true;
 const material={id:'A',kind:'audio',materialRole:{role:'lecture'},segments:[]};
 const request=async(method,params={})=>{
  calls.push(method+(params.materialId?':'+params.materialId:''));
  if(method==='lesson.get')return {materials:[material]};
  if(method==='cloud.job')return {status:'completed'};
  if(method==='cloud.adopt'&&first){first=false;material.segments=[{text:'转写完成。'}];}
  return {};
 };
 const cloud={prepare:async(params)=>{calls.push('prepare:'+params.action);return{id:'J'};},start:async(id)=>{calls.push('start:'+id);}};
 const prep=createAutoPrep({request,cloud,readKey:async()=>true});
 await prep.run({lessonId:'L',materialIds:['A']});
 assert.ok(calls.indexOf('review.auto_decide:A')>calls.indexOf('proofread:A'));
 assert.ok(calls.indexOf('prepare:audio')>=0&&calls.indexOf('prepare:audio')<calls.indexOf('prepare:proofread'));
});

test('courseware and textbook are recognized before pre-proofreading',async()=>{
 const calls=[];
 let textbook={id:'B',kind:'pdf',materialRole:{role:'textbook',use:{terms:true,figures:false,tables:false}},segments:[{text:''}],pdfInfo:{needsRecognition:2}};
 const lecture={id:'A',kind:'audio',materialRole:{role:'lecture'},segments:[{text:'课堂内容。'}]};
 const request=async(method,params={})=>{
  calls.push(method+(params.materialId?':'+params.materialId:params.id?':'+params.id:''));
  if(method==='lesson.get')return {materials:[lecture,textbook]};
  if(method==='cloud.job')return {status:'completed'};
  if(method==='cloud.adopt'&&params.id==='J')textbook={...textbook,segments:[{text:'教材文字。'}],pdfInfo:{needsRecognition:0}};
  return {};
 };
 const cloud={prepare:async(params)=>{calls.push('prepare:'+params.action);return{id:'J'};},start:async(id)=>{calls.push('start:'+id);}};
 const prep=createAutoPrep({request,cloud,readKey:async()=>true});
 await prep.run({lessonId:'L',materialIds:['A']});
 const image=calls.indexOf('prepare:image'),proof=calls.indexOf('prepare:proofread');
 assert.ok(image>=0&&proof>=0&&image<proof,'reference recognition must finish before proofreading: '+calls.join(','));
 assert.ok(calls.indexOf('cloud.adopt:J')<proof);
});

test('only selected pages are recognized and adopted before ASR and proofread',async()=>{
 const ref=id=>({id,kind:'pdf',materialRole:{role:'textbook',use:{terms:true,figures:true}},segments:[],pdfInfo:{needsRecognition:1}});
 const selected=ref('selected'),audio={id:'A',kind:'audio',materialRole:{role:'lecture'},segments:[]};
 const calls=[];
 const request=async(method,p)=>{
   if(method==='lesson.get')return {materials:[audio,ref('excluded'),selected]};
   if(method==='cloud.job')return {status:'completed'};
   if(method==='cloud.adopt'){
     calls.push('adopt:'+p.id);
     if(p.id==='image'){selected.pdfInfo.needsRecognition=0;selected.segments=[{text:'课件术语'}];}
     if(p.id==='audio')audio.segments=[{text:'录音'}];
   }
 };
 const cloud={prepare:async p=>{calls.push([p.action,p.materialId,p.referenceIds]);return {id:p.action};},start:async()=>{}};
 await createAutoPrep({request,cloud,readKey:async()=>true}).run({lessonId:'L',materialIds:['A'],referenceIds:['selected']});
 assert.deepEqual(calls,[['image','selected',undefined],'adopt:image',['audio','A',['selected']],'adopt:audio',['proofread','A',['selected']],'adopt:proofread']);
});

test('without a key nothing is launched',async()=>{
 const calls=[];const request=async(method)=>{calls.push(method);return {};};
 const cloud={prepare:async()=>{calls.push('prepare');},start:async()=>{}};
 const prep=createAutoPrep({request,cloud,readKey:async()=>false});
 const result=await prep.run({lessonId:'L',materialIds:['M']});
 assert.equal(result.skipped,'no-key');
 assert.equal(calls.length,0);
});

test('text-only textbook with terminology use does not pay for figure recognition',async()=>{
 const calls=[];
 const textbook={id:'B',kind:'pdf',materialRole:{role:'textbook',use:{terms:true,figures:false,tables:false}},segments:[{text:'教材文字。'}],pdfInfo:{needsRecognition:4}};
 const lecture={id:'A',kind:'audio',materialRole:{role:'lecture'},segments:[{text:'课堂内容。'}]};
 const request=async(method,params={})=>{calls.push(method);if(method==='lesson.get')return{materials:[lecture,textbook]};if(method==='cloud.job')return{status:'completed'};return{};};
 const cloud={prepare:async(params)=>{calls.push('prepare:'+params.action);return{id:'J'};},start:async()=>{}};
 await createAutoPrep({request,cloud,readKey:async()=>true}).run({lessonId:'L',materialIds:['A']});
 assert.equal(calls.filter(x=>x==='prepare:image').length,0);
 assert.ok(calls.includes('prepare:proofread'));
});
