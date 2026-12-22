// Title generation is a closed loop: the writer may propose a title, but a
// card title is only accepted after it is specific, grounded in the final
// body, and unique inside the lesson. The fallback is deterministic; the model
// is asked to repair only cards that still fail.
const {shortTitle}=require('./topic-title.cjs');

const GENERIC=new Set([
  '经典实验证据','表型特征','亚群区分依据','过程与步骤','代谢功能','反射过程',
  '功能验证过程','机制','特点','分类','概述','概念','结构','功能','作用','定义',
  '原理','总结','课堂知识','课堂补充','补充','其他','无','比较','区别','关系',
]);
const PUNCT=/[，,。；;：:！？!?·]/u;
const MARKUP=/\$|[_^]\{|<\/?(?:sub|sup|em|strong|i|b)>|\*\*|`/u;
const STOP=new Set(['的与','与和','和及','及在','在为','为是','是对','对中','中的','的变','变化','过程','机制','特点','分类','功能','结构','作用','概念','理论','关系']);
const LATIN=/[A-Za-z][A-Za-z0-9+⁺⁻²³]*/g;
const chars=value=>Array.from(String(value||''));
const clean=value=>shortTitle(String(value||''),{max:24});
const key=value=>String(value||'').replace(/\s+/g,'').replace(/^第[一二三四五六七八九十0-9]+[节章][、.．]?\s*/u,'').replace(/^[一二三四五六七八九十0-9]+[、.．]\s*/u,'').replace(/^[（(][一二三四五六七八九十0-9]+[）)]\s*/u,'').replace(/^[①②③④⑤⑥⑦⑧⑨⑩]\s*/u,'');

function isGeneric(title){
  const value=clean(title).replace(/[（(].*?[）)]/g,'').trim();
  return GENERIC.has(value)||/^(?:经典|主要|基本)?(?:实验证据|表型特征|亚群区分依据|过程与步骤|功能验证过程)$/u.test(value);
}

function terms(value){
  const text=String(value||'').replace(/[#*_`$]/g,' ').replace(/\s+/g,' ');
  const out=[];
  for(const token of text.match(/[A-Za-z][A-Za-z0-9+⁺⁻²³]*|[一-鿿]+/g)||[]){
    if(/^[A-Za-z]/.test(token)){
      if(token.length>=2)out.push(token.toLowerCase());
    }else{
      for(let i=0;i<token.length-1;i++){
        const gram=token.slice(i,i+2);
        if(!STOP.has(gram)&&!/^[的与和及在为中性是]/u.test(gram))out.push(gram);
      }
    }
  }
  return [...new Set(out)];
}

function coverage(title,body){
  const list=terms(title),text=String(body||'').toLowerCase();
  return list.length?list.filter(term=>text.includes(term)).length/list.length:0;
}

