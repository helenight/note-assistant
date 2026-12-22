const instruction='逐张识别本页课件中提供的图片或图示。每张图片按其 imageId 返回一条完整说明，包括标题、文字标注、图例、坐标轴与单位、可直接读出的数据、趋势、结构与箭头连接、实验组对照和图中结论；流程可用 Mermaid，数据可用 Markdown 表格，公式用 LaTeX。只描述原图实际内容，不凭外部常识补上图中没有的机制、不猜精确坐标或模糊数值。装饰图片明确写“装饰图，无新增知识内容”。读不清的局部写“待确认”。返回 JSON {"figures":[{"imageId":"输入图片ID","text":"完整可编辑图示说明"}]}，不得漏图片。';
const {rasterizeSlide}=require('./slide-raster.cjs');
function mergeNative(native,visual){return [native?.trim(),visual?.trim()&&'【图片与图表识别】\n'+visual.trim()].filter(Boolean).join('\n\n');}
async function runSlideVision({quote,request,json,key,usageCost,common}){
  const cached=new Map((quote.snap.slideCheckpoint?.segments||[]).map(s=>[s.segmentId,s]));
  quote.batched=true;quote.recordedCost=0;quote.usage={prompt_tokens:0,completion_tokens:0,batchesCompleted:0,unreportedBatches:0};
  const segments=[];let completed=0;
  const total=quote.snap.slidePages.filter(page=>!cached.has(page.id)).reduce((n,page)=>n+Math.ceil(page.images.length/4),0);
  for(const page of quote.snap.slidePages){
    if(quote.cancelled?.())throw new Error('预校对已取消');
    if(cached.has(page.id)){segments.push(cached.get(page.id));quote.usage.reusedPages=(quote.usage.reusedPages||0)+1;continue;}
    await request('cloud.check',{id:quote.id});
    await request('cloud.progress',{id:quote.id,stage:'prepare',message:`正在读取 ${page.page} 的曲线、图形与图片`,totalBatches:total,completedBatches:completed});
    const raster=await request('material.slide_images',{segmentId:page.id});
    // An absent target must be visible locally, never silently disappear from
    // the page just because conversion returned fewer objects than extraction.
    raster.images=page.images.map(expected=>{
      const matches=(raster.images||[]).filter(image=>image.id===expected.id);
      return matches.length===1?matches[0]:{...expected,error:'未能取得此图形的唯一快照，原课件保留，请用同页 PDF 补充。'};
    });
    const descriptions=[],pageFacts=[];
    for(let i=0;i<raster.images.length;i++){
      const image=raster.images[i];
      if(image.error)continue;
      try{raster.images[i]=await rasterizeSlide(image);}catch(error){raster.images[i]={...image,error:'图形转换未完成：'+error.message};}
      for(const warning of image.warnings||[])descriptions.push(`图片 ${image.id}：${warning}`);
    }
    const available=raster.images.filter(image=>!image.error);
    for(const image of raster.images.filter(image=>image.error))descriptions.push(`图片 ${image.id}（${image.label}）：待确认：${image.error}`);
    for(let offset=0;offset<available.length;offset+=4){
      const batch=available.slice(offset,offset+4);
      await request('cloud.check',{id:quote.id});
      await request('cloud.progress',{id:quote.id,stage:'generate',message:`正在识别 ${page.page} 的图片与图示（${completed+1}/${total} 批）`,totalBatches:total,completedBatches:completed});
      const content=[{type:'text',text:instruction+(quote.snap.pageEvidenceVersion?'每条figures记录也要附带结构化facts。'+require('./page-evidence.cjs').instruction:'')+'\nvector-page 是本页矢量曲线和图形的原位置快照。逐一覆盖其中的曲线、坐标轴、颜色图例、箭头和图形关系，文字与图形结合识别；不要只复述文字。若快照还原警告指出某元素未显示，不推测其外观。快照中的嵌入图片与单独图片可能重复，同一知识不重复扩写。\n课件页码：'+page.page+'\n快照还原警告：'+raster.images.flatMap(image=>image.warnings||[]).join('\n')+'\n本页已直接提取的文字与图表数据（不是图片的替代）：\n'+(page.native_text||page.text||'').slice(0,20000)}];
      for(const image of batch)content.push({type:'text',text:'imageId：'+image.id+'；原图名称：'+image.label},{type:'image_url',image_url:{url:image.dataUrl}});
      quote.submitted=true;quote.batchPending=true;
      const response=await json(quote.config.endpoint+'/chat/completions',{progress:{id:quote.id,label:'识别'+page.page+'中的图片'},method:'POST',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify({model:quote.model,messages:[{role:'system',content:common},{role:'user',content}],response_format:{type:'json_object'},enable_thinking:false,temperature:.1,max_tokens:quote.maxTokens})});
      quote.batchPending=false;const cost=usageCost(quote.model,response.usage);
      quote.recordedCost=cost===null||quote.recordedCost===null?null:quote.recordedCost+cost;quote.usage.batchesCompleted++;
      if(cost===null)quote.usage.unreportedBatches++;else{quote.usage.prompt_tokens+=response.usage.prompt_tokens;quote.usage.completion_tokens+=response.usage.completion_tokens;}
      let result;try{result=JSON.parse(response.choices?.[0]?.message?.content||'null');}catch{}
      for(const image of batch){
        const matches=Array.isArray(result?.figures)?result.figures.filter(item=>item.imageId===image.id):[];
        const text=matches.length===1&&typeof matches[0].text==='string'&&matches[0].text.trim()&&matches[0].text.length<=30000?matches[0].text:'待确认：本次未返回这张图的完整说明，原课件图片保留。';
        descriptions.push(`图片 ${image.id}（${image.label}）：\n${text}${response.choices?.[0]?.finish_reason==='length'?'\n待确认：本批识别返回达到长度上限。':''}`);
        if(matches.length===1)pageFacts.push(...require('./page-evidence.cjs').capture(matches[0]).facts.map(f=>({...f,region:undefined})));
      }
      completed++;
      await request('cloud.progress',{id:quote.id,stage:'validate',message:`已识别 ${page.page}，核查图片对应关系`,completedBatches:completed});
    }
    segments.push({segmentId:page.id,page:page.page,text:mergeNative(page.preserve_text??page.native_text??page.text,descriptions.join('\n\n')),...(quote.snap.pageEvidenceVersion?{pageEvidence:require('./page-evidence.cjs').capture({facts:pageFacts},{complete:!descriptions.some(t=>/待确认|长度上限/.test(t))})}:{})});
    await request('cloud.checkpoint',{id:quote.id,data:{segments,completedBatches:completed,totalBatches:total}});
  }
  await request('cloud.progress',{id:quote.id,stage:'save',message:'图片与原生图表已处理，正在保存；局部疑点保留在对应页',totalBatches:completed,completedBatches:completed});
  await request('cloud.finish',{id:quote.id,result:{segments},usage:quote.usage,cost:quote.recordedCost});
}
module.exports={runSlideVision,mergeNative};
