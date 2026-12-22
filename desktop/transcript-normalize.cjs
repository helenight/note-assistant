// Per-segment cleanup of classroom transcripts. Each segment keeps its own ID
// and timing, so a rewritten line still maps 1:1 to the recording interval it
// came from and can be replayed for manual proofreading.
const version=1;
const MAX_CHARS=1200;
// Sentence-level ASR produces many short lines; the character budget, not the
// item count, should decide where a batch ends.
const MAX_ITEMS=40;
const RATIO={normalize:[.5,1.15],proofread:[.8,1.2]};

const PROMPT={
 // Proofreading only repairs recognition noise; it must not restructure speech.
 proofread:'你只做课堂录音转写的校对。规则：1) 只修正同音字、错别字、明显口误重复和标点；2) 不增加、不删除、不改写句子结构，不补课堂没讲的内容；3) 专业术语按给定术语表校正；4) 无法确定的词保留原样并在其后加〔?〕；5) 逐条返回，条数与顺序必须与输入完全一致，不能合并或拆分条目；6) 只返回 JSON {"items":[{"id":"条目标识","text":"校对后的文字"}]}，不要解释。',
 // Normalization turns spoken language into written prose without adding facts.
 normalize:'把课堂录音转写整理成可读的书面中文。规则：1) 删除语气词、口头重复、无意义停顿和与知识无关的插话；2) 按语义重新断句，补全被省略的主语，使句子通顺；3) 不得改变事实、数值、方向、顺序和限定条件，不得添加课堂没说的内容，不得把不确定的说法改成确定结论；4) 专业术语按术语表校正，同音字和识别错误按上下文改正；5) 读不懂的片段逐字保留，不要猜测、不要用通顺的说法补全；不成词的同音字和前后矛盾的专有名词保留原字并在其后加〔?〕；6) 不得添加原文没有的判断句或概括句，宁可留下不通顺的原话；7) 逐条返回，条数与顺序必须与输入完全一致，不能合并或拆分条目；8) 只返回 JSON {"items":[{"id":"条目标识","text":"整理后的文字"}]}，不要解释。',
};

function styleOf(value){return value==='proofread'?'proofread':'normalize';}

// Chunks keep each call small and every answer attributable to one segment.
function batches(segments,{chars=MAX_CHARS,items=MAX_ITEMS}={}){
 const result=[];let current=null,size=0;
 for(const segment of segments||[]){
  if(!segment||typeof segment.id!=='string'||typeof segment.text!=='string')continue;
  if(!segment.text.trim())continue;
  const length=Array.from(segment.text).length;
  if(current&&(current.items.length>=items||size+length>chars)){result.push(current);current=null;size=0;}
  if(!current)current={items:[]};
  current.items.push({id:segment.id,text:segment.text});size+=length;
 }
 if(current)result.push(current);
 return result;
}

function messages(batch,{style='normalize',glossary=[]}={}){
 const terms=(Array.isArray(glossary)?glossary:[]).map(value=>String(value||'').trim()).filter(value=>value.length>=2).slice(0,80);
 return [
  {role:'system',content:PROMPT[styleOf(style)]+(terms.length?'\n术语表：'+terms.join('、'):'')},
  {role:'user',content:JSON.stringify(batch.items.map(item=>({id:item.id,text:item.text})))},
 ];
}

// Long numbers and Latin words that the source never contained are the clearest
// sign of an invented sentence; a line carrying one keeps its original text.
function invents(text,source){
 const fresh=(value,pattern)=>[...new Set(value.match(pattern)||[])].filter(token=>!source.includes(token));
 return fresh(text,/\d{3,}|[A-Za-z][A-Za-z0-9-]{3,}/g).length>0;
}
// A model answer is accepted item by item: unknown IDs, missing lines, runaway
// lengths and invented numbers fall back to the source instead of shipping a rewrite.
function apply(parsed,batch,{style='normalize'}={}){
 const wanted=new Map(batch.items.map(item=>[item.id,item.text]));
 const low=RATIO[styleOf(style)][0],high=RATIO[styleOf(style)][1];
 const items=[];let changed=0,kept=0,rejected=0;
 const seen=new Set();
 for(const raw of Array.isArray(parsed?.items)?parsed.items:[]){
  if(!raw||typeof raw.id!=='string'||typeof raw.text!=='string'){rejected++;continue;}
  const before=wanted.get(raw.id);
  if(before===undefined||seen.has(raw.id)){rejected++;continue;}
  seen.add(raw.id);
  const text=raw.text.trim(),size=Array.from(before).length;
  if(!text||Array.from(text).length<size*low||Array.from(text).length>size*high||invents(text,before)){kept++;items.push({id:raw.id,text:before,kept:true});continue;}
  if(text===before.trim()){items.push({id:raw.id,text:before});continue;}
  changed++;items.push({id:raw.id,text});
 }
 for(const item of batch.items)if(!seen.has(item.id)){kept++;items.push({id:item.id,text:item.text,kept:true});}
 const order=new Map(batch.items.map((item,index)=>[item.id,index]));
 items.sort((a,b)=>order.get(a.id)-order.get(b.id));
 return {items,changed,kept,rejected};
}

// Terms that actually occur in this material keep the prompt on the lesson's
// own vocabulary; longer terms win when the list is over budget.
function pickGlossary(tables,text,{limit=80}={}){
 const body=String(text||''),lower=body.toLowerCase(),found=[];
 for(const table of Array.isArray(tables)?tables:[]){
  for(const row of Array.isArray(table?.terms)?table.terms:[]){
   const zh=String(row?.zh||'').replace(/\s+/g,''),latin=String(row?.term||'').trim();
   if(zh.length>=2&&zh.length<=12&&body.includes(zh)){found.push(zh);continue;}
   if(latin.length>=3&&/[a-z]/i.test(latin)&&lower.includes(latin.toLowerCase()))found.push(latin);
  }
 }
 return [...new Set(found)].sort((a,b)=>b.length-a.length).slice(0,limit);
}

module.exports={version,STYLES:PROMPT,RATIO,batches,messages,apply,pickGlossary,styleOf};
