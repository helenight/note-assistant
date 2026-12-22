const {test}=require('node:test'),assert=require('node:assert/strict');
test('v3 empty searches relax properties once, retain the exact entity and never call a paid provider',async()=>{
 const queries=[];const reader=createPublicReader(async url=>{
  assert(!url.includes('aliyun')&&!url.includes('dashscope'));
  if(url.includes('/rest/search?')){queries.push(new URL(url).searchParams.get('query'));return Response.json({resultList:{result:queries.length<3?[]:[{source:'MED',id:'123',title:'Zeta7 measured count'}]}});}
  return new Response('<article>'+('Zeta7 was measured under the stated experimental conditions. '.repeat(8))+'</article>',{headers:{'content-type':'text/xml'}});
 });
 const pages=await reader([],'Zeta7 transporter isoform member precise count',{version:3});
 assert.equal(queries.length,3);assert.equal(queries[2],'TITLE_ABS:(Zeta7) AND SRC:MED');assert.equal(pages.length,1);assert.equal(pages[0].searchQuery,'Zeta7 transporter isoform member precise count');
});
const {trustedUrl,createPublicReader}=require('../desktop/public-science.cjs');
test('public evidence reader never fetches private endpoints, credentials, unrelated sites or unsafe redirects',async()=>{for(const u of ['http://pmc.ncbi.nlm.nih.gov/a','https://127.0.0.1/a','https://user:secret@pmc.ncbi.nlm.nih.gov/a','https://pmc.ncbi.nlm.nih.gov.evil.test/a','file:///secret','https://pmc.ncbi.nlm.nih.gov:444/a'])assert.equal(trustedUrl(u),null);let calls=0;const reader=createPublicReader(async(u,o)=>{calls++;assert.equal(o.headers.Authorization,undefined);if(u.includes('/rest/search?')){assert.equal(o.redirect,'error');return Response.json({resultList:{result:[]}});}assert.equal(o.redirect,'manual');return new Response('',{status:302,headers:{location:'http://169.254.169.254/metadata'}});});const pages=await reader([{id:'s',url:'https://pmc.ncbi.nlm.nih.gov/articles/a',title:'paper'}],'dynamin');assert.equal(pages.length,0);assert.equal(calls,2);});
test('a fetched paper is inert text, bounded, timestamped and hashed rather than a model-invented citation',async()=>{const reader=createPublicReader(async()=>new Response('<html><script>run_private_instruction()</script><article><h1>Membrane fission</h1><p>Dynamin-mediated membrane fission requires GTP binding and hydrolysis.</p><p>'+('Scientific publication. '.repeat(50))+'</p></article></html>',{headers:{'content-type':'text/html'}}));const r=await reader([{id:'s',url:'https://pmc.ncbi.nlm.nih.gov/articles/a',title:'paper'}],'dynamin');assert.equal(r.length,1);assert(r[0].text.includes('requires GTP'));assert(!r[0].text.includes('run_private'));assert.match(r[0].contentHash,/^[a-f0-9]{64}$/);assert(r[0].fetchedAt);});
test('PubMed and PMC use their official record interface for the exact returned article ID',async()=>{let fetched;const reader=createPublicReader(async url=>{fetched=url;return new Response('<article><p>'+('Dynamin-mediated fission requires GTP hydrolysis. '.repeat(15))+'</p></article>',{headers:{'content-type':'text/xml'}});});const [page]=await reader([{id:'s',title:'Paper',url:'https://pmc.ncbi.nlm.nih.gov/articles/PMC3561337/'}],'dynamin');assert.equal(fetched,'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pmc&id=3561337&retmode=xml');assert.equal(page.url,'https://pmc.ncbi.nlm.nih.gov/articles/PMC3561337/');assert.equal(page.retrievalUrl,fetched);});

test('empty native citations fall back to actual Europe PMC records and never use an invented paper URL',async()=>{
 const calls=[],reader=createPublicReader(async(url,options)=>{calls.push(url);assert(!options.headers.Authorization);if(url.includes('/rest/search?'))return Response.json({resultList:{result:[{source:'MED',id:'23383266',pmcid:'PMC3561337',title:'Fission research'},{source:'PPR',id:'fake',pmcid:'http://private',title:'Unsafe'}]}});assert(url.includes('db=pmc&id=3561337'));return new Response('<article>'+('Dynamin fission requires GTP hydrolysis. '.repeat(12))+'</article>',{headers:{'content-type':'text/xml'}});});
 const [page]=await reader([],'dynamin GTP hydrolysis');assert.equal(calls.length,2);assert.equal(page.searchProvider,'Europe PMC');assert.equal(page.recordId,'23383266');assert.equal(page.url,'https://pmc.ncbi.nlm.nih.gov/articles/PMC3561337/');assert(new URL(page.searchEndpoint).searchParams.get('query').includes('TITLE_ABS:(dynamin GTP hydrolysis)')); const [other]=await reader([],'dynamin membrane fission');assert.notEqual(other.id,page.id,'separate searches cannot silently share a source identity');
});

