'use strict';
const key=s=>s.normalize('NFKC').replace(/\s+/g,'').toLowerCase();
const han=/\p{Script=Han}/u;
const latin=/^[A-Za-zα-ωΑ-Ω][A-Za-zα-ωΑ-Ω0-9 /‐–+-]{0,65}$/u;
const escape=s=>s.replace(/[.*+?^$\x7b()|[\]\\]/g,'\\$&');

// Only exact bilingual pairs, never proximity alone. Keep all candidates at
// the winning authority level so a collision cannot depend on card order.
function bilingual(blocks,sources,tables=[]){
 const reverse=new Map(), forward=new Map();
 const bare=new Set(blocks.flatMap(b=>(b.terms||[]).filter(t=>!han.test(t.term)).map(t=>key(t.term))));
 const known=new Set(blocks.flatMap(b=>(b.terms||[]).map(t=>t.term).filter(t=>han.test(t))));
 function add(map,id,value,rank){
   const current=map.get(id);
   if(!current||current.rank<rank)map.set(id,{rank,values:new Set([value])});
   else if(current.rank===rank)current.values.add(value);
 }
 function pair(zh,en,rank){
   if(!zh||!han.test(zh)||zh.length>32||!latin.test(en.normalize('NFKC'))||/[\n|*<>$]/.test(zh))return;
   add(reverse,key(en),zh,rank);
   add(forward,key(zh),en,rank);
 }
 const unique=(map,id)=>{const v=map.get(id)?.values;return v?.size===1?[...v][0]:null;};
 for(const table of tables)for(const t of table.terms||[])if(typeof t.zh==='string'&&typeof t.term==='string')pair(t.zh.trim(),t.term.trim(),1);
 const patterns=[];
 for(const b of blocks)for(const t of b.terms||[]){
   if(!han.test(t.term))continue;
   for(const en of (t.meaning||'').split(/[,，;；、]/).map(s=>s.trim()).filter(Boolean)){
     if(bare.has(key(en)))patterns.push([t.term,en,new RegExp(escape(key(t.term))+'(?:\\(|:)?'+escape(key(en))+'(?![a-z0-9-])','u')]);
   }
 }
 for(const s of sources){
   if(!s.text||s.usage?.terms===false)continue;
   const text=s.text.normalize('NFKC').replace(/[ \t]/g,'');
   const rank=s.contentAuthority==='textbook'?4:s.contentAuthority==='courseware'?3:2;
   const normalized=key(text);
   for(const [zh,en,re] of patterns)if(re.test(normalized))pair(zh,en,rank);
   for(const m of text.matchAll(/([\p{Script=Han}A-Za-zα-ω0-9,-]{2,42})\(([A-Za-zα-ωΑ-Ω][A-Za-zα-ωΑ-Ω0-9/‐–+-]{0,50})\)/gu)){
     const en=m[2];
     if(!bare.has(key(en))&&!known.has(m[1]))continue;
     let zh=m[1].split(/(?:称为|叫做|形成了|称作|例如|包括|形成(?=肌球蛋白)|以及|的|和|与|及|或|为|是|、|由|如|上)/).at(-1);
     const chemical=m[1].match(/\d+(?:,\d+)+-[\p{Script=Han}]+$/u);
     if(chemical)zh=chemical[0];
     if(!zh||zh.length<2||zh.length>18||/[,，]|可以|结合在|调控|存在|作用于|包含|促进|通过|具有|导致|处理|细胞内|另外|能够|这个/.test(zh)&&!chemical)continue;
     if(!known.has(zh)&&!chemical&&!/^(?:[\p{Script=Han}α-ω-]{2,10}(?:蛋白[A-Z]?|头部|受体|酶|酸|体|丝|素|腺苷))$/u.test(zh))continue;
     pair(zh,en,rank);
   }
 }
 // Standard biochemical nomenclature, only for terms actually indexed.
 if(blocks.some(b=>/肌动蛋白|肌钙蛋白|肌球蛋白/.test(b.text))){
   for(const [en,zh] of Object.entries({ATP:'三磷酸腺苷',ADP:'二磷酸腺苷','ATP-G-actin':'ATP结合型球状肌动蛋白','ADP-G-actin':'ADP结合型球状肌动蛋白','Tn-C':'肌钙蛋白C','Tn-T':'肌钙蛋白T','Tn-I':'肌钙蛋白I'}))pair(zh,en,0);
 }
 let completed=0;
 const missing=[];
 for(const b of blocks){
   const out=new Map();
   for(const t of b.terms||[]){
     let {term,meaning=''}=t;
     if(!han.test(term)){
       const zh=unique(reverse,key(term));
       if(zh){meaning=term;term=zh;completed++;}
       else missing.push({key:b.key,term});
     }else if(!meaning)meaning=unique(forward,key(term))||'';
     if(!out.get(key(term))?.meaning)out.set(key(term),{term,meaning});
   }
   b.terms=[...out.values()];
   const prefix=b.core&&b.text.startsWith(b.core+'\n\n')?b.core+'\n\n':'';
   let body=b.text.slice(prefix.length);
   const mentions=b.terms.slice();
   // A compact index can end partway through an enumerated family. Keep
   // the parallel labels in the same sentence consistent without adding rows.
   if(b.terms.some(t=>/^Tn-[CTI]$/.test(t.meaning))){
     for(const meaning of ['Tn-C','Tn-T','Tn-I']){
       const term=unique(reverse,key(meaning));
       if(term&&!mentions.some(t=>t.meaning===meaning))mentions.push({term,meaning});
     }
   }
   for(const {term,meaning} of mentions){
     if(!meaning||!han.test(term))continue;
     const en=meaning.split(/[,，]/)[0].trim();
     if(!latin.test(en.normalize('NFKC'))||unique(reverse,key(en))!==term)continue;
     const re=new RegExp('(?<![A-Za-z0-9_/-])'+escape(en)+'(?![A-Za-z0-9_/-])','gu');
     for(const m of body.matchAll(re)){
       const left=body.slice(0,m.index);
       if(left.split('$').length%2===0||left.split('\x60').length%2===0)continue;
       if(/[（(]\s*$/.test(left)||left.endsWith(term)||left.includes(term))break;
       body=left+term+'（'+en+'）'+body.slice(m.index+en.length);
       break;
     }
   }
   b.text=prefix+body;
 }
 return {completed,missing};
}
module.exports={bilingual};
