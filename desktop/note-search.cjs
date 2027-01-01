'use strict';
const {createHash}=require('node:crypto');
const {plainText}=require('./public-science.cjs');

// A descriptor is the only data that may cross the public-search boundary.
const generic=/^(?:typical|cytoplasmic|cellular|normal|usually|human|number|count|protein|function|direction|structure|of|the|in|and|or|is|are)$/;
const answer=/^(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)$/;
function descriptor(item){
 const structured=!!item?.entity;
 const raw=structured?[item.entity,item.property]:[item?.query];
 if(raw.some(v=>typeof v!=='string'||v.length>95||!/^[a-zA-Z0-9 -]+$/.test(v)||/\d{4}|https?|www|password|username|secret|token|email|private|address|sk-|api-key|university|student|teacher|lecture|file|school|patient/i.test(v)))return null;
 const split=s=>s.toLowerCase().trim().split(/\s+/).filter(t=>!generic.test(t)&&!answer.test(t));
 const terms=split(raw[0]);
 const entity=structured?terms:[terms.shift()];
 const properties=[...new Set(structured?split(raw[1]):terms)].filter(p=>!entity.includes(p));
 if(!entity.length||entity.length>3||!properties.length||[...entity,...properties].some(t=>!/^[a-z][a-z0-9-]{1,24}$/.test(t)))return null;
 const property=properties.slice(0,4),query=[...entity,...property].join(' ');
 return query.length>85?null:{query,entity:entity.join(' '),property};
}
function phrase(word){
 const pattern=word.split(' ').map(s=>{
   // Greek spelling and a space before a subunit number vary across
   // abstracts. Require the same number and the complete entity.
   const m=s.match(/^(alpha|beta|gamma|delta)-?(\d+)$/);
   if(m)return '(?:'+m[1]+'|'+({alpha:'α',beta:'β',gamma:'γ',delta:'δ'})[m[1]]+')[ -]?'+m[2];
   return s.length>4?s.replace(/s$/,'')+'s?':s;
 }).join('[ -]+');
 return new RegExp('(?:^|[^a-z0-9-])'+pattern+'(?![a-z0-9-])','i');
}
function relevant(text,d){
 return phrase(d.entity).test(text)&&d.property.some(t=>phrase(t).test(text.replace(/(\d)-(?=[a-z])/gi,'$1 ')));
}
function contextFor(text,excerpt,d){
 if(!phrase(d.entity).test(excerpt)||!text.includes(excerpt))return null;
 if(new RegExp(d.entity+'\\s+(?:super\\s*)?family\\b','i').test(excerpt))return null;
 if(relevant(excerpt,d))return excerpt;
 // Only extend within a short abstract where another complete sentence
 // independently names the same subject together with the requested property.
 if(text.length>750)return null;
 for(const {segment} of new Intl.Segmenter('en',{granularity:'sentence'}).segment(text)){
   if(relevant(segment,d))return text;
 }
 return null;
}
function selectPassage(text,d){
 const parts=[...new Intl.Segmenter('en',{granularity:'sentence'}).segment(text)].map(p=>p.segment);
 const rank=s=>d.property.filter(p=>phrase(p).test(s)).length*3+(phrase(d.entity).test(s)?5:0)
   +(/\b(?:\d+|[a-z]+teen)\b/i.test(s)?2:0)+(/\b(?:typically|usually|most|generally|canonical|normally|consist|composed)\b/i.test(s)?3:0);
 const best=parts.map((s,i)=>({i,score:rank(s)})).sort((a,b)=>b.score-a.score)[0];
 if(!best)return null;
 let start=best.i,end=start+1;
 if(parts[start].length>2000)return null;
 while(start||end<parts.length){
   const next=start?start-1:start,tail=start?end:end+1;
   if(parts.slice(next,tail).join('').length>2000)break;
   start=next;end=tail;
 }
 const passage=parts.slice(start,end).join('').trim();
 return relevant(passage,d)?{text:passage,score:best.score+rank(passage)}:null;
}
async function search(query,fetchImpl=fetch,description){
 const d=description?descriptor({entity:description.entity,property:description.property.join(' ')}):descriptor({query});
 if(!d||d.query!==query)return [];
 const term=t=>t.length>4&&!t.includes(' ')&&!t.includes('-')?t.replace(/s$/,'')+'*':'"'+t+'"';
 const filters=d.property.map(t=>'TITLE_ABS:'+term(t));
 const pool=new Map();
 const signal=AbortSignal.timeout(15000);
 const expressions=['TITLE_ABS:'+term(d.entity)+' AND ('+filters.join(' AND ')+')'];
 if(filters.length>1)expressions.push('TITLE:'+term(d.entity)+' AND ('+d.property.map(t=>'TITLE:'+term(t)).join(' OR ')+')');
 for(const clause of expressions){
   const expression='SRC:MED AND HAS_ABSTRACT:Y AND '+clause;
   const url='https://www.ebi.ac.uk/europepmc/webservices/rest/search?query='+encodeURIComponent(expression)+'&format=json&pageSize=25&resultType=core';
   const response=await fetchImpl(url,{method:'GET',redirect:'error',credentials:'omit',headers:{Accept:'application/json'},signal});
   if(!response.ok||Number(response.headers.get('content-length'))>2000000)break;
   const body=await response.text();if(body.length>2000000)break;
   const records=JSON.parse(body).resultList?.result;
   for(const r of Array.isArray(records)?records:[]){
     if(r.source!=='MED'||!/^\d+$/.test(r.id)||!r.abstractText||pool.has(r.id))continue;
     const abstract=plainText(r.abstractText),passage=selectPassage(abstract,d);
     if(!passage)continue;
     const title=plainText(r.title||'');
     const direct=relevant(title,d);
     pool.set(r.id,{...passage,direct,year:Number(r.pubYear)||0,score:passage.score+(direct?10:phrase(d.entity).test(title)?2:0),title,
       url:'https://pubmed.ncbi.nlm.nih.gov/'+r.id+'/',contentHash:createHash('sha256').update(abstract).digest('hex')});
   }
   if(pool.size>=2&&[...pool.values()].sort((a,b)=>b.score-a.score).slice(0,2).some(r=>r.direct))break;
 }
 const ranked=[...pool.values()].sort((a,b)=>b.score-a.score);
 // Diversify when both top hits are historical and a recent paper
 // explicitly names both the entity and property in its title.
 const recent=ranked.filter(r=>r.direct).sort((a,b)=>b.year-a.year)[0];
 if(recent&&ranked.length>2&&recent.year>Math.max(ranked[0].year,ranked[1].year)+10)return [ranked[0],recent];
 return ranked.slice(0,2);
}
module.exports={descriptor,relevant,search,contextFor};
