// Retain independently validated, complete edit objects if the provider stops
// midway through a JSON audit. Never guess or complete an unfinished edit.
function parseReply(raw,reason='invalid_json'){
 const text=raw.replace(/^\s*```(?:json)?\s*|\s*```\s*$/g,'');
 try{return JSON.parse(text);}catch{}
 // Recover a complete requested array before an unused echoed field truncates.
 // Every returned character comes from the receipt; never finish a partial row.
 const unitPrefix=/^\s*\{\s*"units"\s*:\s*\[/.exec(text);
 if(unitPrefix){
  const start=text.indexOf('[',unitPrefix.index);let depth=0,quoted=false,escaped=false;
  for(let i=start;i<text.length;i++){
   const c=text[i];if(quoted){if(escaped)escaped=false;else if(c==='\\')escaped=true;else if(c==='"')quoted=false;continue;}
   if(c==='"')quoted=true;else if(c==='[')depth++;else if(c===']'&&!--depth){
    try{const units=JSON.parse(text.slice(start,i+1));if(units.length&&units.every(u=>u&&typeof u.key==='string'&&Array.isArray(u.facts)&&Array.isArray(u.visualSourceIds)))return{units,outputIncomplete:false,responseTruncated:true,incompleteReason:reason,recoveredCompleteFields:['units'],recoveryMethod:'exact-complete-required-array',originalResponseHash:require('node:crypto').createHash('sha256').update(raw).digest('hex')};}catch{}
    break;
   }
  }
 }
 const recovered=require('./scope-json-envelope.cjs').recoverScopeEnvelope(text,reason,raw);
 if(recovered)return recovered;
 // Recover complete items from a requested top-level array, even when the
 // array is not the first key in the object. Complete objects and strings are
 // kept verbatim; an unfinished item is never completed or guessed.
 function topLevelArrayStart(value,field){
  let depth=0,quoted=false,escaped=false;
  for(let i=0;i<value.length;i++){
   const c=value[i];
   if(quoted){if(escaped)escaped=false;else if(c==='\\')escaped=true;else if(c==='"')quoted=false;continue;}
   if(c==='"'){
    if(depth===1){
     let end=i+1,esc=false;
     for(;end<value.length;end++){const d=value[end];if(esc){esc=false;continue;}if(d==='\\'){esc=true;continue;}if(d==='"')break;}
     if(end>=value.length)return -1;
     let key;
     try{key=JSON.parse(value.slice(i,end+1));}catch{return -1;}
     let next=end+1;while(/\s/.test(value[next]))next++;
     if(key===field&&value[next]===':'){next++;while(/\s/.test(value[next]))next++;if(value[next]==='[')return next;}
     i=end;continue;
    }
    quoted=true;continue;
   }
   if(c==='{')depth++;else if(c==='}')depth--;else if(c==='[')depth++;else if(c===']')depth--;
  }
  return -1;
 }
 function matchingEnd(value,start){
  const open=value[start],close=open==='{'?'}':']';let depth=0,quoted=false,escaped=false;
  for(let i=start;i<value.length;i++){
   const c=value[i];
   if(quoted){if(escaped)escaped=false;else if(c==='\\')escaped=true;else if(c==='"')quoted=false;continue;}
   if(c==='"'){quoted=true;continue;}
   if(c===open)depth++;else if(c===close&&!--depth)return i;
  }
  return -1;
 }
 function completeItems(value,start){
  const items=[];let i=start+1;
  while(i<value.length){
   const c=value[i];
   if(c===' '||c==='\n'||c==='\r'||c==='\t'||c===','){i++;continue;}
   if(c===']')break;
   if(c!=='{'&&c!=='['&&c!=='"')break;
   const end=c==='"'?(()=>{let j=i+1,esc=false;for(;j<value.length;j++){const d=value[j];if(esc)esc=false;else if(d==='\\')esc=true;else if(d==='"')return j;}return -1;})():matchingEnd(value,i);
   if(end<0)break;
   try{items.push(JSON.parse(value.slice(i,end+1)));}catch{break;}
   i=end+1;
  }
  return items;
 }
 const fields={};
 for(const field of ['edits','topics','blocks','notes','coverage','comparisons','synthesis','confusions','examQuestions','reviewPlan']){
  const start=topLevelArrayStart(text,field);
  if(start>=0)fields[field]=completeItems(text,start);
 }
 return{blocks:[],summary:[],...fields,...(fields.edits?.length?{missingBlocks:[]}:{}),outputIncomplete:true,incompleteReason:reason};
}
// Shared by production requests and small paid-test request builders.
function jsonResponseOptions(){return{response_format:{type:'json_object'}};}
// Transport instructions do not change the requested facts or the logical
// request fingerprint. Existing responses remain eligible for normal validation.
function outputEnvelopeMessages(messages,label){
 const field=/建立有出处的课堂事实/.test(label)?'units':/按证据生成详细卡片/.test(label)?'blocks':/独立反向覆盖核查/.test(label)?'cards':null;
 if(!field)return messages;
 return messages.map((m,i)=>i===0?{...m,content:m.content+'\n输出格式限制：只返回所要求的'+field+'数组及其规定字段；不要回传输入的sources、texts、spans、visuals、pageFacts或原资料全文。证据编号保留在规定的引用字段中。'}:m);
}
module.exports={parseReply,jsonResponseOptions,outputEnvelopeMessages};
