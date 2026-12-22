const {mergeNative}=require('./slide-vision.cjs');
const {needsVisualDetails,hasVisualRelationship,visualText,schema,detailInstruction}=require('./visual-details.cjs');
const instruction='识别PDF原页的全部文字、表格、公式与非装饰图形。保留阅读顺序、注释、单位、上下角标；表格用Markdown，公式用LaTeX。图形必须描述坐标轴、每条线与图例对应、可见趋势、箭头起终点、结构和实验对照，不能只抄标签。不要凭图形猜精确坐标、曲线数据或专业结论，不使用外部知识；读不清处标待确认。';
async function runPdfVision({quote,request,json,key,usageCost,common}){
 const cached=new Map((quote.snap.pdfCheckpoint?.segments||[]).map(s=>[s.segmentId,s])),detailed=quote.snap.pdfVisionVersion>=2;
 quote.batched=true;quote.recordedCost=0;quote.usage={prompt_tokens:0,completion_tokens:0,batchesCompleted:0,unreportedBatches:0,reusedPages:cached.size};const segments=[],pageFailures=[],recognitionWarnings=[];const resilient=quote.snap.pdfVisionVersion>=3;
 const upper=quote.snap.pdfRequestUpper||Math.max(1,(quote.snap.pdfPages.length-cached.size)*(detailed?2:1)+[...cached.values()].filter(s=>detailed&&needsVisualDetails(s.text)).length),requestReserve=(quote.reserved||0)/upper;let knownCost=0;
 async function checkpoint(){await request('cloud.checkpoint',{id:quote.id,data:{kind:'pdf-pages-v1',segments,pageFailures,recognitionWarnings,usage:quote.usage,knownCost,costUpperBound:Math.min(quote.reserved||Infinity,knownCost+(quote.usage.unreportedBatches+1)*requestReserve),completedBatches:segments.length,totalBatches:quote.snap.pdfPages.length}});}
 async function call(page,raster,text,detail=false,retry=false){
  quote.pdfCostHold=Math.min(quote.reserved||Infinity,knownCost+(quote.usage.unreportedBatches+1)*requestReserve);quote.submitted=true;quote.batchPending=true;
  const response=await json(quote.config.endpoint+'/chat/completions',{method:'POST',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify({model:quote.model,messages:[{role:'system',content:common},{role:'user',content:[{type:'image_url',image_url:{url:raster.dataUrl}},{type:'text',text}]}],response_format:{type:'json_object'},enable_thinking:false,temperature:.1,max_tokens:retry?16384:quote.maxTokens})});
  quote.batchPending=false;const cost=usageCost(quote.model,response.usage);quote.recordedCost=cost===null||quote.recordedCost===null?null:quote.recordedCost+cost;knownCost+=cost||0;quote.usage.batchesCompleted++;
  if(detail)quote.usage.visualDetailRequests=(quote.usage.visualDetailRequests||0)+1;
  if(cost===null)quote.usage.unreportedBatches++;else{quote.usage.prompt_tokens+=response.usage.prompt_tokens;quote.usage.completion_tokens+=response.usage.completion_tokens;}
  let result,reason;const finish=response.choices?.[0]?.finish_reason;
  if(finish==='length')reason='识别回复被截断';else try{result=JSON.parse(response.choices?.[0]?.message?.content||'null');}catch{reason='识别回复格式不完整';}
  if(!detail&&(!result||typeof result.text!=='string'||!result.text.trim()||result.text.length>30000))reason||='没有返回完整识别文字';
  if(!reason)return result||{};
  if(resilient){pageFailures.push({segmentId:page.id,page:page.page,reason,finishReason:finish||null,retry,usage:response.usage});await checkpoint();}
  if(resilient&&!detail&&!retry){
   quote.usage.formatRetries=(quote.usage.formatRetries||0)+1;await request('cloud.check',{id:quote.id});await request('cloud.progress',{id:quote.id,stage:'generate',message:page.page+' 返回格式不完整，仅重新识别本页'});
   return call(page,raster,'仅识别这一页的全部可见文字、公式、表格及图形的直接可见关系。不要外部补充，不重复内容。只返回紧凑 JSON {"text":"全文，表格使用Markdown，公式保留上下标及正负号"}。\n页码：'+page.page,false,true);
  }
  if(detail)return{};
  if(resilient){recognitionWarnings.push({segmentId:page.id,page:page.page,reason});return{text:'【页面识别不完整】本页未可靠提取，保留原页供后续相关图形核验；不据此推断知识。'};}
  throw new Error(page.page+reason+'，原资料保留');
 }
 for(const page of quote.snap.pdfPages){
  if(quote.cancelled?.())throw new Error('预校对已取消');
  await request('cloud.check',{id:quote.id});let raster,segment=cached.get(page.id);
  if(segment&&(!detailed||!needsVisualDetails(segment.text))){segments.push(segment);await request('cloud.progress',{id:quote.id,stage:'validate',message:`复用已保存的 ${page.page}（${segments.length}/${quote.snap.pdfPages.length}）`,totalBatches:quote.snap.pdfPages.length,completedBatches:segments.length});continue;}
  if(!segment){
   raster=await request('material.pdf_page',{segmentId:page.id});await request('cloud.progress',{id:quote.id,stage:'generate',message:`正在识别 ${page.page}（${segments.length+1}/${quote.snap.pdfPages.length}）`,totalBatches:quote.snap.pdfPages.length,completedBatches:segments.length});
   const result=await call(page,raster,instruction+(detailed?schema:'只返回JSON {"text":"全文及表格、图表说明"}。')+(quote.snap.pageEvidenceVersion?require('./page-evidence.cjs').instruction:'')+'\n页码：'+page.page+'\n已有文字层（可能不全）：'+page.text);
   if(typeof result?.text!=='string'||!result.text.trim()||result.text.length>30000)throw new Error(page.page+'未返回完整识别文字，原资料保留');
   const details=detailed?visualText(result):'';segment={segmentId:page.id,page:page.page,text:mergeNative(page.preserve_text??page.native_text??page.text,result.text+(details?'\n\n'+details:'')),...(quote.snap.pageEvidenceVersion?{pageEvidence:require('./page-evidence.cjs').capture(result,{complete:!result.text.includes('【页面识别不完整】')})}:{})};
  }
  segments.push(segment);await checkpoint();
  if(detailed&&needsVisualDetails(segment.text)){
   raster||=await request('material.pdf_page',{segmentId:page.id});await request('cloud.progress',{id:quote.id,stage:'generate',message:'补识别 '+page.page+' 的曲线与图例关系',completedBatches:segments.length-1,totalBatches:quote.snap.pdfPages.length});
   const extra=await call(page,raster,detailInstruction+'\n页码：'+page.page,true),detail=visualText(extra)||extra?.text||'';
   segment.text+='\n\n'+(detail&&detail.length<15000&&hasVisualRelationship(detail)&&!needsVisualDetails(detail)?'【图形关系补充识别】\n'+detail:'【图表关系待核实】已保留原页文字，曲线关系尚未可靠识别，不据标签推断结论。');await checkpoint();
   if(quote.snap.pageEvidenceVersion){segment.pageEvidence=require('./page-evidence.cjs').merge(segment.pageEvidence,require('./page-evidence.cjs').capture(extra));if(segment.text.includes('【图表关系待核实】'))segment.pageEvidence.complete=false;await checkpoint();}
  }
  await request('cloud.progress',{id:quote.id,stage:'validate',message:`已识别 ${segments.length}/${quote.snap.pdfPages.length} 页`,completedBatches:segments.length});
 }
 await request('cloud.finish',{id:quote.id,result:{segments,recognitionWarnings},usage:quote.usage,cost:quote.recordedCost,costUpperBound:knownCost+quote.usage.unreportedBatches*requestReserve});
}
module.exports={runPdfVision};
