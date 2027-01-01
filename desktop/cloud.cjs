const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const {proofreadingBatches,resolveEditsSafely}=require('./proofread.cjs');
const {proofreadPrefix,bounded,manualEdit,coverage}=require('./proofread-checkpoint.cjs');
const {buildLessonTerms}=require('./lesson-terms.cjs');
const {reviewTerminology}=require('./term-review.cjs');
const {readChatStream}=require('./chat-stream.cjs');
const {runPdfVision}=require('./pdf-vision.cjs');
const {runSlideVision}=require('./slide-vision.cjs');
const verification=require('./web-verification.cjs');
const {needsVisualDetails}=require('./visual-details.cjs');
const {focusPlan,runFocus}=require('./focus.cjs');
const {FLASH_1017,FLASH_1214,DEFAULT_FLASH,isFlash,chatPayload,effectiveThinkingBudget}=require('./model-protocol.cjs');
const promptContract=require('./prompt-contract.cjs');
const reviewPack=require('./review-pack.cjs');

const DEEPSEEK_PRO='deepseek-v4-pro-0813';
// Speech: qwen-audio-3.1 bills input/output tokens (Beijing price checked
// 2026-10-25); the older qwen3 model bills by audio seconds and is being
// retired by the provider (2027-03-01). The legacy constant is kept only for
// historical receipts and already-submitted task polling.
const SPEECH_ASR='qwen-audio-3.1-asr-flash-filetrans';
const SPEECH_LEGACY='qwen3-asr-flash-filetrans';
const SPEECH_TOKEN_PRICE=Object.freeze({input:.8,output:2.7});
// The vendor does not publish a token-per-second conversion, so the hold before
// submitting uses a conservative estimate and the receipt keeps whatever usage
// the task actually returns.
const SPEECH_TOKENS_PER_SECOND=Object.freeze({input:25,output:5});
// A review pack carries one lesson's adopted cards plus the classroom evidence
// they cite. Its payload is legitimately much larger than a single generic
// text action, so it keeps a guard, but a lesson-sized one.
const REVIEW_PACK_INPUT_MAX=300000;
const DEFAULTS = Object.freeze({providerName:'阿里云百炼',region:'cn-beijing',workspaceId:'',onlineVerification:true,deepNotesReview:false,
  textModel:DEFAULT_FLASH,notesModel:DEFAULT_FLASH,auditModel:DEFAULT_FLASH,reviewVersion:7,visionModel:DEFAULT_FLASH,figureModel:DEFAULT_FLASH,speechModel:SPEECH_ASR});
