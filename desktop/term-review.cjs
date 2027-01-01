// Evidence-backed candidates; a phonetic match is never an automatic edit.
const {pinyin}=require('pinyin-pro');
const {reconcileTerms,functionBoundary}=require('./term-consistency.cjs');
const cache=new WeakMap();
const segmenter=new Intl.Segmenter('zh',{granularity:'word'});
const sounds=text=>pinyin(text,{type:'array',toneType:'none'}).map(s=>s.replace(/^([zcs])h/,'$1'));
const key=s=>s.toLowerCase();
const latin=/^[a-z]{5,}$/i;
function nearEnglish(a,b){
  if(a.length>b.length)return nearEnglish(b,a);
  if(a===b||b.length-a.length>1)return false;
  let i=0;while(i<a.length&&a[i]===b[i])i++;
  return a.slice(i+Number(a.length===b.length))===b.slice(i+1);
}
function contextWords(text){
  const words=new Set();
  for(const [run] of text.matchAll(/[\u4e00-\u9fff]{2,}/g))
    for(let i=1;i<run.length;i++){
      const pair=run.slice(i-1,i+1);
      if(!/[的了是在我们有个这那一它和与就把到来去也不呢么着]/.test(pair))words.add(pair);
    }
  return words;
}
// 总和 is also an ordinary word. A shared keyword like 微丝 is not
// enough: require a local assembly action, not a quantity being summed.
function seedContext(chars,pos){
  const left=chars.slice(Math.max(0,pos-55),pos).join('');
  const right=chars.slice(pos+2,pos+57).join('');
  return /(?:提供|加入|形成|作为|组成|添加|产生|叫做|称为)(?:了|的|这样|这种|这个|一个|这样一个){0,3}$/.test(left)
    && /微丝|[肌机]动蛋白|低聚物|限速步骤|亚基|成核反应|快速延长/.test(left+' '+right)
    && !/长度|数值|数量|大小|质量|分数|面积|总量|之和|相加|求和|等于/.test(left.slice(-12).split(/[。，；]/).at(-1)+right.slice(0,8).split(/[。，；]/)[0]);
}
function index(snap){
  if(cache.has(snap))return cache.get(snap);
  const refs=new Map((snap.referenceEvidence||[]).map(r=>[r.id,r.text]));
  const terms=snap.lessonTerms||[],known=new Map(terms.map(t=>[key(t.text),t]));
  const phonetic=new Map(),english=[],contexts=new Map();
  for(const t of terms){
    if(!t.defined)continue;
    if(latin.test(t.text))english.push(t);
    if(!/^[\u4e00-\u9fff]{2,6}$/.test(t.text)||t.weight<4)continue;
    const k=sounds(t.text).join(' ');
    phonetic.set(k,phonetic.has(k)?null:t);
    const examples=t.sourceIds.map(id=>{
      const page=refs.get(id)||'',i=page.indexOf(t.text);
      return page.slice(Math.max(0,i-90),i+90);
    });
    contexts.set(t,contextWords(examples.join('\n')));
  }
  const matches=new Map(),spellings=new Map();
  for(const span of snap.materialSegments){
    const chars=Array.from(span.text),hits=[];
    for(let start=0;start<chars.length;){
      const chinese=/[\u4e00-\u9fff]/.test(chars[start]);
      const pattern=chinese?/[\u4e00-\u9fff]/:/[a-z0-9_]/i;
      if(!pattern.test(chars[start])){start++;continue;}
      let end=start+1;while(end<chars.length&&pattern.test(chars[end]))end++;
      const word=chars.slice(start,end).join('');
      if(!chinese){
        const lower=key(word);
        if(latin.test(word)&&word.length<=41&&!known.has(lower)){
          if(!spellings.has(lower))spellings.set(lower,english.filter(t=>nearEnglish(lower,key(t.text))));
          const options=spellings.get(lower);
          if(options.length===1&&lower.startsWith(key(options[0].text))&&!lower.endsWith('s'))
            hits.push({start,end,before:word,term:options[0]});
        }
      }else if(phonetic.size&&word.length>=2){
        const syllables=sounds(word);
        let words;
        for(let i=0;i<word.length-1;i++){
          for(let n=Math.min(6,word.length-i);n>=2;n--){
            const term=phonetic.get(syllables.slice(i,i+n).join(' '));
            if(!term)continue;
            const before=word.slice(i,i+n);
            if(known.has(before)||functionBoundary.test(before))continue;
            words??=new Map([...segmenter.segment(word)].map(s=>[s.index,s.segment.length]));
            if(!words.has(i)||i+n<word.length&&!words.has(i+n))continue;
            if(n===2&&words.get(i)!==2)continue;
            const pos=start+i,local=chars.slice(Math.max(0,pos-45),pos).join('')+' '+chars.slice(pos+n,pos+n+45).join('');
            const overlap=[...contextWords(local)].filter(w=>contexts.get(term).has(w));
            if(before==='总和'&&term.text==='种核'){
              if(!seedContext(chars,pos))continue;
            }else if(!overlap.length)continue;
            hits.push({start:pos,end:pos+n,before,term});
            i+=n-1;break;
          }
        }
      }
      start=end;
    }
    matches.set(span.id,hits);
  }
  const out={known,matches};cache.set(snap,out);return out;
}
function batchTerms(snap,parts){
  if(!snap.lessonTerms?.length)return [];
  const {matches}=index(snap),chosen=new Set();
  for(const part of parts){
    const end=part.offset+Array.from(part.text).length;
    for(const hit of matches.get(part.segmentId)||[])
      if(hit.start>=part.offset&&hit.end<=end)chosen.add(hit.term);
  }
  // In a dense batch prefer the most specific sources (fewest pages).
  const priority=[...chosen].sort((a,b)=>a.sourceIds.length-b.sourceIds.length);
  const text=parts.map(p=>p.text).join('\n').toLowerCase();
  for(const t of snap.lessonTerms){
    if(chosen.size>=32)break;
    if(t.defined&&[t.text,...t.aliases].some(a=>text.includes(key(a))))chosen.add(t);
  }
  return [...new Set([...priority,...chosen])].slice(0,32);
}
// Protect the whole expression, not just the quoted substring. A model
// can quote a complete sentence, or a phonetic hit can start mid-word.
const fixedPhrases=['意味着','生理盐水','前提条件','十二指肠','上升值','下降值','必要前提','等渗盐水','高渗盐水','摄氏度','华氏度'];
function breaksPhrase(chars,edit,known){
  if(edit.before===edit.after||!chars)return false;
  const left=chars.slice(Math.max(0,edit.start-12),edit.start).join('');
  const right=chars.slice(edit.end,edit.end+12).join('');
  const original=left+edit.before+right,changed=left+edit.after+right;
  if(edit.before.includes('种核')&&edit.after.includes('总和')&&known.has('种核')&&
    edit.before.split('种核').length>edit.after.split('种核').length)return true;
  if(edit.before.includes('总和')&&edit.after.split('种核').length>edit.before.split('种核').length){
    for(const match of edit.before.matchAll(/总和/g)){
      const at=edit.start+Array.from(edit.before.slice(0,match.index)).length;
      if(!seedContext(chars,at))return true;
    }
    edit.confidence='需确认';
  }
  if(/长到(?:你|我|他|她|它|自己|别人|\d)/.test(original)&&changed.includes('肠道')&&!changed.includes('长到'))return true;
  if(fixedPhrases.some(w=>original.split(w).length>changed.split(w).length))return true;
  // Avoid cutting out a short homophone from a longer known term.
  if(!/^[\u4e00-\u9fff]{2,4}$/.test(edit.before))return false;
  for(let l=0;l<=Math.min(6,left.length);l++)for(let r=0;r<=Math.min(6,right.length);r++){
    if(!l&&!r)continue;
    const a=left.slice(left.length-l),b=right.slice(0,r);
    if(known.has(a+edit.before+b)&&!known.has(a+edit.after+b))return true;
  }
  return false;
}
function reviewTerminology(snap,segments){
  const texts=new Map(snap.materialSegments.map(span=>[span.id,Array.from(span.text)]));
  const protect=(row,known)=>{row.edits=row.edits.filter(e=>!breaksPhrase(texts.get(row.segmentId),e,known));};
  const glossary=new Set((snap.lessonTerms||[]).map(t=>key(t.text)));
  for(const row of segments.values())protect(row,glossary);
  if(!snap.referenceUsedIds?.length||!snap.referenceEvidence?.length)return;
  const {known,matches}=index(snap);
  const allowed=new Set(snap.referenceUsedIds);
  const proposed=new Map();
  for(const row of segments.values())for(const edit of row.edits){
    const from=key(edit.before),to=key(edit.after);
    // Do not let an edit teach the next batch a misspelling of a known term.
    if(known.has(from)&&!known.has(to)&&latin.test(from)&&latin.test(to)&&nearEnglish(from,to)){
      Object.assign(edit,{kind:'待确认',confidence:'需确认',after:edit.before,
        reason:'原文与本课术语一致，模型建议的拼写没有资料支持，保留原文，请核对。'});
    }
    if(edit.kind!=='术语'||!known.has(to)||from===to)continue;
    if(!proposed.has(from))proposed.set(from,new Set());
    proposed.get(from).add(to);
  }
  reconcileTerms(snap,segments,known);
  for(const row of segments.values()){
    const candidates=matches.get(row.segmentId)||[];
    for(const edit of row.edits){
      if(proposed.get(key(edit.before))?.size>1){
        edit.confidence='需确认';
        edit.reason=('本课同一写法有不同术语建议，请结合本句核对。'+edit.reason).slice(0,600);
      }
    }
    for(const {before,start,end,term} of candidates){
      const sourceIds=term.sourceIds.filter(id=>allowed.has(id));
      if(!sourceIds.length||row.edits.length>=4000)continue;
      const overlaps=row.edits.filter(e=>e.start<end&&e.end>start);
      const seed=before==='总和'&&term.text==='种核';
      // A model can already say 种核 while also deleting digits in a wider
      // quote. Keep only the term actionable, leaving the rewrite in the note.
      if(overlaps.some(e=>seed?e.before===before&&e.after===term.text:
        [term.text,...term.aliases].some(t=>key(e.after).includes(key(t))&&!key(e.after).includes(key(before))))){
        for(const edit of overlaps)edit.confidence='需确认';
        continue;
      }
      // Never overwrite an independent correction or discard a missing-result warning.
      if(overlaps.some(e=>e.kind==='符号公式'||/未完整返回|格式不完整|未应用这些建议/.test(e.reason)))continue;
      let alternative='';
      if(overlaps.length){
        for(const edit of overlaps){
          edit.confidence='需确认';
          edit.reason=('请核对“'+before+'”与本课术语“'+term.text+'”。'+edit.reason).slice(0,600);
        }
        if(overlaps.length!==1||overlaps[0].start>start||overlaps[0].end<end)continue;
        const old=overlaps[0];
        if(old.kind==='术语'&&old.after!==old.before&&known.has(key(old.after)))continue;
        // Keep an independent spelling/punctuation fix at its own anchor.
        // If a wider rewrite deleted the suspect word, preserve that idea
        // only as a note, never as an automatic deletion.
        if(old.before!==old.after){
          if(!seed&&old.after.includes(before)&&old.before.indexOf(before)===old.before.lastIndexOf(before)&&
             old.after.indexOf(before)===old.after.lastIndexOf(before)){
            const replacement=old.after.replace(before,()=>term.text);
            if(Array.from(replacement).length<=200){
              Object.assign(old,{kind:'术语',after:replacement,sourceIds:[...new Set([...(Array.isArray(old.sourceIds)?old.sourceIds:[]),...sourceIds])]});
              continue;
            }
          }
          alternative=' 原有整句建议另供参考：“'+old.before+'”→“'+old.after+'”。';
        }
        row.edits.splice(row.edits.indexOf(old),1);
      }
      row.edits.push({start,end,before,after:term.text,kind:'术语',confidence:'需确认',sourceIds,
        reason:('本课资料出现“'+term.text+'”，与此处读音或拼写接近，请结合本句或录音核对。'+alternative).slice(0,600)});
    }
    protect(row,known);
    row.edits.sort((a,b)=>a.start-b.start);
  }
}
module.exports={batchTerms,reviewTerminology};
