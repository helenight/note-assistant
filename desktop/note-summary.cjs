// Summaries select complete passages from the final cards. They cannot add a
// fact from reference material, and their dependency is the card's exact text.
const {createHash}=require('node:crypto');
const {isFallbackText}=require('./note-fallback.cjs');
const cardHash=card=>createHash('sha256').update(JSON.stringify([card.key||'',card.title,card.text])).digest('hex');
function complete(text){
 return typeof text==='string'&&!!text.trim()&&/[。！？.!?][”’"')）\]]*$/.test(text.trim())&&(text.match(/(?<!\\)\$/g)||[]).length%2===0;
}
function safeQuote(card,quote){
 const start=card.text.indexOf(quote),end=start+quote.length;
 return start>=0&&!/(?:资料疑点|待确认|待核实|尚未核实)\s*[:：（(]|暂不作为确定结论/.test(quote)&&!(card.summaryExcludedQuotes||[]).some(risk=>{const at=card.text.indexOf(risk);return at>=0&&start<at+risk.length&&end>at;});
}
function visualQuotes(card){
 if(card.cardReadabilityVersion)return [];
 // Metadata cannot introduce text: only copy already verified passages that
 // still exist in the final card, including complete formulas and their units.
 return [...new Set((Array.isArray(card.verifiedVisualFields)?card.verifiedVisualFields:[]).map(f=>f?.text).filter(t=>typeof t==='string'&&t.trim()&&t.length<=1200&&safeQuote(card,t)&&(t.match(/(?<!\\)\$/g)||[]).length%2===0))];
}
function preserveVisualQuotes(card,text){
 const missing=visualQuotes(card).filter(q=>!text.includes(q));
 return [text,...missing].filter(Boolean).join('\n\n');
}
function summaryBlocks(text){
 const blocks=[];let heading='',lines=[];
 const flush=()=>{const value=lines.join('\n').trim();
  // Long observations often lack sentence punctuation. Keep individual list
  // entries intact instead of mistaking the whole list for one huge sentence.
  const parts=value.length>450?value.split(/(?=^\s*(?:[-*]|\d+[.)、])\s)/m):[value];
  for(const part of parts)if(part.trim())blocks.push({text:part.trim(),heading,order:blocks.length,score:/关键|核心|计量|能量|机制|步骤|比较|定义|结论|要点/.test(heading)?3:/背景|补充|举例/.test(heading)?-1:0});lines=[];};
 for(const line of text.split('\n')){const match=line.match(/^\s*#{1,6}\s+(.+)/)||line.match(/^\s*\*\*([^*\n]{1,80})\*\*\s*$/)||line.match(/^\s*__([^_\n]{1,80})__\s*$/);if(match){flush();heading=match[1];}else if(!line.trim())flush();else if(!/^\s*>/.test(line))lines.push(line);else flush();}flush();
 return blocks.sort((a,b)=>b.score-a.score);
}
function extract(card){
 const groups=new Map();
 for(const block of summaryBlocks(card.cardReadabilityVersion?card.text.split(/\n#{2,4}\s+(?:课件图表\s*[·：]|本课图示要点)/)[0]:card.text)){
  if(!groups.has(block.heading))groups.set(block.heading,[]);groups.get(block.heading).push(block);
 }
 const excerpts=[];
 for(const blocks of groups.values()){
  const candidates=[];
  for(const {text:paragraph,order}of blocks){
  if(/[:：]\s*$/.test(paragraph))continue;
  if(paragraph.startsWith('|')){const rows=paragraph.split('\n'),divider=rows[1];if(rows.length>=3&&/^\s*\|?\s*:?-{2,}/.test(divider)){const selected=[];for(const row of rows.slice(2)){if(!safeQuote(card,row)||(row.match(/(?<!\\)\$/g)||[]).length%2)continue;const value=[rows[0],divider,...selected,row].join('\n');if(value.length<=450&&selected.length<3)selected.push(row);}if(selected.length)candidates.push({text:[rows[0],divider,...selected].join('\n'),order,score:2});}continue;}
  if(paragraph.startsWith('$$')){if(paragraph.endsWith('$$')&&paragraph.length<=450&&safeQuote(card,paragraph))candidates.push({text:paragraph,order,score:2});continue;}
  const sentences=paragraph.match(/[^。！？]+[。！？](?:[”’"'）)]*)/g)||[];
  const valid=sentences.filter(sentence=>sentence.length<=450&&complete(sentence)&&safeQuote(card,sentence));
  const chosen=[];
  if(card.cardReadabilityVersion&&valid.length){
   // Choose an intact representative sentence from every section, rather than
   // reproducing the whole short card. Explicit step chains carry mechanisms.
   const step=valid.find(s=>/[→①②③④]|先.+再/.test(s));chosen.push(step||valid[0]);
  }else for(const sentence of valid){if(chosen.length&&chosen.join('').length+sentence.length>300)break;chosen.push(sentence);}
  const text=chosen.length?chosen.join(''):safeQuote(card,paragraph)&&paragraph.length<=450&&(paragraph.match(/(?<!\\)\$/g)||[]).length%2===0?paragraph:null;
  if(text)candidates.push({text,order,score:/^(?:\d+[.)、]|[-*])\s/m.test(paragraph)?2:0});
  }
  // Cover every section, including late mechanism/experiment conclusions.
  // Within a section retain its introduction, steps and final qualification.
  const selected=candidates.length<=3?candidates:[candidates[0],...candidates.slice(1,-1).sort((a,b)=>b.score-a.score||a.order-b.order).slice(0,1),candidates.at(-1)];
  for(const item of selected.sort((a,b)=>a.order-b.order))if(!excerpts.includes(item.text))excerpts.push(item.text);
 }
 const covered=preserveVisualQuotes(card,excerpts.join('\n\n'));
 if(covered)return covered;
 if(card.summaryExcludedQuotes?.length)return card.title+'：本卡片仍有未核实的资料疑点，原文保留，暂不提取确定结论。';
 return card.title+'：暂无可安全提取的简明要点，请阅读本卡正文。';
}
function extractiveSummary(blocks){return blocks.map(card=>isFallbackText(card.text)?{title:card.title,text:'本卡尚未完成自动生成，正文保留课堂提纲或原文；请重新生成本单元后再用于复习。',cardKeys:[card.key],cardHash:cardHash(card),sourceIds:[...card.sourceIds]}:{title:card.title,text:extract(card),cardKeys:[card.key],cardHash:cardHash(card),sourceIds:[...card.sourceIds]});}
function summaryMessages(blocks,common){return[{role:'system',content:common+'\n终稿摘要：只选择下列最终知识卡片中完整、逐字存在的句子，不改写、不补充知识。'}, {role:'user',content:'为每张卡片选出最适合复习的1至3个完整原句（概念、关键机制、方向或实验结论），按卡片顺序返回，每张约60至200字。每句话必须在对应text中逐字存在并以句末标点结束，不截断公式或小标题。不能将summaryExcludedQuotes里存疑句段作为确定复习结论，也不能选取与其重叠的句子；必要时保留资料疑点提示。不能仅摘要前半课，每张卡片必须且只能出现一次。返回JSON {"summary":[{"cardKey":"卡片key","quotes":["完整原句"]}]}。不输出改写后的text或资料独有内容。\n'+JSON.stringify(blocks.map(({key,title,text,summaryExcludedQuotes})=>({key,title,text,summaryExcludedQuotes})))}];}
function buildFinalSummary(blocks,raw){
 const selected=new Map();let rejected=0;
 for(const item of Array.isArray(raw?.summary)?raw.summary:[]){
  const card=blocks.find(b=>b.key===item?.cardKey);if(!card||selected.has(card.key)){rejected++;continue;}
  const quotes=Array.isArray(item.quotes)?item.quotes.filter(q=>typeof q==='string'&&q.length>=8&&q.length<=900&&complete(q)&&safeQuote(card,q)):[];
  if(!quotes.length||quotes.length!==item.quotes.length){rejected++;continue;}
  selected.set(card.key,{title:card.title,text:preserveVisualQuotes(card,quotes.join('\n\n')),cardKeys:[card.key],cardHash:cardHash(card),sourceIds:[...card.sourceIds]});
 }
 const fallback=extractiveSummary(blocks),summary=blocks.map((b,i)=>selected.get(b.key)||fallback[i]);
 return {summary,report:{derivedFrom:'final-cards',synchronized:true,cardCount:blocks.length,modelSelected:selected.size,localFallback:blocks.length-selected.size,rejected,method:'逐字提取终稿完整句子；未通过选择校验的卡片本机提取完整段落'}};
}
module.exports={cardHash,complete,extractiveSummary,summaryMessages,buildFinalSummary,summaryBlocks,visualQuotes,preserveVisualQuotes};
