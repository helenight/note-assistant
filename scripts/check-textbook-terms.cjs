// Compare the Latin names / abbreviations used in existing cards with the
// textbook's bilingual index. Read-only: reports only, never edits cards.
const fs=require('fs');
const terms=require('../verification/term-tables/动物生理学.json');

function textOf(node){
 if(typeof node==='string')return node;
 if(Array.isArray(node))return node.map(textOf).join(' ');
 if(node&&typeof node==='object'){
  if(node.type==='text'&&typeof node.text==='string')return node.text;
  return Object.entries(node).filter(([key])=>!['attrs','marks','type'].includes(key)).map(([,value])=>textOf(value)).join(' ');
 }
 return '';
}
function latin(text){
 return (text.match(/[A-Za-z][A-Za-z0-9'-]{2,}/g)||[]).map(value=>value.replace(/[-.,]+$/,''));
}
function normalise(value){return value.toLowerCase().replace(/[\s,，-]/g,'');}

const index=new Map();
for(const term of terms.terms){
 index.set(normalise(term.term),term);
 for(const alias of term.term.split(','))index.set(normalise(alias),term);
}
const cards=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
const perLesson=new Map();
for(const card of cards){
 if(card.archived||card.course!=='动物生理学')continue;
 if(!perLesson.has(card.lesson))perLesson.set(card.lesson,{cards:0,terms:new Set()});
 const entry=perLesson.get(card.lesson);
 entry.cards++;
 for(const value of latin(textOf(card.doc)))entry.terms.add(value);
}
const rows=[];
for(const [lesson,entry] of perLesson){
 const found=[],missing=[];
 for(const term of entry.terms){
  if(index.has(normalise(term)))found.push(term);else missing.push(term);
 }
 rows.push({lesson,cards:entry.cards,terms:entry.terms.size,found:found.length,missing:missing.sort()});
}
const total=rows.reduce((sum,row)=>({terms:sum.terms+row.terms,found:sum.found+row.found}),{terms:0,found:0});
console.log(JSON.stringify({table:{file:'verification/term-tables/动物生理学.json',count:terms.terms.length},rows,total},null,1));