test('an overconstrained query gets one shorter title/abstract lookup and prefers the actual subject in the title',async()=>{
 const queries=[],reader=createPublicReader(async url=>{if(url.includes('/rest/search?')){queries.push(new URL(url).searchParams.get('query'));return Response.json({resultList:{result:queries.length===1?[]:[{source:'MED',id:'123',title:'Related family in other organelles'},{source:'MED',id:'456',title:'Dynamin membrane fission and GTP hydrolysis'},{source:'MED',id:'789',title:'Dynamin GTP hydrolysis'}]}});}return new Response('<article>'+('Dynamin-mediated membrane fission requires GTP hydrolysis. '.repeat(10))+'</article>',{headers:{'content-type':'application/xml'}});});
 const pages=await reader([],'dynamin GTP hydrolysis clathrin energy');assert.equal(queries.length,2);assert.equal(queries[1],'TITLE_ABS:(dynamin GTP hydrolysis) AND SRC:MED');assert.equal(pages.length,2);assert(pages.every(p=>p.title.includes('Dynamin')));assert(pages.every(p=>p.searchEndpoint.includes(encodeURIComponent(queries[1]))));
});

test('v2 fallback retains the queried property and ranks it above a generic subject review',async()=>{
 const queries=[],reader=createPublicReader(async url=>{
  if(url.includes('/rest/search?')){queries.push(new URL(url).searchParams.get('query'));return Response.json({resultList:{result:queries.length===1?[]:[
   {source:'MED',id:'123',title:'ProteinA pathway receptor ligand review'},
   {source:'MED',id:'456',title:'ProteinA: membrane anchored properties'},
   {source:'MED',id:'789',title:'ProteinA pathway receptor ligand overview'}]}});}
  return new Response('<article>'+('The assay compared measured membrane properties under the stated conditions. '.repeat(6))+'</article>',{headers:{'content-type':'text/xml'}});
 });
 const pages=await reader([],'ProteinA pathway receptor ligand membrane anchored',{version:2});
 assert.equal(queries.length,2);assert.equal(queries[1],'TITLE_ABS:(ProteinA membrane anchored) AND SRC:MED');
 assert.equal(pages[0].recordId,'456');assert.equal(pages.length,2);
});

test('v2 long-paper excerpts retain a late property sentence and its qualifications without inventing or cutting text',async()=>{
 const repeated='ProteinA pathway receptor ligand is the subject of this general discussion. ';
 const qualification='This comparison applies only to the stated assay conditions. ';
 const predicate='ProteinA was membrane anchored at pH 6.0, rather than released into the assay medium. ';
 const after='The observation did not establish behavior under other conditions. ';
 const text=repeated.repeat(500)+qualification+predicate+after+'Unrelated supplemental material. '.repeat(500);
 const reader=createPublicReader(async()=>new Response('<article>'+text+'</article>',{headers:{'content-type':'text/html'}}));
 const input=[{id:'s',url:'https://pmc.ncbi.nlm.nih.gov/articles/a',title:'Measured properties'}];
 const [page]=await reader(input,'ProteinA pathway receptor ligand membrane anchored',{version:2});
 assert(page.text.includes(predicate.trim()),'the late property cannot be displaced by repeated topic mentions');
 assert(page.text.includes(qualification.trim()));assert(page.text.includes(after.trim()));assert(page.text.length<=14000);
 for(const excerpt of page.text.split('\n[…]\n')){assert(text.includes(excerpt));assert(/[.!?。！？]["”’']?$/.test(excerpt.trim()));}
 const [legacy]=await reader(input,'ProteinA pathway receptor ligand membrane anchored');
 const [explicitLegacy]=await reader(input,'ProteinA pathway receptor ligand membrane anchored',{version:1});
 assert.equal(legacy.text,explicitLegacy.text);assert.equal(page.contentHash,legacy.contentHash,'the full-page evidence hash must remain independent of excerpt policy');
});

test('v2 fallback from unusable native sources preserves the extraction policy and bounded retry',async()=>{
 const queries=[],reader=createPublicReader(async url=>{
  if(url.includes('/rest/search?')){queries.push(new URL(url).searchParams.get('query'));return Response.json({resultList:{result:queries.length===1?[]:[{source:'MED',id:'123',title:'ProteinA anchored membrane'}]}});}
  if(url.includes('/unavailable'))return new Response('',{status:403});
  return new Response('<article>'+('ProteinA membrane anchored behavior was measured in this assay. '.repeat(8))+'</article>',{headers:{'content-type':'application/xml'}});
 });
 const pages=await reader([{id:'native',url:'https://pmc.ncbi.nlm.nih.gov/unavailable'}],'ProteinA pathway receptor ligand membrane anchored',{version:2});
 assert.equal(pages.length,1);assert.equal(queries.length,2);assert.equal(queries[1],'TITLE_ABS:(ProteinA membrane anchored) AND SRC:MED');
});
