const {test}=require('node:test'),assert=require('node:assert/strict');
const {runPdfVision}=require('../desktop/pdf-vision.cjs');
const labels='Initial rate of uptake\nSeries A\nSeries B\nExternal concentration (mM)\nV_{max}';
const rich={text:'图表的可见关系。',plots:[{title:'摄入曲线',xAxis:'外部浓度（mM）',yAxis:'初始摄入速率',series:[{label:'Series A',trend:'先上升，随后趋于平台。'},{label:'Series B',trend:'在图示范围内缓慢上升。'}],comparisons:['A在相同浓度时高于B。'],uncertain:['纵轴未注明单位，不推算数值。']}]};
async function run({cached=false,structuredFirst=false}={}){
 let calls=0,finished;const checkpoints=[],quote={id:'visual',reserved:1,model:'vision',maxTokens:8192,config:{endpoint:'https://fixture.invalid'},snap:{pdfVisionVersion:2,pdfPages:[{id:'p',page:'第1页',text:''}],...(cached?{pdfCheckpoint:{segments:[{segmentId:'p',page:'第1页',text:labels}]}}:{})}};
 await runPdfVision({quote,key:'offline',common:'只读图',usageCost:()=>.01,request:async(method,p)=>{if(method==='material.pdf_page')return{dataUrl:'data:image/jpeg;base64,AA=='};if(method==='cloud.finish')finished=p;if(method==='cloud.checkpoint')checkpoints.push(structuredClone(p.data));},json:async()=>{calls++;return{usage:{prompt_tokens:10,completion_tokens:10},choices:[{finish_reason:'stop',message:{content:JSON.stringify(structuredFirst||cached||calls===2?rich:{text:labels})}}]};}});
 return{calls,finished,checkpoints};
}
test('axis-label-only OCR triggers one real visual detail pass and bills both responses',async()=>{const r=await run();assert.equal(r.calls,2);assert.equal(r.finished.cost,.02);assert(r.finished.result.segments[0].text.includes('随后趋于平台'));assert(r.finished.result.segments[0].text.includes('相同浓度'));assert(r.checkpoints.some(p=>p.segments[0].text.includes('Initial rate')));});
test('a cached label-only page is enriched without paying for OCR again',async()=>{const r=await run({cached:true});assert.equal(r.calls,1);assert.equal(r.finished.cost,.01);assert(r.finished.result.segments[0].text.includes('随后趋于平台'));assert(r.finished.result.segments[0].text.includes('Initial rate'));});
test('structured curve relationships are preserved on the first pass without another request',async()=>{const r=await run({structuredFirst:true});assert.equal(r.calls,1);assert(r.finished.result.segments[0].text.includes('Series A'));assert(r.finished.result.segments[0].text.includes('随后趋于平台'));assert(r.finished.result.segments[0].text.includes('纵轴未注明单位'));});
test('unreadable curve relationships retain the original text and a local doubt instead of looping or blocking',async()=>{
 const quote={id:'q',reserved:1,model:'vision',maxTokens:8192,config:{endpoint:'https://fixture.invalid'},snap:{pdfVisionVersion:2,pdfPages:[{id:'p',page:'第1页',text:''}]}};let calls=0,finished;
 await runPdfVision({quote,key:'offline',common:'',usageCost:()=>.01,request:async(method,p)=>{if(method==='material.pdf_page')return{dataUrl:'data:image/jpeg;base64,AA=='};if(method==='cloud.finish')finished=p;},json:async()=>{calls++;return{usage:{prompt_tokens:1,completion_tokens:1},choices:[{finish_reason:'stop',message:{content:JSON.stringify({text:labels})}}]};}});
 assert.equal(calls,2);assert(finished.result.segments[0].text.includes('Initial rate'));assert(finished.result.segments[0].text.includes('【图表关系待核实】'));
});
test('all text receipts cached still reserve the one required graph-detail request',async()=>{
 const {createCloud}=require('../desktop/cloud.cjs');let frozen,reserved;const snap={action:'image',target:'lesson',name:'curve.pdf',evidence:[],blocks:[],pdfVisionVersion:2,pdfPages:[{id:'p'}],pdfCheckpoint:{segments:[{segmentId:'p',text:labels}]}};
 const cloud=createCloud({readKey:async()=>'offline',request:async(method,p)=>{if(method==='settings.get')return{};if(method==='cloud.snapshot')return structuredClone(snap);if(method==='cloud.quote'){frozen=p.snapshot;reserved=p.reserved;return{id:'q'};}if(method==='cloud.budget')return{};}});
 const quote=await cloud.prepare({action:'image',materialId:'pdf',automatic:true});assert.equal(quote.batchCount,1);assert.equal(frozen.pdfRequestUpper,1);assert.equal(reserved,.106496);
});
