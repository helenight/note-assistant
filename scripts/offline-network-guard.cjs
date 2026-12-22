// Test-process guard. It is never loaded by the product. No remote request,
// including a provider SDK or public lookup, may escape an offline check.
const blocked=[];
function deny(kind,target){const value=String(target?.href||target?.hostname||target?.host||target||'unknown');blocked.push({kind,target:value});const error=new Error('OFFLINE_VALIDATION_BLOCKED '+kind+' '+value);error.code='OFFLINE_VALIDATION_BLOCKED';throw error;}
for(const protocol of ['http','https']){
 const module=require('node:'+protocol);
 for(const method of ['request','get'])module[method]=(...args)=>deny(protocol+'.'+method,args[0]);
}
const net=require('node:net');
for(const method of ['connect','createConnection'])net[method]=(...args)=>deny('net.'+method,args[0]);
globalThis.fetch=(...args)=>deny('fetch',args[0]);
globalThis.__offlineNetworkAttempts=blocked;
process.env.NOTE_ASSISTANT_OFFLINE_VALIDATION='1';

