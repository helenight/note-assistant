// Conservative sharing: identical grounded assertions may share a query, but
// every card still gets its own evidence-bound verdict and atomic correction.
const normalize=value=>String(value||'').normalize('NFKC').replace(/\s+/g,' ').trim().toLowerCase();
function groupCandidates(candidates){
 const groups=new Map();
 for(const item of candidates){
  const scope=(item.sources||[]).filter(s=>s.role==='lecture').map(s=>[s.id,s.text]).sort((a,b)=>a[0].localeCompare(b[0]));
  const key=JSON.stringify([normalize(item.quote),item.issueType,scope]);
  const group=groups.get(key);if(group)group.members.push(item);else groups.set(key,{...item,members:[item]});
 }
 return[...groups.values()];
}
function judgmentPayload(group){
 const pages=[...new Map(group.flatMap(e=>e.pages).map(p=>[p.id,p])).values()];
 return{items:group.map(({q,pages})=>({cardKey:q.cardKey,quote:q.quote,classroom:q.context,pageIds:pages.map(p=>p.id)})),pages};
}
function relevantPages(pages,query,options={}){
 if(options.version>=4)return pages.filter(p=>require('./scientific-query.cjs').identityMatches(p,query,options));
 const terms=[...new Set((query.toLowerCase().match(/[a-z][a-z0-9-]{2,}/g)||[]))];
 if(!terms.length)return pages;
 // No overlap is a retrieval miss, not positive proof. Partial matches still
 // require the independent property/identity judgment and quoted web evidence.
 return pages.filter(p=>{const text=(p.title+' '+p.text).toLowerCase();return terms.some(t=>text.includes(t));});
}
module.exports={groupCandidates,judgmentPayload,relevantPages};

