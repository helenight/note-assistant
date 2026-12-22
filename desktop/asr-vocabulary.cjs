// Free per-request hotwords for the speech model. Terms come from course
// glossaries (textbook index / courseware) and only bias recognition; they can
// never add content to a transcript.
const MAX_TERMS=2000;
const MAX_LENGTH=40;
const WEIGHT=4;

function clean(value){
 return String(value||'').replace(/\s+/g,' ').trim().replace(/^[-–—·,，.、]+|[-–—·,，.、]+$/g,'');
}
function aliases(term){
 // "sarcoplasmic reticulum, SR" names the same thing twice; both help.
 return String(term||'').split(/[,，;；]/).map(clean).filter(Boolean);
}
function collect(sources,courseText=''){
 const seen=new Map();
 const body=String(courseText||'').replace(/\s+/g,'');
 const appears=text=>!body||body.includes(text.replace(/\s+/g,''));
 // Terms the courseware actually contains come first: they are what this
 // lecture is likely to say. Textbook-only terms fill the remaining room.
 // Chinese ranks above English because the transcript is Chinese.
 const passes=[
  ['zh-course',row=>[row?.zh],true],
  ['zh-all',row=>[row?.zh],false],
  ['latin-course',row=>aliases(row?.term),true],
  ['latin-all',row=>aliases(row?.term),false]
 ];
 for(const [kind,pick,onlyCourse] of passes){
  for(const source of sources||[]){
   const rows=Array.isArray(source)?source:(Array.isArray(source?.terms)?source.terms:[]);
   for(const row of rows){
    const values=typeof row==='string'?[row]:pick(row);
    const chinese=kind.startsWith('zh');
    for(const value of values){
     const text=clean(value);
     if(text.length<2||text.length>MAX_LENGTH)continue;
     if(/^[A-Za-z]-?$/.test(text))continue;
     if(chinese&&!/[一-鿿]/.test(text))continue;
     if(!chinese&&chineseText(text))continue;
     if(onlyCourse&&!appears(text))continue;
     const key=/[一-鿿]/.test(text)?text:text.toLowerCase();
     if(!seen.has(key))seen.set(key,{text,weight:WEIGHT});
     if(seen.size>=MAX_TERMS)return [...seen.values()];
    }
   }
  }
 }
 return [...seen.values()];
}
function chineseText(value){return /[一-鿿]/.test(value);}
function build(sources,options={}){
 const terms=collect(sources,options.courseText);
 return {version:2,limit:MAX_TERMS,weight:WEIGHT,count:terms.length,terms,vocabulary:Object.fromEntries(terms.map(item=>[item.text,item.weight]))};
}
module.exports={MAX_TERMS,WEIGHT,clean,aliases,collect,build};
