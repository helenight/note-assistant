// Work only with pages selected for this proofreading job. A match for part
// of a sentence is evidence for the word, never approval of the sentence.
const {pinyin}=require('pinyin-pro');
const han=/^[\u4e00-\u9fff]+$/;
const word=/[A-Za-z0-9_]/;
const functionBoundary=/^[是在的有了把与和或就也将被]|[是的了把与或就也将被]$/;
const syllables=s=>pinyin(s,{toneType:'none',type:'array'}).join(' ');
const escape=s=>s.replace(/[.*+?^$()|[\]{}\\]/g,'\\$&');
function evidence(snap){
  const selected=new Set(snap.referenceUsedIds);
  const pages=snap.referenceEvidence.filter(r=>selected.has(r.id)&&r.useTerms!==false&&!['lecture','ignore'].includes(r.role));
  const memo=new Map();
  return text=>{
    if(!memo.has(text)){
      const exact=han.test(text)?null:new RegExp('(?<![A-Za-z0-9_])'+escape(text)+'(?![A-Za-z0-9_])');
      memo.set(text,pages.filter(p=>exact?exact.test(p.text):p.text.includes(text)).slice(0,3).map(p=>p.id));
    }
    return memo.get(text);
  };
}

// Extract only a complete, explainable substitution. Mixed rewrites, numbers,
// mathematical expressions and changes between two valid acronyms are not seeds.
function substitutions(edit,known,find){
  const {before,after}=edit;
  if(before===after||!after||before.length>400||after.length>400)return [];
  const strip=s=>s.replace(/\s/g,'');
  if(strip(before).toLowerCase()===strip(after).toLowerCase()){
    const tokens=s=>[...s.matchAll(/[A-Za-z0-9_]+/g)];
    const left=tokens(before),right=tokens(after),changes=[];
    if(left.length!==right.length)return [];
    for(const [i,m] of left.entries()){
      const from=m[0],to=right[i][0];
      if(from===to)continue;
      if(from.toLowerCase()!==to.toLowerCase()||!/[A-Z]/.test(to)||to.length<3||
          !known.has(to.toLowerCase())||!find(to).length)return [];
      changes.push({from,to,offset:m.index});
    }
    return changes;
  }
  let i=0;
  while(i<before.length&&before[i]===after[i])i++;
  // Prefer self-contained short homophones even when the model quoted a
  // long phrase, e.g. two occurrences in “突出前细胞和突出后细胞”.
  for(let size=2;size<=8&&before.length===after.length;size++){
    for(let start=Math.max(0,i-size+1);start<=i&&start+size<=after.length;start++){
      const from=before.slice(start,start+size),to=after.slice(start,start+size);
      if(!han.test(to)||!han.test(from)||functionBoundary.test(from)||known.has(from))continue;
      if(before.replaceAll(from,to)!==after||!find(to).length)continue;
      if(!known.has(to)&&syllables(from)!==syllables(to))continue;
      if(!known.has(to)&&known.has(after.slice(start,start+size+1))&&start+size<after.length)continue;
      return [...before.matchAll(new RegExp(from,'g'))].map(m=>({from,to,offset:m.index}));
    }
  }
  // An insertion/deletion within an established term (not a phrase rewrite).
  if(before.length!==after.length&&han.test(before)&&han.test(after)&&before.length>=4&&before.length<=12&&
     after.length>=3&&known.has(after)&&!known.has(before)&&find(after).length&&
     before.slice(0,2)===after.slice(0,2)&&before.at(-1)===after.at(-1)&&
     Math.abs(before.length-after.length)<=2&&!/[不非无未]/.test(before+after))
    return [{from:before,to:after,offset:0}];
  return [];
}

function sameContext(chars,i,seeds,length){
  // A shared “这个”, “它的” etc. is not subject-specific evidence.
  const flank=(text,pos,dir)=>{
    const value=dir<0?text.slice(Math.max(0,pos-4),pos).join('').replace(/的$/,''):text.slice(pos+length,pos+length+4).join('');
    return dir<0?value.slice(-2):value.slice(0,2);
  };
  return [-1,1].some(dir=>{
    const part=flank(chars,i,dir);
    return part.length===2&&han.test(part)&&!/[的了是在我们有个这那一它和与就把到来去也不呢么着]/.test(part)&&
      seeds.some(s=>flank(s.chars,s.start,dir)===part);
  });
}

function reconcileTerms(snap,segments,known){
  const find=evidence(snap),rules=new Map(),texts=new Map();
  for(const s of snap.materialSegments)texts.set(s.id,Array.from(s.text));
  for(const row of segments.values()){
    const chars=texts.get(row.segmentId);
    for(const edit of row.edits){
      if(edit.kind!=='术语'||!Array.isArray(edit.sourceIds)||!edit.sourceIds.length||!edit.sourceIds.every(id=>snap.referenceUsedIds.includes(id)))continue;
      const original=known.get(edit.before.toLowerCase()),replacement=known.get(edit.after.toLowerCase());
      if(original&&replacement&&original!==replacement&&original.text===edit.before&&replacement.text===edit.after){
        edit.confidence='需确认';
        edit.reason=('本课资料中两种术语都出现过，保留原文，请核对语境。'+edit.reason).slice(0,600);
        continue;
      }
      const changes=substitutions(edit,known,find);
      if(!changes.length)continue;
      const ids=[...new Set(changes.flatMap(c=>find(c.to)))];
      if(!edit.sourceIds.some(id=>find(edit.after).includes(id))){
        edit.sourceIds=ids;
        edit.confidence='需确认';
        edit.reason=('本课资料可核对术语“'+[...new Set(changes.map(c=>c.to))].join('、')+'”，请结合原句确认。'+edit.reason).slice(0,600);
      }
      for(const {from,to,offset} of changes){
        const start=edit.start+Array.from(edit.before.slice(0,offset)).length;
        if(!rules.has(from))rules.set(from,new Map());
        const choices=rules.get(from);
        if(!choices.has(to))choices.set(to,[]);
        choices.get(to).push({edit,start,chars});
      }
    }
  }
  for(const [from,choices] of rules){
    if(choices.size!==1){
      for(const seeds of choices.values())for(const s of seeds)s.edit.confidence='需确认';
      continue;
    }
    const [[to,seeds]]=choices;
    const latin=word.test(from);
    if(latin&&!(/[a-z]/.test(to)&&/[A-Z]/.test(to)))continue;
    for(const row of segments.values()){
      const chars=texts.get(row.segmentId);
      for(let i=chars.indexOf(from[0]);i>=0;i=chars.indexOf(from[0],i+1)){
        const end=i+from.length;
        if(row.edits.length>=4000||chars.slice(i,end).join('')!==from)continue;
        if(latin){
          if(word.test(chars[i-1]||'')||word.test(chars[end]||''))continue;
        }else if(from.length<5&&!sameContext(chars,i,seeds,from.length))continue;
        if(row.edits.some(e=>e.start<end&&i<e.end))continue;
        row.edits.push({start:i,end,before:from,after:to,kind:'术语',confidence:'需确认',sourceIds:find(to),
          reason:'本课其他位置有相同写法，资料中出现“'+to+'”，请核对此处含义。'});
      }
    }
  }
}
module.exports={reconcileTerms,functionBoundary};
