// A generated card that only contains an outline or raw transcript is a
// recovery artifact, never a reusable finished card.
const RAW_FALLBACK_PREFIX='本单元整理未完整返回，保留课堂原文：';
const OUTLINE_FALLBACK_PREFIX='本单元自动写作未完成（保留课堂提纲）：';
function isFallbackText(text){
 return typeof text==='string'&&(text.startsWith(RAW_FALLBACK_PREFIX)||text.startsWith(OUTLINE_FALLBACK_PREFIX));
}
function isFallbackBlock(block){return !!(block&&isFallbackText(block.text));}
module.exports={RAW_FALLBACK_PREFIX,OUTLINE_FALLBACK_PREFIX,isFallbackText,isFallbackBlock};
