// Course glossary from courseware / reference pages. It is used only to
// normalise spoken or mis-transcribed names; it never widens the taught scope.
const {latinTerms}=require('./term-guard.cjs');
const version=1;
const MAX_TERMS=120;
const MAX_PROMPT_TERMS=60;

function collect(snap){
 const seen=new Map();
 for(const source of snap.evidence||[]){
  if(!source||typeof source.text!=='string'||source.role==='lecture')continue;
  if(!['pdf','slides'].includes(source.kind)&&source.role!=='courseware'&&source.role!=='reference')continue;
  for(const raw of latinTerms(source.text)){
   const term=raw.replace(/[-,.]+$/,'');
   const key=term.toLowerCase();
   if(!seen.has(key))seen.set(key,{term,sourceId:source.id,location:source.location||''});
  }
 }
 return [...seen.values()].slice(0,MAX_TERMS);
}
function table(snap){
 const terms=collect(snap);
 return {version,terms,glossary:terms.map(item=>item.term).slice(0,MAX_PROMPT_TERMS)};
}
function supported(terms){
 return new Set(terms.map(item=>item.term.toLowerCase()));
}
function promptText(terms){
 return terms.glossary.length?'本课课件出现的术语（只用于校正转写同音词或缩写，不能据此补写课件上未被讲到的内容）：'+terms.glossary.join('、'):'';
}
module.exports={version,MAX_TERMS,MAX_PROMPT_TERMS,collect,table,supported,promptText};
