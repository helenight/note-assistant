// Aliyun Beijing Chat Completions contract, verified against the provider docs
// on 2026-12-22. Keep old frozen jobs byte-compatible. Flash snapshots are
// deliberately non-thinking here: their shared max_tokens budget would
// otherwise include reasoning tokens and their API has no numeric
// thinking_budget control.
const FLASH_1017='deepseek-v4.1-flash-1017';
const FLASH_1214='deepseek-v4.1-flash-1214';
const DEFAULT_FLASH=FLASH_1214;
const FLASH_MODELS=new Set([FLASH_1017,FLASH_1214]);
function isFlash(model){return FLASH_MODELS.has(model);}
function effectiveThinkingBudget(model,value=0){return isFlash(model)?0:value;}
function chatPayload(payload){
 if(!isFlash(payload.model))return payload;
 if(!Number.isSafeInteger(payload.max_tokens)||payload.max_tokens<1||payload.max_tokens>393216)throw new Error('DeepSeek Flash 的输出上限必须为1至393216个Token');
 if(payload.response_format&&payload.response_format.type!=='json_object')throw new Error('DeepSeek Flash 仅接入JSON对象模式；请使用本机格式与出处校验');
 const value={...payload,enable_thinking:false};
 delete value.thinking_budget;delete value.reasoning_effort;
 return value;
}
module.exports={FLASH_1017,FLASH_1214,DEFAULT_FLASH,FLASH_MODELS,isFlash,chatPayload,effectiveThinkingBudget};
