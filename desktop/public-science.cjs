// Public scholarly pages only. This reader never receives the cloud API key,
// cookies, lesson text, or a private file path.
const {createHash}=require('node:crypto');
const authorities=['ncbi.nlm.nih.gov','rcsb.org','uniprot.org','ebi.ac.uk','pnas.org','nature.com','science.org','sciencedirect.com','cell.com','journals.physiology.org','rupress.org','elifesciences.org','plos.org','biologists.com','onlinelibrary.wiley.com','link.springer.com'];
const searchSites=['ncbi.nlm.nih.gov','rcsb.org','uniprot.org','pnas.org','journals.physiology.org'];
function trustedUrl(value){try{const u=new URL(value);if(u.protocol!=='https:'||u.username||u.password||u.port||!authorities.some(h=>u.hostname===h||u.hostname.endsWith('.'+h)))return null;u.hash='';return u.href;}catch{return null;}}
function retrievalUrl(value){const u=new URL(value),pmc=u.hostname==='pmc.ncbi.nlm.nih.gov'&&u.pathname.match(/^\/articles\/PMC(\d+)\/?$/),pubmed=u.hostname==='pubmed.ncbi.nlm.nih.gov'&&u.pathname.match(/^\/(\d+)\/?$/);if(pmc||pubmed)return'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db='+(pmc?'pmc':'pubmed')+'&id='+(pmc||pubmed)[1]+'&retmode=xml';return value;}
function plainText(html){const named={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' ',minus:'−',alpha:'α',beta:'β',gamma:'γ',sup2:'²',sup3:'³'};return html.replace(/<(script|style|noscript|svg)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,' ').replace(/<!--[^]*?-->/g,' ').replace(/<[^>]*>/g,' ').replace(/&#x([\da-f]+);/gi,(_,n)=>{const v=parseInt(n,16);return v<=0x10ffff?String.fromCodePoint(v):' ';}).replace(/&#(\d+);/g,(_,n)=>+n<=0x10ffff?String.fromCodePoint(+n):' ').replace(/&([a-z]+);/gi,(m,n)=>named[n]??m).replace(/\s+/g,' ').trim();}
function excerpts(text,query){if(text.length<=14000)return text;const words=query.toLowerCase().match(/[a-z][a-z0-9-]{2,}|[\u4e00-\u9fff]{2,}/g)||[],chunks=[];for(let at=0;at<text.length;at+=1800){const value=text.slice(Math.max(0,at-200),at+2400),lower=value.toLowerCase();chunks.push({at,text:value,score:words.reduce((n,w)=>n+(lower.includes(w)?1:0),0)});}return chunks.sort((a,b)=>b.score-a.score||a.at-b.at).slice(0,5).sort((a,b)=>a.at-b.at).map(v=>v.text).join('\n[…]\n');}
function queryTerms(query){return [...new Map((query.match(/[a-zA-Z0-9+-]+|[\u4e00-\u9fff]+/g)||[]).map(term=>[term.toLowerCase(),term])).values()];}
function hits(text,terms){const lower=text.toLowerCase();return terms.map((term,index)=>lower.includes(term.toLowerCase())?index:-1).filter(index=>index>=0);}
function termWeight(index,count){return index===0?4:index>=count-2?3:1;}
function propertyExcerpts(text,query){
 if(text.length<=14000)return text;
 const terms=queryTerms(query),sentences=[];
 // Keep complete original sentences and immediate qualifications. Arbitrary
 // character windows can drop a negation or cut the very property being checked.
 for(const part of new Intl.Segmenter('en',{granularity:'sentence'}).segment(text))sentences.push({start:part.index,end:part.index+part.segment.length});
 const candidates=[],seen=new Set();
 for(let index=0;index<sentences.length;index++){
  const sentence=sentences[index],ownHits=hits(text.slice(sentence.start,sentence.end),terms);
  if(!ownHits.length||sentence.end-sentence.start>14000)continue;
  let start=sentence.start,end=sentence.end;
  if(index&&end-sentences[index-1].start<=2800)start=sentences[index-1].start;
  if(index+1<sentences.length&&sentences[index+1].end-start<=2800)end=sentences[index+1].end;
  const value=text.slice(start,end).trim();if(seen.has(value))continue;seen.add(value);
  const found=hits(value,terms),weight=found.reduce((sum,i)=>sum+termWeight(i,terms.length),0);
  candidates.push({start,end,hits:found,weight});
 }
 function merge(windows){const out=[];for(const range of windows.slice().sort((a,b)=>a.start-b.start)){const last=out.at(-1);if(last&&range.start<=last.end)last.end=Math.max(last.end,range.end);else out.push({start:range.start,end:range.end});}return out;}
 function render(windows){return merge(windows).map(span=>text.slice(span.start,span.end).trim()).join('\n[…]\n');}
 const selected=[],covered=new Set(),bestWeight=candidates.reduce((best,item)=>Math.max(best,item.weight),0);
 for(let count=0;count<5;count++){
  const ranked=candidates.map(item=>({...item,gain:item.hits.filter(i=>!covered.has(i)).reduce((sum,i)=>sum+termWeight(i,terms.length),0)}))
   .filter(item=>(item.gain>0||item.weight>=bestWeight/2)&&!selected.some(range=>range.start<=item.start&&range.end>=item.end))
   .sort((a,b)=>(b.gain*4+b.weight)-(a.gain*4+a.weight)||a.start-b.start);
  const next=ranked.find(item=>render([...selected,item]).length<=14000);if(!next)break;
  selected.push(next);for(const index of next.hits)covered.add(index);
 }
 // With no query match, retain a bounded, complete introduction for relevance
 // checking; never turn an oversized unsplit sentence into a partial quote.
 if(!selected.length){const end=sentences.filter(part=>part.end<=14000).at(-1)?.end;return end?text.slice(0,end).trim():'';}
 return render(selected);
}
async function scholarlySearch(query,fetchImpl,options={}){
 if(!query||query.length>120)return[];
 if(options.version>=4)return scholarlySearchV4(query,fetchImpl,options);
 const terms=query.match(/[a-zA-Z0-9+-]+|[\u4e00-\u9fff]+/g)||[],focused='TITLE_ABS:('+terms.join(' ')+') AND SRC:MED';
 const url='https://www.ebi.ac.uk/europepmc/webservices/rest/search?query='+encodeURIComponent(focused)+'&format=json&pageSize=8&resultType=lite';
 const signal=AbortSignal.timeout(12000);
 const search=async endpoint=>{const response=await fetchImpl(endpoint,{method:'GET',redirect:'error',headers:{Accept:'application/json'},signal});if(!response.ok||Number(response.headers.get('content-length'))>100000)return[];const text=await response.text();if(text.length>100000)return[];const data=JSON.parse(text);return Array.isArray(data.resultList?.result)?data.resultList.result:[];};
 const propertyTerms=queryTerms(query),shortTerms=options.version>=2?[...new Set([propertyTerms[0],...propertyTerms.slice(-2)])]:terms.slice(0,3);
 let endpoint=url,records=await search(endpoint);if(!records.length&&terms.length>3){endpoint='https://www.ebi.ac.uk/europepmc/webservices/rest/search?query='+encodeURIComponent('TITLE_ABS:('+shortTerms.join(' ')+') AND SRC:MED')+'&format=json&pageSize=8&resultType=lite';records=await search(endpoint);}
 // Over-specific conjunctions can return no records. Relax only the property
 // terms once, retaining the exact queried entity (including isoform number).
 // Search hits are still just candidates; the independent quotation check
 // must establish the actual property before any correction can be applied.
 if(!records.length&&options.version>=3&&propertyTerms.length>1){endpoint='https://www.ebi.ac.uk/europepmc/webservices/rest/search?query='+encodeURIComponent('TITLE_ABS:('+propertyTerms[0]+') AND SRC:MED')+'&format=json&pageSize=8&resultType=lite';records=await search(endpoint);}
 const score=title=>options.version>=2?hits(title,propertyTerms).reduce((sum,index)=>sum+termWeight(index,propertyTerms.length),0):terms.reduce((sum,t,n)=>sum+(title.toLowerCase().includes(t.toLowerCase())?(n===0?4:1):0),0);
 return records.filter(r=>r.source==='MED'&&/^\d+$/.test(r.id)&&typeof r.title==='string').map((r,index)=>({r,index,score:score(r.title)})).sort((a,b)=>b.score-a.score||a.index-b.index).slice(0,2).map(x=>x.r).map((r,index)=>({id:'scholar-'+createHash('sha256').update(query).digest('hex').slice(0,12)+'-'+(index+1),title:r.title,url:r.pmcid&&/^PMC\d+$/.test(r.pmcid)?'https://pmc.ncbi.nlm.nih.gov/articles/'+r.pmcid+'/':'https://pubmed.ncbi.nlm.nih.gov/'+r.id+'/',searchProvider:'Europe PMC',searchQuery:query,searchEndpoint:endpoint,recordId:r.id}));
}
async function scholarlySearchV4(query,fetchImpl,options){
 const {searchQueries}=require('./scientific-query.cjs'),terms=queryTerms(query),all=new Map();
 for(const expression of searchQueries(query,options)){
  const endpoint='https://www.ebi.ac.uk/europepmc/webservices/rest/search?query='+encodeURIComponent(expression)+'&format=json&pageSize=8&resultType=lite';
  const response=await fetchImpl(endpoint,{method:'GET',redirect:'error',headers:{Accept:'application/json'},signal:AbortSignal.timeout(12000)});
  if(!response.ok||Number(response.headers.get('content-length'))>100000)continue;
  const text=await response.text();if(text.length>100000)continue;let records;try{records=JSON.parse(text).resultList?.result;}catch{continue;}
  for(const r of Array.isArray(records)?records:[])if(r.source==='MED'&&/^\d+$/.test(r.id)&&typeof r.title==='string'&&!all.has(r.id))all.set(r.id,{r,endpoint,score:hits(r.title,terms).reduce((n,i)=>n+termWeight(i,terms.length),0)});
  // Multiple descriptors may bring the same recent acronym-collision papers.
  // Collect a bounded candidate pool before selecting readable source pages.
  if(all.size>=8)break;
 }
 return[...all.values()].sort((a,b)=>b.score-a.score).slice(0,4).map(({r,endpoint},i)=>({id:'scholar-'+createHash('sha256').update(query).digest('hex').slice(0,12)+'-'+(i+1),title:r.title,url:r.pmcid&&/^PMC\d+$/.test(r.pmcid)?'https://pmc.ncbi.nlm.nih.gov/articles/'+r.pmcid+'/':'https://pubmed.ncbi.nlm.nih.gov/'+r.id+'/',searchProvider:'Europe PMC',searchQuery:query,searchEndpoint:endpoint,recordId:r.id}));
}
function createPublicReader(fetchImpl=fetch){return async function readPublic(sources,query='',options={}){
 const fallback=!sources.length;if(fallback)sources=await scholarlySearch(query,fetchImpl,options).catch(()=>[]);
 const results=await Promise.allSettled(sources.slice(0,options.version>=4?4:2).map(async source=>{const original=trustedUrl(source.url);if(!original)return null;let url=retrievalUrl(original);const signal=AbortSignal.timeout(15000);for(let redirects=0;redirects<=2;redirects++){
  const response=await fetchImpl(url,{method:'GET',redirect:'manual',headers:{Accept:'text/html,application/xhtml+xml,text/plain,application/xml,text/xml'},signal});
  if([301,302,303,307,308].includes(response.status)){const location=response.headers.get('location');url=location&&trustedUrl(new URL(location,url).href);if(!url)return null;continue;}
  if(!response.ok||!/(?:text\/html|application\/xhtml\+xml|text\/plain|application\/xml|text\/xml)/i.test(response.headers.get('content-type')||''))return null;
  if(Number(response.headers.get('content-length'))>2e6)return null;const reader=response.body?.getReader();if(!reader)return null;const parts=[];let size=0;try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>2e6){await reader.cancel();return null;}parts.push(Buffer.from(value));}}finally{reader.releaseLock();}
  const text=plainText(Buffer.concat(parts).toString('utf8'));if(text.length<180||/Checking your browser|verify you are human|captcha challenge|Access Denied/i.test(text.slice(0,1000)))return null;
  const selected=options.version>=2?propertyExcerpts(text,query):excerpts(text,query);if(!selected)return null;
  return{...source,id:source.id,title:source.title,url:retrievalUrl(original)!==original?original:url,retrievalUrl:url,searchUrl:source.url,text:selected,contentHash:createHash('sha256').update(text).digest('hex'),fetchedAt:new Date().toISOString()};
 }return null;}));let pages=results.filter(r=>r.status==='fulfilled'&&r.value).map(r=>r.value);
 if(options.version>=4)pages=require('./professional-evidence.cjs').relevantPages(pages,query,options).slice(0,2);
 return pages.length||fallback?pages:readPublic([],query,options);
 };}
module.exports={trustedUrl,searchSites,createPublicReader,plainText};
