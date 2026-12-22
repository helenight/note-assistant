const {test}=require('node:test'),assert=require('node:assert/strict');
const {runPdfVision}=require('../desktop/pdf-vision.cjs'),{runSlideVision}=require('../desktop/slide-vision.cjs');
const response=value=>({usage:{prompt_tokens:20,completion_tokens:10},choices:[{finish_reason:'stop',message:{content:JSON.stringify(value)}}]});
const facts=[{id:'f1',kind:'axis',text:'横轴为时间（ms），纵轴为响应。',visibleText:'时间 ms 响应',region:[.1,.1,.6,.6]}];
test('PDF import stores typed observations, and complete saved pages cause zero recognition requests',async()=>{
 let finished;const snap={pageEvidenceVersion:1,pdfVisionVersion:3,pdfPages:[{id:'page',page:'第1页',text:''}]};
 const request=async(m,p)=>{if(m==='material.pdf_page')return{dataUrl:'data:image/png;base64,AA=='};if(m==='cloud.finish')finished=p;};
 await runPdfVision({quote:{id:'q',model:'fixture',maxTokens:8192,config:{endpoint:'https://fixture.invalid'},snap},request,key:'fixture',usageCost:()=>0,common:'',json:async()=>response({text:'实验图的横轴为时间，纵轴为响应，曲线先上升随后趋于平台。',facts})});
 const segment=finished.result.segments[0];assert.equal(segment.pageEvidence.facts[0].kind,'axis');assert(segment.pageEvidence.complete);
 snap.pdfCheckpoint={segments:[segment]};
 await runPdfVision({quote:{id:'q2',model:'fixture',config:{},snap},request,key:'fixture',usageCost:()=>0,common:'',json:async()=>assert.fail('cached PDF must not request a provider')});
 assert.equal(finished.usage.reusedPages,1);assert.equal(finished.cost,0);
});
test('PPT import preserves structured diagram facts and can reuse a whole saved page',async()=>{
 let finished,calls=0;const snap={pageEvidenceVersion:1,slidePages:[{id:'page',page:'第1页',native_text:'坐标与实验',images:[{id:'image',label:'图示'}]}]};
 const request=async(m,p)=>{if(m==='material.slide_images')return{images:[{id:'image',label:'图示',dataUrl:'data:image/png;base64,AA=='}]};if(m==='cloud.finish')finished=p;};
 const run=()=>runSlideVision({quote:{id:'q',model:'fixture',maxTokens:8192,config:{endpoint:'https://fixture.invalid'},snap},request,key:'fixture',usageCost:()=>0,common:'',json:async()=>{calls++;return response({figures:[{imageId:'image',text:'坐标轴和实验的可见关系。',facts}]});}});
 await run();assert.equal(finished.result.segments[0].pageEvidence.facts.length,1);
 snap.slideCheckpoint={segments:finished.result.segments};await run();assert.equal(calls,1);assert.equal(finished.usage.reusedPages,1);assert.equal(finished.cost,0);
});