function bodyHeadings(body){
  return [...String(body||'').matchAll(/^#{1,6}\s+(.+)$/gm)].map(match=>match[1].trim()).filter(Boolean);
}

function bodyAnchor(body){
  for(const match of String(body||'').matchAll(LATIN)){
    const value=match[0];
    if(value.length>=2&&!['http','www'].includes(value.toLowerCase()))return value;
  }
  return '';
}

function titleProblems(title,body,{used,anchor}={}){
  const raw=String(title||'').trim(),value=clean(title),problems=[];
  if(!value)return[{code:'empty'}];
  if(chars(value).length<2||chars(value).length>24||chars(raw).length>24)problems.push({code:'title-length'});
  if(PUNCT.test(value)||value.includes('·'))problems.push({code:'title-punctuation'});
  if(MARKUP.test(value))problems.push({code:'title-markup'});
  if(/第[一二三四五六七八九十0-9]+[节章]/u.test(value))problems.push({code:'title-section-path'});
  if(isGeneric(value))problems.push({code:'generic-title'});
  if(used&&used.has(key(value)))problems.push({code:'duplicate-title'});
  if(body&&terms(value).length>=2&&coverage(value,body)<0.25)problems.push({code:'title-body-mismatch'});
  return problems;
}

function anchorTitle(title,anchor){
  const head=clean(anchor),tail=clean(title);
  if(!head||isGeneric(head)||!tail||!isGeneric(tail)||chars(`${head}的${tail}`).length>24)return '';
  return `${head}的${tail}`;
}

function candidates(block,topic,anchor){
  const result=[],seen=new Set();
  const add=(value,source)=>{
    const title=clean(value);
    if(!title||seen.has(key(title)))return;
    seen.add(key(title));result.push({title,source});
  };
  add(block.title,'writer');
  add(topic.title,'topic');
  for(const heading of bodyHeadings(block.text||''))add(heading,'heading');
  if(anchorTitle(block.title,anchor))add(anchorTitle(block.title,anchor),'anchor');
  return result;
}

function issueSummary(code,before,after){return {code,before,after};}

async function finalizeTitles(blocks,{topics=[],call=null,model=null}={}){
  const byKey=new Map(topics.map(topic=>[topic.key,topic])),used=new Set(),issues=[],pending=[];
  const duplicateGroups=new Map(),duplicateWinners=new Set();
  for(const block of blocks){
    const value=key(clean(block.title));
    if(!value)continue;
    if(!duplicateGroups.has(value))duplicateGroups.set(value,[]);
    duplicateGroups.get(value).push(block);
  }
  // A duplicated label belongs to the card whose body supports it best; the
  // other cards must move to a more specific heading.
  for(const list of duplicateGroups.values()){
    if(list.length<2)continue;
    const winner=list.reduce((best,block)=>coverage(block.title,block.text)>coverage(best.title,best.text)?block:best);
    duplicateWinners.add(winner.key);
  }
  for(const block of blocks){
    const topic=byKey.get(block.key)||{};
    const body=block.text||'';
    const declared=clean(topic.titleAnchor||'');
    const anchored=declared&&(String(body).toLowerCase().includes(declared.toLowerCase())||coverage(declared,body)>=0.2);
    const anchor=anchored?declared:bodyAnchor(body);
    const group=duplicateGroups.get(key(clean(block.title)));
    const blocked=group?.length>1&&!duplicateWinners.has(block.key)?new Set([key(clean(block.title))]):new Set();
    const taken=new Set([...used,...blocked]);
    const list=candidates(block,topic,anchor);
    let chosen=null;
    for(const candidate of list){
      if(!titleProblems(candidate.title,body,{used:taken,anchor}).length){chosen=candidate;break;}
    }
    if(!chosen){
      const firstProblems=titleProblems(block.title,body,{used:taken,anchor});
      const fallback=list.find(candidate=>!titleProblems(candidate.title,body,{used:taken,anchor}).length);
      if(fallback)chosen=fallback;
      else{
        pending.push({block,topic,body,anchor,blocked,problems:firstProblems});
        used.add(key(block.title));continue;
      }
    }
    if(chosen.title!==block.title){
      issues.push(issueSummary('title-normalized',block.title,chosen.title));
      block.title=chosen.title;block.titleSource=chosen.source;
    }
    used.add(key(block.title));
  }
  if(pending.length&&typeof call==='function'){
    try{
      const payload=pending.map(({block,topic,body,anchor,problems})=>({
        key:block.key,title:block.title,topic:topic.title||'',anchor,section:topic.section||'',
        body:String(body).slice(0,600),problems:problems.map(item=>item.code),
      }));
      const response=await call([
        {role:'system',content:'你只修正知识卡标题，不写正文、不改事实、不增加内容。标题必须是2至24字、能独立说明这张卡的具体对象或机制的名词短语；不得是句子、定义、教材章节路径，不得使用“机制、特点、分类、过程、经典实验证据、表型特征”等泛词；标题使用普通文字，不写 $...$、_{...}、^{...}、HTML 或 Markdown 标记；优先包含给定 anchor，并且标题核心词必须能在正文中找到。返回 JSON {"titles":[{"key":"卡片key","title":"新标题"}]}，只返回需要修改的卡片。'},
        {role:'user',content:JSON.stringify({cards:payload})},
      ],4096,'修正知识卡标题',model,{optional:true});
      for(const item of Array.isArray(response?.titles)?response.titles:[]){
        const entry=pending.find(value=>value.block.key===item?.key);
        if(!entry||typeof item.title!=='string')continue;
        const title=clean(item.title);
        if(titleProblems(title,entry.body,{used:new Set([...used,...entry.blocked]),anchor:entry.anchor}).length)continue;
        if(title!==entry.block.title){
          issues.push(issueSummary('title-repaired',entry.block.title,title));
          entry.block.title=title;entry.block.titleSource='model-repair';
        }
        used.add(key(title));
      }
    }catch(error){
      issues.push({code:'title-repair-failed',message:String(error?.message||error).slice(0,160)});
    }
  }
  for(const entry of pending){
    if(!entry.block.titleSource&&titleProblems(entry.block.title,entry.body,{used,anchor:entry.anchor}).length){
      issues.push({code:'title-unresolved',before:entry.block.title});
    }
  }
  return {issues,changed:issues.filter(item=>item.code==='title-normalized'||item.code==='title-repaired').length};
}

module.exports={finalizeTitles,titleProblems,isGeneric,terms,coverage};
