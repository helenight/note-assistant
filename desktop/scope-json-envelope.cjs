// Narrow, content-preserving recovery for completed scope-check envelopes.
// Never insert a missing token, alter a row, recover a partial row, or repair
// other response schemas. Original receipts remain immutable.
const {createHash}=require('node:crypto');
const hash=text=>createHash('sha256').update(text).digest('hex');
function checksShape(value){
 if(!value||Array.isArray(value)||Object.keys(value).length!==1||!Array.isArray(value.checks)||!value.checks.length||value.checks.length>256)return false;
 const ids=new Set();
 for(const row of value.checks){
  if(!Array.isArray(row)||row.length!==4||typeof row[0]!=='string'||!row[0]||ids.has(row[0])||!['D','O','U','V'].includes(row[1])||!Array.isArray(row[2])||row[2].some(x=>typeof x!=='string')||typeof row[3]!=='string'||!row[3])return false;
  ids.add(row[0]);
 }
 return true;
}
function recoverScopeEnvelope(text,finish,original=text){
 if(finish!=='stop'||typeof text!=='string'||text.length>131072||!/^\s*\{\s*"checks"\s*:\s*\[/.test(text))return null;
 // Locate the last string end with JSON escape semantics. Recovery is only
 // possible in a suffix containing closing brackets/braces and whitespace.
 let quoted=false,escaped=false,lastStringEnd=-1;
 for(let i=0;i<text.length;i++){
  const c=text[i];
  if(quoted){if(escaped)escaped=false;else if(c==='\\')escaped=true;else if(c==='"'){quoted=false;lastStringEnd=i+1;}}
  else if(c==='"')quoted=true;
 }
 if(quoted||lastStringEnd<0||!/^\s*[\]}][\]}\s]*$/.test(text.slice(lastStringEnd)))return null;
 const suffix=text.slice(lastStringEnd);if(suffix.replace(/\s/g,'').length>16)return null;
 const candidates=new Map();
 for(let i=lastStringEnd;i<text.length;i++){
  if(!/[\]}]/.test(text[i]))continue;
  const repaired=text.slice(0,i)+text.slice(i+1);
  try{const value=JSON.parse(repaired);if(checksShape(value)&&!candidates.has(repaired))candidates.set(repaired,{value,index:i,removed:text[i]});}catch{}
 }
 if(candidates.size!==1)return null;
 const [normalized,{value,index,removed}]=[...candidates][0];
 return{...value,_formatRecovery:{version:1,method:'single-extra-closing-token',finishReason:finish,originalHash:hash(original),normalizedHash:hash(normalized),offsetBase:'unfenced-json-utf16',removed:[{index,character:removed}],valuesUnchanged:true}};
}
module.exports={recoverScopeEnvelope};