const MODEL_OPTIONS={text:[DEFAULT_FLASH,FLASH_1017,DEEPSEEK_PRO],notes:[DEFAULT_FLASH,FLASH_1017,DEEPSEEK_PRO],audit:[DEFAULT_FLASH,FLASH_1017,DEEPSEEK_PRO],vision:[DEFAULT_FLASH,FLASH_1017],figure:[DEFAULT_FLASH,FLASH_1017],speech:[SPEECH_ASR]};
function normalizeWorkspaceId(value){
  const raw=String(value||'').trim();
  if(!raw)return '';
  if(/^[a-zA-Z0-9-]{1,100}$/.test(raw))return raw;
  let parsed;
  try{parsed=new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)?raw:'https://'+raw);}
  catch{throw new Error('业务空间 ID 或 API Host 格式无效，请从新版百炼控制台复制 API Host');}
  const pathname=parsed.pathname.replace(/\/+$/,'');
  if(parsed.protocol!=='https:'||parsed.username||parsed.password||parsed.port||parsed.search||parsed.hash||!['','/compatible-mode/v1','/api/v1'].includes(pathname))throw new Error('业务空间 ID 或 API Host 格式无效，请从新版百炼控制台复制 API Host');
  if(parsed.hostname==='dashscope.aliyuncs.com')return '';
  const match=/^([a-zA-Z0-9-]{1,100})\.cn-beijing\.maas\.aliyuncs\.com$/.exec(parsed.hostname);
  if(!match)throw new Error('仅支持华北2（北京）的业务空间 API Host（{WorkspaceId}.cn-beijing.maas.aliyuncs.com）或业务空间 ID');
  return match[1];
}
function configuration(value={}) {
  const config={...DEFAULTS,...value};
  const previousVersion=Number(value.reviewVersion)||0;
  // Qwen is retired for new requests. Migrate saved choices to the documented
  // DeepSeek default; the settings panel recommends Pro when quality matters.
  for(const kind of ['text','notes','audit','vision','figure'])if(/^qwen/.test(config[kind+'Model']))config[kind+'Model']=DEFAULT_FLASH;
  if(previousVersion<5&&value.auditModel===DEEPSEEK_PRO)config.auditModel=DEFAULT_FLASH;
  // reviewVersion 7 moves saved Flash 1017 choices to the current 1214
  // snapshot and retires the legacy Qwen3 speech option (provider stops it on
  // 2027-03-01; no new purchases after 2026-12-30). Snapshot 1017 stays
  // selectable afterwards for reproducing old results.
  if(previousVersion<7){
    for(const kind of ['text','notes','audit','vision','figure'])if(config[kind+'Model']===FLASH_1017)config[kind+'Model']=DEFAULT_FLASH;
    config.speechModel=SPEECH_ASR;
  }
  if(config.speechModel===SPEECH_LEGACY)config.speechModel=SPEECH_ASR;
  config.reviewVersion=7;
  for(const kind of ['text','notes','audit','vision','figure','speech'])if(!config[kind+'Model'])config[kind+'Model']=DEFAULTS[kind+'Model'];
  config.workspaceId=normalizeWorkspaceId(config.workspaceId);
  if(config.workspaceId&&!/^[a-zA-Z0-9-]{1,100}$/.test(config.workspaceId))throw new Error('业务空间 ID 格式无效，请复制控制台的 WorkspaceId');
  config.region='cn-beijing';config.providerName='阿里云百炼';
  for(const [kind,names] of Object.entries(MODEL_OPTIONS))if(!names.includes(config[kind+'Model']))throw new Error('请选择已核对价格的模型');
  config.onlineVerification=config.onlineVerification!==false;
  config.deepNotesReview=config.deepNotesReview===true;
  config.endpoint='https://'+(config.workspaceId?config.workspaceId+'.cn-beijing.maas.aliyuncs.com':'dashscope.aliyuncs.com')+'/compatible-mode/v1';
  return Object.fromEntries(Object.keys({...DEFAULTS,endpoint:''}).map(key=>[key,config[key]]));
}
const common=promptContract.common();
const organizeSystem=promptContract.organizeSystem();
const organizeInstruction='把每个片段按知识点归类，用短标题及分点文字组织。机制或过程保留步骤顺序，重复表述可合并但不得损失信息。不同片段不得混合、交换或遗漏内容，不编造片段 ID。每个输入 partId 必须对应且仅对应一个输出，格式 {"parts":[{"partId":"输入的partId","text":"知识点标题\\n• 要点\\n• 要点；不清楚的内容写待确认"}]}。';
function organizationBatches(snap) {
  const spans=snap.materialSegments.filter(span=>span.text.replace(/^备注[：:]\s*$/gm,'').trim());
  if(!spans.length)throw new Error('没有可分点的文字，请先提取或采用识别结果');
  if(spans.reduce((sum,span)=>sum+span.text.length,0)>400000)throw new Error('这份资料过长，请拆分为较小文件后整理');
  const parts=[];
  for(const span of spans){
    let remaining=span.text,index=0,offset=0;
    while(remaining.length){
      let end=Math.min(3500,remaining.length);
      if(end<remaining.length){
        const boundary=Math.max(remaining.lastIndexOf('\n',end),remaining.lastIndexOf('。',end),remaining.lastIndexOf('；',end));
        if(boundary>1750)end=boundary+1;
        // Never split a UTF-16 surrogate pair.
        if(/[\uD800-\uDBFF]/.test(remaining[end-1]))end--;
      }
      const value=remaining.slice(0,end);remaining=remaining.slice(end);
      if(value.trim())parts.push({partId:span.id+':'+index++,segmentId:span.id,page:span.page,text:value,offset,...(span.recordingMarkers?.length?{recordingMarkers:span.recordingMarkers}:{})});
      offset+=Array.from(value).length;
    }
  }
  const batches=[];let group=[],size=0;
  for(const part of parts){
    if(group.length&&size+part.text.length>4200){batches.push(group);group=[];size=0;}
    group.push(part);size+=part.text.length;
  }
  if(group.length)batches.push(group);
  return batches.map(parts=>({parts,messages:[{role:'system',content:organizeSystem},{role:'user',content:organizeInstruction+'\n待整理片段：\n'+JSON.stringify(parts)}]}));
}
const instructions={
  assignments:'提取老师明确布置的课后作业、阅读、实验报告或提交任务，不能把普通例题或讲解当作作业。只依据给定资料；不确定的要求写待确认，未说明的截止时间写未说明。返回 {"assignments":[{"title":"作业标题","text":"需要完成的内容","quote":"某一条引用资料中可逐字找到的老师原话","detail":"截止时间、提交方式和要求；未提到则明确未说明","sourceIds":["资料ID"]}]}。没有明确作业则返回空数组，禁止编造。',
  focus:promptContract.FOCUS.instruction,
  review_pack:promptContract.REVIEW_PACK.task,
  notes:'按老师讲课逻辑整理适中详细的笔记，合并重复说明，保留关键解释、推导和代表例题。返回 {"blocks":[{"title":"'+promptContract.TITLE.field+'","kind":"概念或结构或功能或机制或推导或例题或待确认","text":"正文","sourceIds":["资料ID"]}],"summary":[{"title":"复习重点","text":"简明摘要","sourceIds":["资料ID"]}]}。'+promptContract.TITLE.instructionRule+'录音是课堂顺序主要依据。不要擅自补充。',
  summary:'从当前笔记和确认资料整理复习摘要，保留易混点、机制与关键概念。返回 {"summary":[{"title":"重点","text":"摘要正文","sourceIds":["资料ID"]}]}。',
  map:'整理整门课程的知识体系，章节为一级节点，章内按概念、结构、功能、机制和相互关系组织，可调整课堂顺序。节点标题用关键词或短句，说明放在 text。返回 {"nodes":[{"id":"唯一短ID","parentId":null,"title":"章节或知识点","text":"解释和机制要点","sourceIds":["资料ID"]}]}，根分支 parentId 为 null，子节点 parentId 必须是已有节点 ID，禁止循环。最多120个节点。',
  quiz:'仅从不存在待确认内容的确认资料出题。严格按 count 数量、types 题型、difficulty 难度生成。返回 {"questions":[{"type":"单选或判断或名词解释或简答或机制说明","prompt":"题干","options":["选项A","选项B","选项C","选项D"],"answer":"参考答案","explanation":"依据资料的解析","points":["参考得分点"],"sourceIds":["资料ID"]}]}。单选必须四个选项，answer 必须为 A/B/C/D；判断 answer 必须为 正确/错误；主观题 answer 为参考正文。每题1至10个得分点。',
  grade:'严格按 question.points 顺序逐项对照学生 response，每个得分点0至1分，列出缺失或错误依据，不因与答案措辞不同扣分。返回 {"points":[{"earned":0,"reason":"得分或遗漏原因"}],"feedback":"简要反馈"}，points 数量与参考得分点完全相同。',
  image:'识别图片中的印刷和手写中文，保留段落、表格（文字表格）、公式（LaTeX文本）。流程或示意图用可编辑 Mermaid 文本描述，曲线只记录能可靠读出的标题、轴、趋势与数据，不能推测未标明数值。无法可靠识别或重建的内容写待确认。返回 {"segments":[{"page":"照片识别结果","text":"识别的完整文字、公式与图表描述"}]}。'
};
function rates(model,input=0) {
  if(model===SPEECH_ASR)return {input:SPEECH_TOKEN_PRICE.input,output:SPEECH_TOKEN_PRICE.output};
  if(model===SPEECH_LEGACY)return {second:.00022};
  if(model==='qwen-plus-2025-12-01')return input<=131072?{input:.8,output:2}:input<=262144?{input:2.4,output:20}:{input:4.8,output:48};
  // Beijing list price verified 2026-10-14; no speculative cache discount.
  if(model==='qwen3.8-max-0902')return{input:12,output:36};
  // Reserve the Beijing busy-hour price; cache/idle discounts are not assumed.
  if(model==='deepseek-v4-pro-0813')return{input:9,output:27};
  // Beijing busy-hour list price verified 2026-12-22 (1017 and 1214 share the
  // same price). Idle/cache discounts
  // are not assumed in reservations or the displayed standard-price estimate.
  if(isFlash(model))return{input:2,output:8};
  if(model==='qwen3-vl-plus')return input<=32768?{input:1,output:10}:input<=131072?{input:1.5,output:15}:{input:3,output:30};
  throw new Error('模型价格尚未核对');
}
function usageCost(model,usage) {
  if(model===SPEECH_LEGACY){const seconds=usage?.seconds;if(typeof seconds!=='number'||!Number.isFinite(seconds)||seconds<0)return null;return seconds*rates(model).second;}
  if(model===SPEECH_ASR){
    // Token-billed: only an exact receipt from the task is accepted as cost.
    const input=usage?.input_tokens??usage?.prompt_tokens,output=usage?.output_tokens??usage?.completion_tokens;
    if(![input,output].every(x=>typeof x==='number'&&Number.isFinite(x)&&x>=0))return null;
    return (input*SPEECH_TOKEN_PRICE.input+output*SPEECH_TOKEN_PRICE.output)/1e6;
  }
  const input=usage?.prompt_tokens,output=usage?.completion_tokens;
  if(![input,output].every(x=>typeof x==='number'&&Number.isFinite(x)&&x>=0))return null;
  const rate=rates(model,input);return (input*rate.input+output*rate.output)/1e6;
}
// Money held before a speech task is submitted. Token-billed models have no
// published tokens-per-second figure, so the hold is an estimate; the receipt
// replaces it whenever the task reports real token usage.
function speechReserve(model,seconds){
  if(model===SPEECH_LEGACY)return seconds*rates(model).second*1.1;
  return seconds*(SPEECH_TOKENS_PER_SECOND.input*SPEECH_TOKEN_PRICE.input+SPEECH_TOKENS_PER_SECOND.output*SPEECH_TOKEN_PRICE.output)/1e6*1.1;
}
function speechBody(model,objectKey,vocabulary){
  const parameters={channel_id:[0]};
  if(model===SPEECH_ASR){
    parameters.language_hints=['zh','en'];
    if(vocabulary&&Object.keys(vocabulary).length)parameters.vocabulary=vocabulary;
    return {model,input:{file_urls:['oss://'+objectKey]},parameters};
  }
  parameters.enable_itn=false;parameters.enable_words=false;
  return {model,input:{file_url:'oss://'+objectKey},parameters};
}
function transcriptionUrl(output){
  const first=Array.isArray(output?.results)?output.results[0]:null;
  return first?.transcription_url||output?.result?.transcription_url||null;
}
function speechTaskFailed(output){
  const first=Array.isArray(output?.results)?output.results[0]:null;
  return first?.subtask_status==='FAILED';
}
// Read ISO-BMFF movie duration without decoding or loading an entire recording.
async function audioDuration(filename) {
  if(path.extname(filename).toLowerCase()==='.mp3'){
    const {parseFile}=await import('music-metadata');
    let metadata;
    try{metadata=await parseFile(filename,{duration:true,skipCovers:true});}
    catch{throw new Error('无法读取 MP3 录音时长，请检查文件是否损坏或另存为标准 MP3');}
    const duration=metadata.format.duration;
    if(!duration||!Number.isFinite(duration)||duration>43200)throw new Error('无法读取 MP3 录音时长或录音超过12小时');
    return duration;
  }
  const handle=await fs.promises.open(filename,'r');
  try {
    const size=(await handle.stat()).size;
    async function scan(start,end,depth=0) {
      if(depth>4)return null;
      let position=start;
      while(position+8<=end){
        const header=Buffer.alloc(16);await handle.read(header,0,16,position);
        let length=header.readUInt32BE(0),offset=8;
        const type=header.toString('ascii',4,8);
        if(length===1){length=Number(header.readBigUInt64BE(8));offset=16;}else if(length===0)length=end-position;
        if(!Number.isSafeInteger(length)||length<offset||position+length>end)break;
        if(type==='mvhd'){
          const body=Buffer.alloc(32);await handle.read(body,0,Math.min(32,length-offset),position+offset);
          const v=body[0];if(v!==0&&v!==1)throw new Error('录音时间信息不受支持，请另存为标准M4A');
          const scale=v===1?body.readUInt32BE(20):body.readUInt32BE(12);
          const duration=v===1?Number(body.readBigUInt64BE(24)):body.readUInt32BE(16);
          if(scale&&duration>0)return duration/scale;
        }
        if(type==='moov'){const result=await scan(position+offset,position+length,depth+1);if(result)return result;}
        position+=length;
      }
      return null;
    }
    const duration=await scan(0,size);
    if(!duration||!Number.isFinite(duration)||duration>43200)throw new Error('无法读取录音时长或录音超过12小时，请先将录音另存为标准 M4A');
    return duration;
  } finally{await handle.close();}
}
class ServiceError extends Error {
  constructor(message,rejected=false,transient=false){super(message);this.rejected=rejected;this.transient=transient;}
}
function inspectionFailure(code,rejected){
  const issue=new ServiceError('百炼内容检查未通过，请人工核对本批资料，不要重复提交。',rejected,false);
  issue.providerCode=code;
  return issue;
}
function checkedUrl(value,kind='api') {
  const url=new URL(value);
  if(url.protocol==='http:'&&kind==='result')url.protocol='https:';
  const allowed=kind==='api'?url.hostname==='dashscope.aliyuncs.com'||/^[a-zA-Z0-9-]+\.cn-beijing\.maas\.aliyuncs\.com$/.test(url.hostname):/^[a-zA-Z0-9.-]+\.aliyuncs\.com$/.test(url.hostname);
  if(url.protocol!=='https:'||!allowed||url.username||url.password||url.port)throw new ServiceError('百炼返回的服务地址无效，已停止发送资料');
  return url.href;
}
function studyNotesPlan(snap){
  const plan=require('./study-notes.cjs').plan(snap);
  const cleanup={role:'cleanup',input:Math.max(1,plan.lectureChars),output:Math.max(1,plan.lectureChars)};
  return {...plan,transcriptClean:true,stageCount:(plan.stageCount||7)+1,stageBudgets:[cleanup,...(plan.stageBudgets||[])],batches:[],maxStages:plan.maxStages||21,synthesisInputBound:Math.max(1,plan.lectureChars),draftMaxTokens:16384,
    auditEnabled:false,sourceAuditEnabled:false,structuredFigures:false,
    thinkingBudget:0,auditThinkingBudget:0,sourceThinkingBudget:0,aliases:{}};
}
function createCloud({request,readKey,nativeImage,fetchImpl=fetch,sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms)),glossaryTerms=async()=>[],lessonOutline=async()=>null,cacheDirectory=null}) {
  const quotes=new Map(),active=new Set(),cancelled=new Set();
  async function call(url,options={},kind='api') {
    let response;
    try {response=await fetchImpl(checkedUrl(url,kind),{...options,redirect:'error',signal:options.signal||AbortSignal.timeout(180000)});}
    catch(error){if(error instanceof ServiceError)throw error;throw new ServiceError('网络请求中断。本次请求未重复发送，已返回的结果和原资料保留。',false,true);}
    if(!response.ok){
      const messages={401:'API Key 无效、已删除，或与当前业务空间/地域不匹配；请在新版百炼控制台确认后重新填写北京地域的按量付费密钥（sk- 开头）',403:'没有模型权限、Key 被模型或 IP 白名单限制、业务空间不匹配，或免费额度已用完；请在新版百炼控制台检查业务空间授权、Key 权限和额度',429:'百炼请求过于频繁，请稍后再试',400:'百炼未接受请求，请检查模型权限、业务空间和资料格式'};
      // Billing failures can use HTTP 400 or 403. Inspect only known error
      // codes; never echo the response message (which can contain user data).
      let code='';try{const value=await response.json();const raw=value.error?.code||value.code;if(typeof raw==='string'&&/^[A-Za-z0-9_.-]{1,100}$/.test(raw))code=raw;}catch{}
      if(code==='data_inspection_failed')throw inspectionFailure(code,response.status>=400&&response.status<500);
      const billing=code==='Arrearage'||code==='isv.OUT_OF_SERVICE';
      const error=new ServiceError(billing?'百炼账户欠费或余额不足，云端暂时无法处理。请在阿里云检查账户余额和欠费状态，服务恢复后点击继续；已有资料和结果已保留。':messages[response.status]||'百炼服务暂时不可用，已返回的结果和原资料保留',billing||response.status>=400&&response.status<500,!billing&&(response.status===429||response.status>=500));
      if(code)error.providerCode=code;
      error.httpStatus=response.status;
      throw error;
    }
    return response;
  }
  async function json(url,options={},kind='api') {
    if(url.endsWith('/chat/completions')){
      const {progress:live,deadlineMs,...requestOptions}=options;let payload;
      try{payload=chatPayload(JSON.parse(requestOptions.body));if(/^qwen/.test(payload.model||''))throw new Error('旧任务使用已停用的千问模型。已有结果保留，请以当前 DeepSeek 设置重新生成。');}catch(error){throw new ServiceError(error.message,true);}
      const controller=new AbortController();let idle,wall,last=0;
      const reset=()=>{clearTimeout(idle);idle=setTimeout(()=>controller.abort(),90000);};reset();wall=setTimeout(()=>controller.abort(),deadlineMs||(payload.max_tokens+(payload.thinking_budget||0)>8192?1200000:480000));
      try{requestOptions.body=JSON.stringify({...payload,stream:true,stream_options:{include_usage:true}});const response=await call(url,{...requestOptions,signal:controller.signal},kind);
        if((response.headers.get('content-type')||'').includes('text/event-stream'))return await readChatStream(response,{onThinking:async()=>{reset();if(live&&Date.now()-last>=1000){last=Date.now();await request('cloud.progress',{id:live.id,stage:'generate',message:live.label+' · 正在核查课堂逻辑与专业表述'});}},onText:async count=>{reset();if(live&&Date.now()-last>=1000){last=Date.now();await request('cloud.progress',{id:live.id,stage:'generate',message:live.label+' · 已收到 '+count+' 字符'});}}});
        const body=await response.text();if(body.length>8e6)throw new ServiceError('百炼返回结果过大');return JSON.parse(body);
      }catch(error){if(error.streamError){
          if(error.providerCode==='data_inspection_failed')throw inspectionFailure(error.providerCode,false);
          const issue=new ServiceError('百炼流式响应中断'+(error.providerCode?'（'+error.providerCode+'）':''),false,true);
          issue.providerCode=error.providerCode;throw issue;
        }
        if(error.partialContent){try{JSON.parse(error.partialContent);return{choices:[{finish_reason:'stop',message:{content:error.partialContent}}],streamedInterrupted:true};}catch{}}
        if(error instanceof ServiceError)throw error;throw new ServiceError('网络响应未完整返回，已收到的内容和原资料保留。',false,true);
      }finally{clearTimeout(idle);clearTimeout(wall);}
    }
    const response=await call(url,options,kind);
    const body=await response.text();
    if(body.length>8e6)throw new ServiceError('百炼返回结果过大，任务未自动重发');
    try{return JSON.parse(body);}catch{throw new ServiceError('百炼返回的结果无法解析，请查看用量记录');}
  }
  async function readConfig(){return configuration(await request('settings.get',{key:'provider_config'})||{});}
  async function prepare(params) {
    if(params.action==='proofread'&&params.repairJobId){
      const parent=await request('cloud.internal',{id:params.repairJobId});
      const source=JSON.parse(parent.snapshot);
      if(source.action!=='proofread'||parent.adopted)throw new Error('只能补校尚未采用的预校对记录。');
      const ids=(source.referenceEvidence||[]).map(r=>r.materialId);
      params={action:'proofread',repairJobId:params.repairJobId,materialId:source.materialId,
        automatic:!!source.automatic,...(ids.length&&ids.every(Boolean)?{referenceIds:[...new Set(ids)]}:{})};
    }
    const config=await readConfig();
    if(!await readKey())throw new Error('请先在设置中保存百炼 API 密钥');
    const snap=await request('cloud.snapshot',{...params,...(params.action==='notes'?{automaticNotes:true}:{}),handsFree:!!params.automatic});
    snap.providerHost=new URL(config.endpoint).origin;
    const action=snap.action;
    if(['audio','proofread','notes'].includes(action)&&snap.referencePending?.length){
      const names=[...new Set(snap.referencePending.map(item=>item.name))].join('、');
      throw new Error('这些教材或课件还有未识别页面：'+names+'；请先完成图片识别，再'+({audio:'转写录音',proofread:'预校对',notes:'生成笔记'})[action]);
    }
    const pdfNew=snap.pdfPages?snap.pdfPages.length-(snap.pdfCheckpoint?.segments.length||0):0;
    const cachedSlides=new Set((snap.slideCheckpoint?.segments||[]).map(s=>s.segmentId)),newSlides=snap.slidePages?.filter(p=>!cachedSlides.has(p.id));
    const pdfDetails=snap.pdfVisionVersion>=2?(snap.pdfCheckpoint?.segments||[]).filter(s=>needsVisualDetails(s.text)).length:0;
    const pdfRemaining=pdfNew+pdfDetails,pdfUpper=pdfNew*(snap.pdfVisionVersion>=2?2:1)+pdfDetails;
    if(snap.pdfPages)snap.pdfRequestUpper=pdfUpper;
    // Automatic source cleanup stays local to supplied material. Targeted,
    // source-backed professional web verification runs on the resulting cards.
    snap.onlineVerification=!params.automatic&&config.onlineVerification&&['proofread','organize'].includes(action)&&verification.supported(config.textModel);
    let model=action==='notes'?config.notesModel:config.textModel,maxTokens=8192,inputTokens=0,seconds=0,messages,batches,prefix,speechVocabulary=null;
    if(action==='audio'){
      model=config.speechModel;seconds=Math.ceil(snap.reviewClip?snap.reviewClip.end-snap.reviewClip.start:await audioDuration(snap.path));
      if(!snap.reviewClip&&(await fs.promises.stat(snap.path)).size>256*1024*1024)throw new Error('当前临时上传支持不超过256MB的录音，请先降低录音码率或分段');
      if(params.estimateOnly)snap.estimateOnly=true;
      else if(model===SPEECH_ASR)speechVocabulary=await speechHotwords(snap);
    }else if(snap.assistVersion){
      snap.onlineVerification=false;model=config.auditModel;maxTokens=4096;
      batches=require('./review-assist.cjs').batches(snap);
    }else if(action==='organize'||action==='proofread'){
      batches=organizationBatches(snap);
      if(action==='organize'&&snap.automatic)for(const batch of batches)batch.messages[1].content='自动分点整理：只增加短标题、换行和项目符号，原句全部逐字保留，不改写、不删减，不新增事实、数值或公式。标题从原文短词归纳。保留 LaTeX 公式及上下标。'+batch.messages[1].content;
      if(action==='proofread'){
        snap.lessonTerms=await lessonTerms(snap.referenceEvidence,snap.termCourse);
        const raw=batches;
        batches=proofreadingBatches(bounded(raw),snap);
        prefix=await proofreadPrefix(request,snap,model,batches,raw);
        if(params.repairJobId&&snap.proofreadResume?.jobId!==params.repairJobId)
          throw new Error('资料、设置或最新任务已变更，不能只补校缺失片段。未发送任何请求。');
        batches=prefix?.plan||batches;
        if(params.repairJobId&&prefix){
          const parts=batches.slice(prefix.count).flatMap(b=>b.parts);
          if(!parts.length)throw new Error('没有待补校的片段，无需重发。');
          snap.proofreadResume.requestParts=parts.map(p=>p.partId);
          snap.proofreadResume.manualCount=prefix.manual;
        }
        snap.referenceUsedIds=[...new Set(batches.flatMap(b=>b.referenceIds))];
      }
    }else if(action==='focus'){
      snap.focusPlan=focusPlan(snap,common,instructions.focus);
    }else if(action==='notes'){
      // Atomic study notes with a coverage audit and review pack.
      snap.notesPlan=studyNotesPlan(snap);
      maxTokens=32768;
      snap.notesPlan.sourceThinkingBudget=['qwen3.8-max-0902','deepseek-v4-pro-0813'].includes(config.notesModel)?4096:0;
      snap.notesPlan.auditThinkingBudget=['qwen3.8-max-0902','deepseek-v4-pro-0813'].includes(config.auditModel)?16384:0;
      inputTokens=snap.notesPlan.synthesisInputBound;if(snap.notesPlan.workflow?.startsWith('refine'))maxTokens=8192;
      if(snap.notesPlan.workflow==='refine_source')model=config.notesModel;
    }else if(action==='image'){
      model=config.visionModel;
      if(snap.pdfPages||snap.slidePages){inputTokens=16384+4096;}
      else{
      const original=nativeImage.createFromPath(snap.path);
      if(original.isEmpty())throw new Error('图片无法读取，请检查 JPG 或 PNG 文件');
      const {width,height}=original.getSize();
      const factor=Math.min(1,1600/Math.max(width,height));
      const resized=factor<1?original.resize({width:Math.round(width*factor),height:Math.round(height*factor),quality:'best'}):original;
      const data=resized.toJPEG(90);
      messages=[{role:'system',content:common},{role:'user',content:[{type:'image_url',image_url:{url:'data:image/jpeg;base64,'+data.toString('base64')}},{type:'text',text:instructions.image}]}];
      // Reserve more image tokens than a 1600px image normally needs; include text overhead.
      inputTokens=16384+Buffer.byteLength(common+instructions.image,'utf8')+512;
      }
    }else if(action==='review_pack'){
      // One REVIEW_PACK call. The payload holds only already-adopted notes and
      // classroom evidence, so there is no batching fallback to reserve. A
      // compact full-lesson pack still needs the model's full output budget;
      // 16384 tokens cut the JSON off mid-object (finish_reason "length").
      maxTokens=32768;
      messages=reviewPack.messages(snap,common);
      inputTokens=Buffer.byteLength(JSON.stringify(messages),'utf8')+512;
      if(inputTokens>REVIEW_PACK_INPUT_MAX)throw new Error('本次资料超过首版单次处理范围，请按课次拆分资料或缩小测试范围');
    }else{
      maxTokens=action==='test'?64:action==='grade'?4096:8192;
      const content=action==='test'?'连接测试，请只返回 JSON {"ok":true}。':instructions[action]+'\n学习资料（sourceIds 使用 evidence.id）：\n'+JSON.stringify({...snap,path:undefined});
      messages=[{role:'system',content:common},{role:'user',content}];
      inputTokens=Buffer.byteLength(JSON.stringify(messages),'utf8')+512;
      if(inputTokens>110000)throw new Error('本次资料超过首版单次处理范围，请按课次拆分资料或缩小测试范围');
    }
    const rate=rates(model,inputTokens);
    const thinking=snap.notesPlan?.thinkingBudget||0;
    const auditPrice=snap.notesPlan?.auditEnabled?rates(snap.notesPlan.auditModel||model,snap.notesPlan.auditInputBound):null;
    const auditReserve=snap.notesPlan?.auditEnabled?(snap.notesPlan.auditInputBound*auditPrice.input+(8192+(snap.notesPlan.auditThinkingBudget||0))*auditPrice.output)/1e6:0;
    const sourcePrice=snap.notesPlan?.sourceAuditEnabled?rates(snap.notesPlan.sourceModel,snap.notesPlan.auditInputBound):null;
    const sourceReserve=snap.notesPlan?.sourceAuditEnabled?(snap.notesPlan.auditInputBound*sourcePrice.input+(8192+snap.notesPlan.sourceThinkingBudget)*sourcePrice.output)/1e6:0;
    const slideReserve=newSlides?.reduce((sum,page)=>{for(let i=0;i<page.images.length;i+=4){const n=Math.min(4,page.images.length-i)*16384+4096+Buffer.byteLength((page.native_text||page.text||'').slice(0,20000),'utf8');const r=rates(model,n);sum+=(n*r.input+maxTokens*r.output)/1e6;}return sum;},0);
    const groundedReserve=snap.notesPlan?.stageBudgets?.reduce((sum,stage)=>{if(stage.role==='local')return sum;const stageModel=stage.role==='search'?config.textModel:stage.role==='vision'?(snap.notesPlan.structuredFigures?config.figureModel:config.visionModel):['auditor','professional'].includes(stage.role)?config.auditModel:model,price=rates(stageModel,stage.input||inputTokens),budget=effectiveThinkingBudget(stageModel,stage.thinking??(['summary','vision','search'].includes(stage.role)?0:stage.role==='professional'?4096:stage.role==='auditor'?snap.notesPlan.auditThinkingBudget:thinking)),calls=Number.isInteger(stage.calls)&&stage.calls>0?stage.calls:1;return sum+calls*((stage.input||inputTokens)*price.input+(stage.output+budget)*price.output)/1e6+(stage.role==='search'?.003:0);},0);
    const mapReserve=snap.focusPlan?.mapEnabled?(snap.focusPlan.mapInputBound*rate.input+snap.focusPlan.mapOutputTokens*rate.output)/1e6:0;
    const reserved=snap.focusPlan?snap.focusPlan.batches.reduce((sum,b)=>{const n=Buffer.byteLength(JSON.stringify(b.messages),'utf8')+512,r=rates(model,n);return sum+(n*r.input+maxTokens*r.output)/1e6;},0)+mapReserve:snap.notesPlan?.workflow?.startsWith('refine')?auditReserve+sourceReserve:snap.notesPlan?snap.notesPlan.batches.reduce((sum,b)=>{const n=Buffer.byteLength(JSON.stringify(b.messages),'utf8')+512,r=rates(model,n);return sum+(n*r.input+((snap.notesPlan.draftMaxTokens||8192)+thinking)*r.output)/1e6;},(inputTokens*rate.input+(maxTokens+thinking)*rate.output)/1e6+auditReserve+sourceReserve):snap.slidePages?slideReserve:snap.pdfPages?pdfRemaining*(inputTokens*rate.input+maxTokens*rate.output)/1e6:batches?batches.slice(prefix?.count||0).reduce((sum,batch)=>{
      const input=Buffer.byteLength(JSON.stringify(batch.messages),'utf8')+512+(snap.onlineVerification?131072:0),price=rates(model,input);
      return sum+(input*price.input+maxTokens*price.output)/1e6+(snap.onlineVerification ? .003 : 0);
    },0):action==='audio'?speechReserve(model,seconds):(inputTokens*rate.input+maxTokens*rate.output)/1e6;
    snap.requestBatches=snap.focusPlan?snap.focusPlan.batches.length+(snap.focusPlan.mapEnabled?1:0):snap.notesPlan?.workflow?.startsWith('refine')?1:snap.notesPlan?snap.notesPlan.batches.length+1+(snap.notesPlan.auditEnabled?1:0)+(snap.notesPlan.sourceAuditEnabled?1:0):snap.slidePages?newSlides.reduce((n,page)=>n+Math.ceil(page.images.length/4),0):snap.pdfPages?pdfRemaining:batches?.length||1;
    if(snap.notesPlan?.maxStages)snap.requestBatches=snap.notesPlan.maxStages;
    const actualReserve=groundedReserve??(snap.pdfPages?pdfUpper*(inputTokens*rate.input+maxTokens*rate.output)/1e6:reserved);
    const created=await request('cloud.quote',{snapshot:snap,reserved:actualReserve,model});
    const quote={id:created.id,snap,config,model,maxTokens,messages,batches,prefix,seconds,reserved:actualReserve,expires:Date.now()+300000,...(speechVocabulary?{vocabulary:speechVocabulary}:{})};
    quotes.set(created.id,quote);
    const current=await request('cloud.budget');
    return {id:created.id,reusedBatches:prefix?.count||0,action,model,maxTokens,reserved:quote.reserved,seconds,batchCount:action==='review_pack'?1:snap.notesPlan?.maxStages||(snap.focusPlan?snap.focusPlan.batches.length+(snap.focusPlan.mapEnabled?1:0):undefined)||(snap.slidePages?snap.requestBatches:snap.pdfPages?pdfRemaining:batches?.slice(prefix?.count||0).length),cardCount:snap.focusPlan?.cards?.length||0,referenceCount:snap.referenceEvidence?.length||0,referenceUnavailable:snap.referenceUnavailable||[],sourceCount:snap.assistTargets?.length||(snap.slidePages||snap.pdfPages)?.length|| (batches?snap.materialSegments.filter(span=>span.text.replace(/^备注[：:]\s*$/gm,'').trim()).length:snap.evidence.length),name:snap.assistVersion?((snap.independentReview?'单疑点独立复核 · ':'二次复核 · ')+snap.name):snap.reviewClip?("局部重听 · "+snap.reviewClip.page+"（含前后各约 2 秒）"):(snap.slidePages||snap.pdfPages)?snap.name+'（识别 '+(snap.slidePages||snap.pdfPages).length+' 页图片与图表）':snap.name,
      budget:current,canStart:true,
      warning:(action==='notes'&&snap.referenceEvidence?.length?'将在本课 '+snap.referenceEvidence.length+' 页已识别、未人工确认的课件或教材中检索相关摘录，发送到百炼辅助核对，不作为课堂原话。':'')+
        (snap.reviewClip?'仅上传本段及相邻约 2 秒，不替换整课转写。':'')+(snap.independentReview?'只发单疑点原句、上下文、已有局部重听文字和检索到的本课资料摘录。初校答案和个人记忆不发送；两轮不一致时保留人工核对。':snap.assistVersion?'将发送待处理建议、上下文、本课参考摘录及匹配的个人术语示例。先预览，再采用；只确认通过本地核验的段落。':'')+(action==='audio'?'录音将上传至百炼临时空间，官方有效期为48小时，到期自动清理；软件不能提前删除这份云端临时文件。':'本次选中的资料将发送到北京地域的百炼模型处理。')+(snap.pdfPages?'本次逐页识别PDF文字和图表，采用后替换这些页的可编辑文字；原PDF、页码和旧任务记录保留。':'')+(action==='organize'?'整理以当前已保存文字为依据，保留页码与时间片段。采用后将替换右侧可编辑文字，并重新等待校对；左侧原文保留。空白页仍需补充，不会自动确认。':'')+(action==='proofread'&&!snap.assistVersion?'结合本课其他资料提出修改建议；自动流程会应用常规修改，专业疑点由你确认。':'')+(action==='focus'?'为把重点对应到现有笔记，本次会把卡片文字发送到模型；采用后只添加蓝色高亮，不新建卡片。':'')+(action==='review_pack'?'复习包只使用已采用笔记中的课堂证据；课程级只汇总已生成的课次包。':'')+(snap.pendingCount?`另有 ${snap.pendingCount} 段或份资料尚未确认，本次不会参与生成。`:'')};
  }
  async function finish(id,result,usage,model,error,status='completed') {
    return request('cloud.finish',{id,result,usage,cost:usageCost(model,usage),error,status});
  }
  // P5.1 shadow run: reads the same snapshot and calls the same provider, but
  // creates no job, adopts nothing and never touches saved cards. It exists so
  // the four-stage route can be compared against the production route first.
  // Transcript cleanup: a conservative proofread of ASR output. It may fix
  // homophones and punctuation but must not add, drop or rewrite content, and
  // a chunk whose length changes too much is kept as-is.
  async function shadowCleanup({text,model,glossary=[],style='proofread'}={}) {
    const config=await readConfig(),key=await readKey();
    if(!key)throw new Error('请先在设置中保存百炼 API 密钥');
    const actualModel=model||config.textModel,source=String(text||'');
    if(!source.trim())throw new Error('没有可校对的转写');
    const {jsonResponseOptions,parseReply}=require('./note-json.cjs');
    const terms=(Array.isArray(glossary)?glossary:[]).map(value=>String(value||'').trim()).filter(value=>value.length>=2).slice(0,200);
    const chunks=[];let rest=source;
    while(rest.length){
      let end=Math.min(1200,rest.length);
      if(end<rest.length){const boundary=Math.max(rest.lastIndexOf('。',end),rest.lastIndexOf('？',end),rest.lastIndexOf('！',end));if(boundary>600)end=boundary+1;}
      chunks.push(rest.slice(0,end));rest=rest.slice(end);
    }
    const usage={prompt_tokens:0,completion_tokens:0,chunks:0,kept:0},parts=[];
    const proofread='你只做课堂录音转写的校对。规则：1) 只修正同音字、错别字、明显口误重复和标点；2) 不增加、不删除、不改写句子结构，不补课堂没讲的内容；3) 专业术语按给定术语表校正；4) 无法确定的词保留原样并在其后加〔?〕；5) 只返回 JSON {"text":"校对后的本段"}，不要解释。';
    const normalize='把课堂录音转写整理成可读的书面中文。规则：1) 删除语气词、口头重复、无意义停顿和与知识无关的插话；2) 按语义重新断句，补全被省略的主语，使句子通顺；3) 不得改变事实、数值、方向、顺序和限定条件，不得添加课堂没说的内容，不得把不确定的说法改成确定结论；4) 专业术语按术语表校正，同音字和识别错误按上下文改正；5) 无法确定的词保留原样并在其后加〔?〕；6) 只返回 JSON {"text":"整理后的本段"}，不要解释。';
    for(const [index,chunk] of chunks.entries()){
      const messages=[
        {role:'system',content:(style==='normalize'?normalize:proofread)+(terms.length?'\n术语表：'+terms.join('、'):'')},
        {role:'user',content:chunk}];
      let cleaned=null;
      try{
        const response=await json(config.endpoint+'/chat/completions',{method:'POST',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify({model:actualModel,messages,...jsonResponseOptions(),enable_thinking:false,temperature:0,max_tokens:2048})});
        const answer=response.usage||{};
        for(const field of ['prompt_tokens','completion_tokens'])if(typeof answer[field]==='number'&&Number.isFinite(answer[field]))usage[field]+=answer[field];
        usage.chunks++;
        const parsed=parseReply(response.choices?.[0]?.message?.content||'',response.choices?.[0]?.finish_reason||'invalid_json');
        if(parsed&&typeof parsed.text==='string')cleaned=parsed.text;
      }catch{cleaned=null;}
      // Reject runaway rewrites: a proofread should not shrink or grow a chunk
      // by more than a fifth; normalization may drop fillers, so it is looser.
      const low=style==='normalize'?.5:.8,high=style==='normalize'?1.3:1.2;
      if(typeof cleaned!=='string'||!cleaned.trim()||cleaned.length<chunk.length*low||cleaned.length>chunk.length*high){parts.push(chunk);usage.kept++;continue;}
      parts.push(cleaned);
      await request('cloud.progress',{id:'cleanup',stage:'cleanup',message:`已校对 ${index+1} / ${chunks.length} 段`}).catch(()=>{});
    }
    return {model:actualModel,chunks:chunks.length,text:parts.join(''),usage,cost:usageCost(actualModel,usage),glossaryUsed:terms.length};
  }
  // Per-segment cleanup of a classroom transcript. Each answer keeps the
  // segment's own ID, so rewritten text still maps to its recording interval.
  async function normalizeTranscript({items,glossary=[],style='normalize',model=null,preview=false,onBatch=null}={}) {
    const config=await readConfig(),key=await readKey();
    if(!key)throw new Error('请先在设置中保存百炼 API 密钥');
    const cleanup=require('./transcript-normalize.cjs');
    const actualModel=model||config.textModel;
    const plan=cleanup.batches((Array.isArray(items)?items:[]).filter(item=>item&&typeof item.id==='string'&&typeof item.text==='string'));
    if(!plan.length)throw new Error('没有可整理的转写段落');
    const {parseReply,jsonResponseOptions}=require('./note-json.cjs');
    // Cleanup is the largest repeated paid step on a regeneration. The answer
    // depends only on model, options and transcript batch, so reuse it exactly
    // like the four-stage calls. Preview measurements must never borrow it.
    const cache=!preview&&cacheDirectory?require('./note-cache.cjs').createNoteCache(cacheDirectory):null;
    const usage={prompt_tokens:0,completion_tokens:0,batchesCompleted:0,calls:0,reusedCalls:0};
    const out=[],report={changed:0,kept:0,rejected:0,failed:0};
    for(const [index,batch] of plan.entries()){
      let parsed=null;
      const maxTokens=Math.min(4096,256+batch.items.reduce((n,item)=>n+Array.from(item.text).length*2,0));
      const messages=cleanup.messages(batch,{style,glossary});
      const cacheKey=cache?cache.key(actualModel,maxTokens,messages):null;
      if(cacheKey){
        parsed=cache.get(cacheKey);
        if(parsed)usage.reusedCalls++;
      }
      if(!parsed)try{
        const response=await json(config.endpoint+'/chat/completions',{method:'POST',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify({model:actualModel,messages,...jsonResponseOptions(),enable_thinking:false,temperature:0,max_tokens:maxTokens})});
        const answer=response.usage||{};
        for(const field of ['prompt_tokens','completion_tokens'])if(typeof answer[field]==='number'&&Number.isFinite(answer[field]))usage[field]+=answer[field];
        usage.calls++;usage.batchesCompleted++;
        parsed=parseReply(response.choices?.[0]?.message?.content||'',response.choices?.[0]?.finish_reason||'invalid_json');
        if(cacheKey&&parsed&&!parsed.outputIncomplete)cache.put(cacheKey,parsed);
      }catch{parsed=null;}
      // A failed call keeps every line as written; nothing is ever dropped.
      const applied=parsed?cleanup.apply(parsed,batch,{style})
        :{items:batch.items.map(item=>({id:item.id,text:item.text,kept:true})),changed:0,kept:batch.items.length,rejected:0,failed:1};
      for(const key of ['changed','kept','rejected','failed'])report[key]+=applied[key]||0;
      out.push(...applied.items);
      if(!preview&&typeof onBatch==='function')await onBatch(index+1,plan.length);
    }
    return {model:actualModel,style:cleanup.styleOf(style),batches:plan.length,items:out,report,usage,cost:usageCost(actualModel,usage),glossaryUsed:(Array.isArray(glossary)?glossary:[]).length};
  }
  async function shadowNotes({lessonId,model}={}) {
    if(!lessonId)throw new Error('影子运行需要课次');
    const config=await readConfig(),key=await readKey();
    if(!key)throw new Error('请先在设置中保存百炼 API 密钥');
    const snap=await request('cloud.snapshot',{lessonId,action:'notes',automaticNotes:true,handsFree:true});
    snap.providerHost=new URL(config.endpoint).origin;
    const actualModel=model||config.notesModel;
    // Measure the same path the app will run (cleanup, glossary, outline,
    // atomic notes, coverage audit, review pack), but do not create or adopt
    // a cloud job.
    snap.notesPlan=studyNotesPlan(snap);
    const quote={id:'shadow-'+lessonId,snap,config,model:actualModel};
    const result=await runStudyNotes({quote,json,key,usageCost,common,preview:true});
    const lectureIds=(snap.evidence||[]).filter(e=>e&&e.role==='lecture'&&typeof e.text==='string'&&e.text.trim()).map(e=>e.id);
    return {...result,lectureIds,model:actualModel};
  }
  // Shadow transcription: same upload/submit/poll path as production, but it
  // never creates a cloud job, never writes segments and never adopts text.
  async function shadowTranscript({materialId,model=SPEECH_ASR,vocabulary=null}={}) {
    if(!materialId)throw new Error('影子转写需要录音资料');
    if(model===SPEECH_LEGACY)throw new ServiceError('旧语音模型已停用，请使用 Qwen-Audio-3.1 重新转写',true);
    const config=await readConfig();
    const key=await readKey();
    if(!key)throw new Error('请先在设置中保存百炼 API 密钥');
    const snap=await request('cloud.snapshot',{action:'audio',materialId});
    const host=new URL(config.endpoint).origin,headers={Authorization:'Bearer '+key,'Content-Type':'application/json'};
    const started=Date.now(),seconds=Math.ceil(await audioDuration(snap.path));
    const policy=(await json(host+'/api/v1/uploads?action=getPolicy&model='+encodeURIComponent(model),{headers})).data;
    if(!policy?.upload_dir)throw new ServiceError('没有获得录音上传凭证，请检查模型权限',true);
    const extension=path.extname(snap.path).toLowerCase();
    if(!['.m4a','.mp3'].includes(extension))throw new ServiceError('目前支持 M4A 或 MP3 录音',true);
    const name=randomUUID()+extension,objectKey=policy.upload_dir+'/'+name;
    const form=new FormData();
    for(const [field,value] of Object.entries({OSSAccessKeyId:policy.oss_access_key_id,Signature:policy.signature,policy:policy.policy,'x-oss-object-acl':policy.x_oss_object_acl,'x-oss-forbid-overwrite':policy.x_oss_forbid_overwrite,key:objectKey,success_action_status:'200'})){
      if(value===undefined)throw new ServiceError('录音上传凭证不完整',true);form.append(field,String(value));
    }
    form.append('file',await fs.openAsBlob(snap.path,{type:extension==='.mp3'?'audio/mpeg':'audio/mp4'}),name);
    await call(policy.upload_host,{method:'POST',body:form},'upload');
    const used=vocabulary??(model===SPEECH_ASR?await speechHotwords(snap):null);
    const submitted=await json(host+'/api/v1/services/audio/asr/transcription',{method:'POST',headers:{...headers,'X-DashScope-Async':'enable','X-DashScope-OssResourceResolve':'enable'},body:JSON.stringify(speechBody(model,objectKey,used))});
    const taskId=submitted.output?.task_id;
    if(!taskId||!/^[a-zA-Z0-9-]+$/.test(taskId))throw new ServiceError('转写已提交但没有返回有效任务编号，请核对百炼用量');
    for(let iteration=0;iteration<720;iteration++){
      const queried=await json(host+'/api/v1/tasks/'+encodeURIComponent(taskId),{headers});
      const status=queried.output?.task_status;
      if(status==='SUCCEEDED'){
        if(speechTaskFailed(queried.output))throw new ServiceError('影子转写失败：'+String(queried.output?.results?.[0]?.code||'FAILED'));
        const usage={...(queried.usage||{}),seconds};
        const url=transcriptionUrl(queried.output);
        if(!url)throw new ServiceError('转写完成但没有返回下载地址');
        const result=await json(url,{},'result');
        const transcript=result.transcripts?.find(x=>x.channel_id===0)||result.transcripts?.[0];
        const sentences=(transcript?.sentences||[]).filter(sentence=>sentence?.text?.trim()).map(sentence=>({start:sentence.begin_time,end:sentence.end_time,text:sentence.text}));
        const text=sentences.length?sentences.map(sentence=>sentence.text).join(' '):String(transcript?.text||'');
        return {model,taskId,seconds,usage,cost:usageCost(model,usage),estimatedCost:seconds*(SPEECH_TOKENS_PER_SECOND.input*SPEECH_TOKEN_PRICE.input+SPEECH_TOKENS_PER_SECOND.output*SPEECH_TOKEN_PRICE.output)/1e6,vocabularyCount:used?Object.keys(used).length:0,sentences,text,elapsedMs:Date.now()-started,estimateOnly:usageCost(model,usage)===null};
      }
      if(status==='FAILED')throw new ServiceError('影子转写失败，请检查录音格式和模型权限');
      if(!['PENDING','RUNNING'].includes(status))throw new ServiceError('百炼没有返回有效转写状态：'+String(status||''));
      await sleep(5000);
    }
    throw new ServiceError('影子转写超时，任务编号 '+taskId+' 可稍后查询');
  }
  async function transcribe(quote,taskId,key) {
    if(quote.cancelled?.())throw new Error('预校对已取消');
    const host=new URL(quote.config.endpoint).origin;
    const headers={Authorization:'Bearer '+key,'Content-Type':'application/json'};
    if(!taskId){
      await request('cloud.progress',{id:quote.id,stage:'upload',message:'正在临时上传录音'});
      const policy=(await json(host+'/api/v1/uploads?action=getPolicy&model='+encodeURIComponent(quote.model),{headers})).data;
      if(!policy?.upload_dir)throw new ServiceError('没有获得录音上传凭证，请检查模型权限',true);
      const extension=quote.snap.reviewClip?'.mp3':path.extname(quote.snap.path).toLowerCase();
      if(!['.m4a','.mp3'].includes(extension))throw new ServiceError('目前支持 M4A 或 MP3 录音',true);
      const name=randomUUID()+extension,objectKey=policy.upload_dir+'/'+name;
      const form=new FormData();
      for(const [field,value] of Object.entries({OSSAccessKeyId:policy.oss_access_key_id,Signature:policy.signature,policy:policy.policy,'x-oss-object-acl':policy.x_oss_object_acl,'x-oss-forbid-overwrite':policy.x_oss_forbid_overwrite,key:objectKey,success_action_status:'200'})){
        if(value===undefined)throw new ServiceError('录音上传凭证不完整',true);form.append(field,String(value));
      }
      form.append('file',quote.snap.reviewClip?await require('./review-assist.cjs').clip(quote.snap.path,quote.snap.reviewClip):await fs.openAsBlob(quote.snap.path,{type:extension==='.mp3'?'audio/mpeg':'audio/mp4'}),name);
      await call(policy.upload_host,{method:'POST',body:form},'upload');
      await request('cloud.progress',{id:quote.id,stage:'submit',message:'正在提交转写任务'});
      quote.submitted=true;
      const submitted=await json(host+'/api/v1/services/audio/asr/transcription',{method:'POST',headers:{...headers,'X-DashScope-Async':'enable','X-DashScope-OssResourceResolve':'enable'},body:JSON.stringify(speechBody(quote.model,objectKey,quote.vocabulary))});
      taskId=submitted.output?.task_id;
      if(!taskId||!/^[a-zA-Z0-9-]+$/.test(taskId))throw new ServiceError('转写已提交但没有返回有效任务编号，请核对百炼用量');
      await request('cloud.progress',{id:quote.id,taskId,stage:'transcribe',message:'任务已提交，正在查询转写状态'});
    }
    else await request('cloud.progress',{id:quote.id,stage:'transcribe',message:'继续查询已有转写任务'});
    for(let iteration=0;iteration<180;iteration++){
      if(quote.cancelled?.())throw new Error('预校对已取消');
      const queried=await json(host+'/api/v1/tasks/'+encodeURIComponent(taskId),{headers});
      const status=queried.output?.task_status;
      if(status==='SUCCEEDED'){
        await request('cloud.progress',{id:quote.id,stage:'save',remoteStatus:status,message:'转写已完成，正在下载并整理结果'});
        const usage=queried.usage||{};
        quote.usage=usage;
        if(speechTaskFailed(queried.output))return request('cloud.finish',{id:quote.id,status:'failed',cost:0,error:'百炼转写失败，请检查录音格式和模型权限；原资料保留'});
        const url=transcriptionUrl(queried.output);
        if(!url)throw new ServiceError('转写完成但没有返回下载地址');
        const result=await json(url,{},'result');
        const transcript=result.transcripts?.find(x=>x.channel_id===0)||result.transcripts?.[0];
        const segments=[];let group=null;
        for(const sentence of transcript?.sentences||[]){
          if(!sentence.text?.trim())continue;
          if(!Number.isFinite(sentence.begin_time)||!Number.isFinite(sentence.end_time)||sentence.begin_time<0||sentence.end_time<=sentence.begin_time)throw new ServiceError('转写时间标记无效');
          if(!group||sentence.begin_time-group.start>=60000||sentence.begin_time-group.end>=300||group.text.length>=350){group={start:sentence.begin_time,end:sentence.end_time,text:sentence.text};segments.push(group);}else{group.text+=' '+sentence.text;group.end=sentence.end_time;}
        }
        if(!segments.length&&transcript?.text?.trim())segments.push({start:0,end:0,text:transcript.text});
        const time=ms=>{const second=Math.floor(ms/1000);return String(Math.floor(second/60)).padStart(2,'0')+':'+String(second%60).padStart(2,'0');};
        return finish(quote.id,{segments:segments.map(s=>({page:s.end>s.start?time(s.start)+'–'+time(s.end):'时间戳缺失 · 待对齐',text:s.text,...(s.end>s.start?{start:s.start/1000,end:s.end/1000}:{})}))},usage,quote.model);
      }
      if(status==='FAILED')return request('cloud.finish',{id:quote.id,status:'failed',cost:0,error:'百炼转写失败，请检查录音格式和模型权限；原资料保留'});
      if(status==='UNKNOWN')throw new ServiceError('转写任务状态未知，请按任务记录核对用量');
      if(!['PENDING','RUNNING'].includes(status))throw new ServiceError('百炼没有返回有效转写状态，请稍后继续查询');
      await request('cloud.progress',{id:quote.id,stage:'transcribe',remoteStatus:status,message:status==='PENDING'?'任务正在云端排队':'百炼正在转写录音'});
      await sleep(5000);
    }
    return finish(quote.id,null,{},quote.model,'转写仍在处理，稍后点击“继续查询”；不会重新提交录音','paused');
  }
  // Hotwords are free and only bias recognition; the courseware decides which
  // glossary terms are worth sending for this lesson.
  async function lessonTerms(refs=[],courseName) {
    const pages=refs.filter(r=>r.useTerms!==false&&r.role!=='lecture'&&r.role!=='ignore');
    if(!pages.length)return [];
    let tables=[];
    try{tables=await glossaryTerms(courseName);}catch{/* Local tables are optional. */}
    return buildLessonTerms(pages,tables);
  }
  async function speechHotwords(snap) {
    const refs=snap.termReferences||[];
    snap.lessonTerms=await lessonTerms(refs,snap.termCourse);
    const used=new Set(snap.lessonTerms.flatMap(t=>t.sourceIds));
    snap.termSources=refs.filter(r=>used.has(r.id)).map(({id,materialId,location,version})=>({id,materialId,location,version}));
    delete snap.termReferences;
    return Object.fromEntries(snap.lessonTerms.map(t=>[t.text,t.weight]));
  }
  // study_notes_v1: atomic notes, coverage audit, recall cues and a review
  // pack. It reuses the same booking, receipts, cache and adoption path as the
  // old route; only the stage orchestrator differs.
  async function runStudyNotes({quote,json,key,usageCost,common,preview=false}) {
    const study=require('./study-notes.cjs'),{parseReply,jsonResponseOptions}=require('./note-json.cjs');
    const usage={prompt_tokens:0,completion_tokens:0,batchesCompleted:0,calls:0,reusedCalls:0};
    const cache=!preview&&cacheDirectory?require('./note-cache.cjs').createNoteCache(cacheDirectory):null;
    const started=Date.now();
    const call=async(messages,maxTokens,label,_budget,model=quote.model,options={})=>{
      const cacheKey=cache?cache.key(model,Math.min(maxTokens,16384),messages):null;
      if(cache&&cacheKey){const cached=cache.get(cacheKey);if(cached){usage.reusedCalls++;return cached;}}
      let response;
      try{
        response=await json(quote.config.endpoint+'/chat/completions',{method:'POST',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify({model,messages,...jsonResponseOptions(),enable_thinking:false,temperature:.15,max_tokens:Math.min(maxTokens,16384)})});
      }catch(error){if(options.optional)return null;throw error;}
      const answer=response.usage||{};
      for(const field of ['prompt_tokens','completion_tokens'])if(typeof answer[field]==='number'&&Number.isFinite(answer[field]))usage[field]+=answer[field];
      usage.calls++;usage.batchesCompleted++;
      if(!preview)await request('cloud.progress',{id:quote.id,stage:'generate',message:String(label||'正在生成笔记').slice(0,80),completedBatches:usage.batchesCompleted}).catch(()=>{});
      const parsed=parseReply(response.choices?.[0]?.message?.content||'',response.choices?.[0]?.finish_reason||'invalid_json');
      if(!parsed||typeof parsed!=='object'||parsed.outputIncomplete||response.choices?.[0]?.finish_reason==='length'){if(options.optional)return null;throw new ServiceError('模型第 '+usage.calls+' 次响应未完整返回');}
      if(cache&&cacheKey)cache.put(cacheKey,parsed);
      return parsed;
    };
    let glossary=[],glossaryText='',termTables=[];
    try{
      const lecture=(quote.snap.evidence||[]).filter(source=>source&&source.role==='lecture'&&typeof source.text==='string').map(source=>source.text).join('\n');
      termTables=quote.snap.course ? await glossaryTerms(quote.snap.course) : [];
      if(quote.snap.courseTermPairs?.length)termTables=[...termTables,{terms:quote.snap.courseTermPairs}];
      glossary=require('./transcript-normalize.cjs').pickGlossary(termTables,lecture,{limit:60});
      if(glossary.length)glossaryText='本课已有的专业术语（只用来统一写法，不要据此补写课堂没讲到的内容）：'+glossary.join('、');
    }catch{}
    if(quote.snap.notesPlan?.transcriptClean!==false&&!(quote.snap.evidence||[]).some(source=>source&&source.role==='lecture'&&source.cleanText)){
      try{
        const lecture=(quote.snap.evidence||[]).filter(source=>source&&source.role==='lecture'&&typeof source.text==='string'&&source.text.trim());
        if(lecture.length){
          if(!preview)await request('cloud.progress',{id:quote.id,stage:'generate',message:'正在整理讲稿：去除语气词、结巴和重复',completedBatches:0}).catch(()=>{});
          const normalized=await normalizeTranscript({
            items:lecture.map(source=>({id:source.id,text:source.text})),glossary,style:'normalize',model:quote.model,preview,
            onBatch:(completed,total)=>request('cloud.progress',{
              id:quote.id,stage:'generate',message:`正在整理讲稿 ${completed} / ${total}`,completedBatches:0,
            }).catch(()=>{}),
          });
          const byId=new Map((normalized.items||[]).map(item=>[item.id,item.text]));
          for(const source of lecture){
            const text=byId.get(source.id);
            if(typeof text==='string'&&text.trim()&&text!==source.text)source.cleanText=text;
          }
          for(const field of ['prompt_tokens','completion_tokens'])usage[field]+=normalized.usage?.[field]||0;
          usage.calls+=normalized.usage?.calls||0;
          usage.cleanupCalls=normalized.usage?.calls||0;usage.cleanupChanged=normalized.report?.changed||0;
        }
      }catch{/* cleanup is best-effort; the confirmed text is still complete */}
    }
    let outlineText='';
    try{
      const outline=await lessonOutline(quote.snap.target);
      if(outline&&outline.chapter){
        const lines=['教材《'+outline.book+'》'+outline.chapter.title+' 的目录结构（只用于组织顺序与层级，不得据此添加课堂没讲的内容）：'];
        for(const section of outline.chapter.sections||[]){
          lines.push('· '+section.title);
          for(const item of (section.items||[]).slice(0,12))lines.push('  - '+item.title);
        }
        outlineText=lines.join('\n');
      }
    }catch{}
    let result;
    const search=quote.config.onlineVerification===true && quote.snap.professionalVerificationEnabled===true
      ? (query,descriptor)=>require('./note-search.cjs').search(query,fetchImpl,descriptor) : null;
    try{result=await study.run({quote:{snap:quote.snap,model:quote.model,glossaryText,glossary:new Set(glossary),termTables,search,outlineText},call,common});}
    catch(error){throw new ServiceError('笔记写作未完成：'+(error?.message||String(error)));}
    const keys=new Set();
    result.blocks.forEach((block,index)=>{
      let key=typeof block.key==='string'&&block.key?block.key.slice(0,80):'card-'+(index+1);
      while(keys.has(key))key=key+'-'+index;
      keys.add(key);block.key=key;block.section='课堂知识';
      block.relatedKeys=Array.isArray(block.relatedKeys)?block.relatedKeys:[];
    });
    result.blocks.forEach(block=>{block.relatedKeys=block.relatedKeys.filter(value=>value!==block.key&&keys.has(value));});
    result.quality={...(result.quality||{}),promptContractVersion:require('./prompt-contract.cjs').VERSION};
    const cost=usageCost(quote.model,usage);
    if(preview)return {blocks:result.blocks,summary:result.summary||[],quality:result.quality,warnings:result.warnings,usage,cost,elapsedMs:Date.now()-started};
    await request('cloud.progress',{id:quote.id,stage:'save',message:'正在保存原子笔记与复习包',completedBatches:Math.min(usage.batchesCompleted,(quote.snap.notesPlan?.maxStages||10000))}).catch(()=>{});
    await request('cloud.finish',{id:quote.id,result:{blocks:result.blocks,summary:result.summary||[],quality:result.quality,warnings:result.warnings,outputIncomplete:!!result.quality?.outputIncomplete},usage,cost});
  }
  async function execute(quote,taskId=null){
    active.add(quote.id);quote.cancelled=()=>cancelled.has(quote.id);
    try{
      const key=quote.snap.notesTaskId?await readKey().catch(()=>null):await readKey();if(!key&&!quote.snap.notesTaskId)throw new ServiceError('请重新填写百炼 API 密钥',true);
      if(!taskId&&!quote.snap.notesTaskId)await request('cloud.check',{id:quote.id}).catch(error=>{throw new ServiceError(error.message,true);});
      if(quote.cancelled())throw new ServiceError('预校对已取消',false);
      if(quote.snap.action==='audio'){
        if(quote.model===SPEECH_LEGACY&&!taskId)throw new ServiceError('旧语音模型已停用，请改用 Qwen-Audio-3.1 重新转写；原资料保留',true);
        await transcribe(quote,taskId,key);return;
      }
      if(quote.snap.assistVersion){await require('./review-assist.cjs').run({quote,request,json,key,usageCost});return;}
      if(quote.snap.focusPlan){quote.batched=true;try{await runFocus({quote,request,json,key,usageCost});}catch(e){if(e instanceof ServiceError)throw e;throw new ServiceError('课堂重点分析未完成：'+e.message);}return;}
      if(quote.snap.notesPlan?.workflow==='study_notes_v1'){quote.batched=true;await runStudyNotes({quote,json,key,usageCost,common});if(quote.snap.directNotes){try{await request('pipeline.finish_notes',{lessonId:quote.snap.target});}catch(error){await request('pipeline.notes_step',{lessonId:quote.snap.target,state:'failed',jobId:quote.id,fingerprint:quote.snap.notesFingerprint,error:error.message}).catch(()=>{});}}return;}
      if(quote.snap.pdfPages){try{await runPdfVision({quote,request,json,key,usageCost,common});}catch(e){if(e instanceof ServiceError)throw e;throw new ServiceError('PDF识别未完成：'+e.message);}return;}
      if(quote.snap.slidePages){try{await runSlideVision({quote,request,json,key,usageCost,common});}catch(e){if(e instanceof ServiceError)throw e;throw new ServiceError('课件图片识别未完成：'+e.message);}return;}
      if(quote.batches){
        quote.batched=true;quote.recordedCost=0;quote.usage={prompt_tokens:0,completion_tokens:0,batchesCompleted:0,unreportedBatches:0};
        const {prefix}=quote,proofread=quote.snap.action==='proofread';
        const organized=new Map(prefix?.edits),webSources=new Map(prefix?.sources),proofWarnings=new Set(prefix?.warnings);
        let completed=prefix?.count||0;
        if(prefix)Object.assign(quote.usage,{reusedBatches:completed,batchesCompleted:completed});
        for(const batch of quote.batches.slice(completed)){
          if(quote.cancelled())throw new ServiceError('预校对已取消',false);
          await request('cloud.check',{id:quote.id}).catch(error=>{throw new ServiceError(error.message,true);});
          await request('cloud.progress',{id:quote.id,stage:'generate',message:`正在处理第 ${completed+1} / ${quote.batches.length} 批`,batchNumber:completed+1,totalBatches:quote.batches.length,completedBatches:completed});
          quote.submitted=true;quote.batchPending=true;
          let response,denied=false;
          try{if(quote.snap.onlineVerification){await request('cloud.progress',{id:quote.id,stage:'generate',message:`正在校对并按需联网核验（${completed+1}/${quote.batches.length} 批）`});const messages=batch.messages.map(message=>({...message,content:String(message.content)}));messages[0].content+='\n'+verification.policy;response=await verification.verifiedChat({quote,messages,json,key});}else response=await json(quote.config.endpoint+'/chat/completions',{progress:{id:quote.id,label:`校对文字 ${completed+1} / ${quote.batches.length}`},method:'POST',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify({model:quote.model,messages:batch.messages,response_format:{type:'json_object'},enable_thinking:false,temperature:.2,max_tokens:quote.maxTokens})});}
          catch(error){
            if(proofread&&error.providerCode==='data_inspection_failed'&&quote.batches.length>1){
              denied=true;
              quote.usage.inspectionBatches=(quote.usage.inspectionBatches||0)+1;
              response={choices:[]};
            }else if(proofread){
              const http=error.httpStatus;
              Object.assign(quote.usage,{failedBatch:completed+1,totalBatches:quote.batches.length,httpStatus:http});
              const cause=error instanceof ServiceError?error.message:'校对请求失败';
              const detail=(completed?'部分完成，已保留 '+completed+' / '+quote.batches.length+' 批；':'')+
                '第 '+(completed+1)+' 批'+(http?' HTTP '+http:'')+'：'+cause;
              const failure=new ServiceError(detail,error.rejected,error.transient);
              failure.providerCode=error.providerCode;
              throw failure;
            }
            else throw error;
          }
          quote.batchPending=false;
          const tokensCost=denied?null:usageCost(quote.model,response.usage),cost=tokensCost===null?null:tokensCost+(response.searchFee||0);
          for(const source of response.verificationSources||[])webSources.set(source.url,source);
          quote.recordedCost=cost===null||quote.recordedCost===null?null:quote.recordedCost+cost;
          quote.knownCost=(quote.knownCost||0)+(cost||0);
          if(!denied)quote.usage.batchesCompleted++;
          if(cost===null)quote.usage.unreportedBatches++;
          else{quote.usage.prompt_tokens+=response.usage.prompt_tokens;quote.usage.completion_tokens+=response.usage.completion_tokens;}
          await request('cloud.progress',{id:quote.id,stage:'validate',message:`第 ${completed+1} 批已返回，正在核验结果`,completedBatches:completed});
          const choice=response.choices?.[0];
          if(choice?.finish_reason==='length'&&!proofread)throw new ServiceError('本批分点稿超过输出长度，原资料保留；已返回的用量已记录');
          if(proofread&&choice?.finish_reason==='length')proofWarnings.add('部分校对结果被截断；仅保留能对应原文的建议，其余原文保留。');
          let result;
          try{result=denied?null:JSON.parse(choice?.message?.content);}catch{if(!proofread)throw new ServiceError('模型未返回有效分点稿，原资料保留；本次用量已记录');result={parts:[]};}
          if(proofread&&!denied)verification.bindSources(result?.parts,response.verificationSources||[]);
          const expected=new Set(batch.parts.map(part=>part.partId)),seen=new Set();
          if(proofread){
            const supplied=Array.isArray(result?.parts)?result.parts:[];
            result={parts:batch.parts.map(input=>{
              const found=supplied.filter(item=>item?.partId===input.partId);
              if(found.length===1&&Array.isArray(found[0].edits))return found[0];
              const edit=manualEdit(input,denied);
              return {partId:input.partId,edits:[{...edit,occurrence:1}]};
            })};
          }
          if(!Array.isArray(result?.parts)||result.parts.length!==expected.size)throw new ServiceError('分点稿遗漏了资料片段，原资料保留；本次用量已记录');
          for(const part of result.parts){
            if(!part||!expected.has(part.partId)||seen.has(part.partId)||(!proofread&&(typeof part.text!=='string'||!part.text.trim()||part.text.length>30000)))throw new ServiceError('分点稿片段出处或文字无效，原资料保留；本次用量已记录');
            seen.add(part.partId);
            let value=part.text;
            if(proofread){try{value=resolveEditsSafely(batch.parts.find(p=>p.partId===part.partId),part.edits);}catch(error){throw new ServiceError(error.message+'；本次用量已记录，无需重新导入资料');}}
            organized.set(part.partId,value);
          }
          completed++;
          const partial=new Map();for(const group of prefix?.order||quote.batches)for(const input of group.parts){if(!partial.has(input.segmentId))partial.set(input.segmentId,{segmentId:input.segmentId,page:input.page,edits:[]});if(organized.has(input.partId))partial.get(input.segmentId).edits.push(...organized.get(input.partId));}
          if(proofread)await request('cloud.checkpoint',{id:quote.id,data:{fingerprint:quote.snap.proofreadFingerprint,handled:[...organized.keys()],...coverage(organized),verificationSources:[...webSources],normalizationWarnings:[...proofWarnings],segments:[...partial.values()],usage:{...quote.usage},knownCost:quote.knownCost,costUpperBound:quote.reserved,completedBatches:completed,totalBatches:quote.batches.length}});
          await request('cloud.progress',{id:quote.id,stage:'validate',message:`已完成 ${completed} / ${quote.batches.length} 批结果核验`,completedBatches:completed});
        }
        const segments=new Map();
        for(const batch of prefix?.order||quote.batches)for(const part of batch.parts){
          if(!segments.has(part.segmentId))segments.set(part.segmentId,{segmentId:part.segmentId,page:part.page,...(proofread?{edits:[]}:{text:''})});
          const span=segments.get(part.segmentId);
          if(proofread)span.edits.push(...organized.get(part.partId));else span.text+=(span.text?'\n\n':'')+organized.get(part.partId);
        }
        const {missing,manual}=proofread?coverage(organized):{missing:[],manual:[]};
        const incompleteCount=missing.length+manual.length;
        if(proofread){
          if(missing.length)proofWarnings.add('有 '+missing.length+' 个片段未完整返回，保留原文，可单独补校。');
          if(manual.length)proofWarnings.add('有 '+manual.length+' 个片段未通过百炼内容检查，已跳过，请人工核对。');
          Object.assign(quote.usage,{incompleteCount,missingCount:missing.length,manualCount:manual.length});
          // A missing/blocked part is for a person, not a source or target
          // for proposed changes inferred from elsewhere in the lesson.
          const reviewable=incompleteCount?new Map([...segments].filter(([,span])=>
            !span.edits.some(e=>/^本批(校对结果未完整返回|未通过百炼内容检查)/.test(e.reason)))):segments;
          reviewTerminology(quote.snap,reviewable);
        }
        await request('cloud.progress',{id:quote.id,stage:'save',message:incompleteCount?'正在保存部分校对结果':'正在保存完整草稿',completedBatches:completed});
        await request('cloud.finish',{id:quote.id,result:{segments:[...segments.values()],verificationSources:[...webSources.values()],onlineVerification:!!quote.snap.onlineVerification,
          ...(proofread?{incompleteCount,missingCount:missing.length,manualCount:manual.length}:{}),
          ...(proofWarnings.size?{normalizationWarnings:[...proofWarnings]}:{})},usage:quote.usage,cost:quote.recordedCost});
        return;
      }
      await request('cloud.progress',{id:quote.id,stage:'generate',message:'资料已准备，等待云端 AI 返回结果',batchNumber:1,totalBatches:1,completedBatches:0});
      quote.submitted=true;
      const response=await json(quote.config.endpoint+'/chat/completions',{method:'POST',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify({model:quote.model,messages:quote.messages,response_format:{type:'json_object'},enable_thinking:false,temperature:.2,max_tokens:quote.maxTokens})});
      quote.usage=response.usage||{};
      await request('cloud.progress',{id:quote.id,stage:'validate',message:'AI 已返回，正在核验结构与出处'});
      const choice=response.choices?.[0];
      if(choice?.finish_reason==='length')throw new ServiceError('结果超过本次输出长度，请缩小资料范围；本次用量已记录');
      let result;
      try{result=JSON.parse(choice?.message?.content);}catch{throw new ServiceError('模型未返回有效 JSON，结果未采用；本次用量已记录');}
      if(!result||typeof result!=='object'||Array.isArray(result))throw new ServiceError('模型返回的JSON顶层必须为对象，结果未采用；本次用量已记录');
      if(quote.snap.action==='review_pack'){
        // Normalize to the nine canonical arrays; meta carries the note
        // identity so a later regeneration can tell whether it is stale.
        result=reviewPack.normalize(result,{lessonId:quote.snap.lessonId||null,evidence:quote.snap.evidence||[]});
        const lessons=Array.isArray(quote.snap.lessons)?quote.snap.lessons:[];
        const evidence=Array.isArray(quote.snap.notesEvidence)?quote.snap.notesEvidence:[];
        result.meta={...result.meta,
          lessonIds:lessons.map(lesson=>lesson&&lesson.id).filter(id=>id!=null),
          notesJobId:evidence.map(entry=>entry&&entry.jobId!=null?String(entry.jobId):'').join('|'),
          notesFingerprint:evidence.map(entry=>entry&&entry.fingerprint!=null?String(entry.fingerprint):'').join('|')};
      }
      await request('cloud.progress',{id:quote.id,stage:'save',message:'正在保存 AI 草稿',completedBatches:1});
      await finish(quote.id,result,quote.usage,quote.model);
    }catch(error){
      const cost=quote.batched?(quote.batchPending&&!error.rejected?null:quote.recordedCost):quote.usage?usageCost(quote.model,quote.usage):error.rejected||!quote.submitted?0:null;
      const detail=String(error?.message||'').replace(/^Error:\s*/,'').slice(0,180);
      await request('cloud.finish',{id:quote.id,cost,status:quote.snap.action==='proofread'&&quote.usage?.batchesCompleted&&quote.usage.failedBatch?'paused':cost===null?'unknown':'failed',...(quote.snap.pdfPages?{costUpperBound:quote.pdfCostHold}:{}),error:error instanceof ServiceError?error.message:'处理结果未完成保存：'+(detail||'未知错误'),usage:{...(quote.usage||{}),transientFailure:error instanceof ServiceError&&error.transient===true,...(error.providerCode?{providerCode:error.providerCode}:{})}}).catch(()=>{});
      if(quote.snap.directNotes)await request('pipeline.notes_step',{lessonId:quote.snap.target,state:'failed',jobId:quote.id,fingerprint:quote.snap.notesFingerprint,error:error.message||'笔记生成未完成，原资料保留'}).catch(()=>{});
    }finally{active.delete(quote.id);quotes.delete(quote.id);}
  }
  function cancel(id){
    if(typeof id!=='string'||!id)throw new Error('任务无效');
    cancelled.add(id);
    return {id,cancelled:true};
  }
  async function start(id){
    const quote=quotes.get(id);
    if(!quote||Date.now()>quote.expires)throw new Error('费用预览已过期，请重新预览');
    if(quote.snap.estimateOnly)throw new Error('请先完成参考资料识别，再重新预览转写费用');
    if(JSON.stringify(await readConfig())!==JSON.stringify(quote.config))throw new Error('服务配置已变化，请重新预览费用');
    await request('cloud.claim',{id});
    void execute(quote);
    return {id};
  }
  async function resume(id){
    if(active.has(id))return {id};
    const config=await readConfig();
    if(!await readKey())throw new Error('请先填写百炼 API 密钥');
    const item=await request('cloud.resume',{id});
    const snap=JSON.parse(item.snapshot);
    config.endpoint=snap.providerHost+'/compatible-mode/v1';
    checkedUrl(config.endpoint);
    const quote={id,config,model:item.model,snap,submitted:true};
    void execute(quote,item.task_id);
    return {id};
  }
  async function resumeNotes(taskId){
    const task=await request('notes.task',{taskId});
    if(active.has(task.job_id))return {id:task.job_id};
    const config=await readConfig();
    const saved=await request('cloud.internal',{id:task.job_id}),snap=JSON.parse(saved.snapshot);
    config.endpoint=checkedUrl(snap.providerHost+'/compatible-mode/v1');
    const item=await request('notes.resume',{taskId});
    const quote={id:item.id,config,model:item.model,snap,maxTokens:32768,reserved:item.reserved};
    void execute(quote);
    return {id:item.id};
  }
  async function releaseUnsentHolds(){
    for(const entry of await request('cloud.list',{light:true})){
      if(entry.status!=='unknown'||entry.cost!==null)continue;
      const item=await request('cloud.internal',{id:entry.id});if(item.task_id)continue;const snap=JSON.parse(item.snapshot);let batches,maxTokens;
      if(snap.notesPlan&&typeof entry.progress?.completedBatches==='number'){
        // Four-stage notes do not report batchNumber. Count the stages that
        // completed plus one in-flight call: that call may already be billed.
        const stages=snap.notesPlan.stageBudgets||[],inputBound=Number(snap.notesPlan.synthesisInputBound)||0;
        if(!stages.length||!inputBound)continue;
        const units=stages.flatMap(stage=>Array.from({length:Number.isInteger(stage.calls)&&stage.calls>0?stage.calls:1},()=>stage));
        const completed=Math.max(0,Math.min(units.length,entry.progress.completedBatches));
        const started=Math.min(units.length,completed+1);
        let ceiling=0;
        for(const stage of units.slice(0,started)){
          const input=Number(stage.input||inputBound)||0,output=Number(stage.output||0)+Number(stage.thinking||0),r=rates(item.model,input);
          ceiling+=(input*r.input+output*r.output)/1e6+(stage.role==='search'?.003:0);
        }
        if(ceiling<item.reserved)await request('cloud.reduce_hold',{id:item.id,ceiling});
        continue;
      }
      if(!entry.progress?.batchNumber)continue;
      if(snap.focusPlan){
        batches=snap.focusPlan.batches;maxTokens=8192;
        const total=batches.length+(snap.focusPlan.mapEnabled?1:0);
        const started=Math.min(total,entry.progress.batchNumber);let ceiling=0;
        for(const batch of batches.slice(0,started)){const n=Buffer.byteLength(JSON.stringify(batch.messages),'utf8')+512,r=rates(item.model,n);ceiling+=(n*r.input+maxTokens*r.output)/1e6;}
        if(started>batches.length&&snap.focusPlan.mapEnabled){const n=snap.focusPlan.mapInputBound,r=rates(item.model,n);ceiling+=(n*r.input+(snap.focusPlan.mapOutputTokens||4096)*r.output)/1e6;}
        if(ceiling<item.reserved)await request('cloud.reduce_hold',{id:item.id,ceiling});
        continue;
      }
      else if(snap.notesPlan){batches=snap.notesPlan.batches;maxTokens=(snap.notesPlan.draftMaxTokens||8192)+(snap.notesPlan.thinkingBudget||0);if(entry.progress.batchNumber>batches.length)continue;}
      else if(snap.action==='proofread'){if(snap.assistVersion||snap.proofreadResume)continue;const raw=organizationBatches(snap);batches=proofreadingBatches(snap.proofreadPlanVersion===2?bounded(raw):raw,snap);maxTokens=8192;}else continue;
      const started=Math.min(batches.length,entry.progress.batchNumber);let ceiling=0;for(const batch of batches.slice(0,started)){const n=Buffer.byteLength(JSON.stringify(batch.messages),'utf8')+512,r=rates(item.model,n);ceiling+=(n*r.input+maxTokens*r.output)/1e6;}
      if(ceiling<item.reserved)await request('cloud.reduce_hold',{id:item.id,ceiling});
    }
  }
  return {prepare,start,cancel,resume,resumeNotes,shadowNotes,shadowTranscript,shadowCleanup,normalizeTranscript,active,releaseUnsentHolds};
}
module.exports={DEFAULTS,MODEL_OPTIONS,normalizeWorkspaceId,configuration,studyNotesPlan,SPEECH_ASR,SPEECH_LEGACY,SPEECH_TOKEN_PRICE,rates,usageCost,speechReserve,speechBody,transcriptionUrl,speechTaskFailed,createCloud,audioDuration,checkedUrl};
