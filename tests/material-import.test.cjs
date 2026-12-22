const {test}=require('node:test'),assert=require('node:assert/strict');
const {importMaterials,scheduleImports}=require('../desktop/material-import.cjs');

// Importing only saves files and links recordings; every paid step is started
// later from the material's own button with a price preview.
function fixture({bad=[],soft=[],matchError=false}={}){
 const materials=[{id:'old',name:'旧资料.txt',status:'confirmed'}],events=[];let serial=0;
 async function request(method,p){
  events.push({method,p});
  if(method==='lesson.get')return{lesson:{id:'lesson'},materials:[...materials],blocks:[]};
  if(method==='material.import'){
   if(bad.includes(p.path))throw Error('文件无法读取');
   const m={id:'m'+(++serial),name:p.path,status:soft.includes(p.path)?'failed':'review',error:soft.includes(p.path)?'文件已损坏':null};materials.push(m);
   return{materials:[m,...materials.filter(x=>x!==m)],importedIds:[m.id],blocks:[]};
  }
  if(method==='material.role_set'){const m=materials.find(x=>x.id===p.materialId);m.materialRole={...(m.materialRole||{}),choice:p.role,version:(m.materialRole?.version||0)+1};return{lesson:{id:'lesson'},materials:[...materials],blocks:[]};}
  if(method==='review.match_audio'){if(matchError)throw Error('关联异常');return{materials:[...materials],blocks:[]};}
  throw Error('Unexpected '+method);
 }
 return{materials,events,run:(paths,role)=>importMaterials({lessonId:'lesson',filePaths:paths,request,role}),resume:ids=>scheduleImports({lessonId:'lesson',materialIds:ids,request})};
}

test('a file failure at the beginning, middle or end cannot strand other imports',async()=>{
 for(const paths of [['bad','a','b'],['a','bad','b'],['a','b','bad']]){
  const f=fixture({bad:['bad']}),result=await f.run(paths);
  assert.equal(result.importSummary.imported,2);
  assert.equal(result.importSummary.failures.length,1);
  assert.equal(result.importSummary.automatic,false);
  assert(!f.events.some(e=>e.method==='enqueue'||e.method==='settings.get'));
 }
});

test('a parser failure is reported by name and the other files stay imported',async()=>{
 const f=fixture({soft:['broken.pdf']}),result=await f.run(['a','broken.pdf','b']);
 assert.deepEqual(result.importedIds,['m1','m3']);
 assert.deepEqual(result.importSummary.failures,[{name:'broken.pdf',materialId:'m2',message:'文件已损坏'}]);
 assert(result.materials.some(m=>m.id==='m2'));
});

test('all failed files return their outcomes and existing content without creating AI work',async()=>{
 const f=fixture({bad:['missing'],soft:['broken.pdf']}),result=await f.run(['missing','broken.pdf']);
 assert.equal(result.importSummary.imported,0);
 assert.equal(result.importSummary.failures.length,2);
 assert.deepEqual(result.importedIds,[]);
 assert(result.materials.some(m=>m.id==='old'));
});

test('recordings are matched before the import result is reported',async()=>{
 const f=fixture(),result=await f.run(['a.txt','a.m4a']);
 assert.equal(result.importSummary.imported,2);
 const match=f.events.findIndex(e=>e.method==='review.match_audio'),lastImport=f.events.map(e=>e.method).lastIndexOf('material.import'),last=f.events.length-1;
 assert.ok(match>lastImport&&match<last,'association runs after imports and before the refresh');
 assert.equal(f.events.filter(e=>e.method==='review.match_audio').length,1);
});

test('an audio matching error is reported but never loses the imported files',async()=>{
 const f=fixture({matchError:true}),result=await f.run(['a.txt']);
 assert.deepEqual(result.importedIds,['m1']);
 assert(result.importSummary.warnings.some(text=>text.includes('录音关联')));
});

test('resuming saved imports only retries audio association',async()=>{
 const f=fixture(),result=await f.resume(['m1']);
 assert.deepEqual(result,{automatic:false,warnings:[]});
 assert.deepEqual(f.events.map(e=>e.method),['review.match_audio']);
});

test('the import slot assigns the selected purpose without starting AI work',async()=>{
 const f=fixture(),result=await f.run(['教材.pdf'],'textbook');
 assert.equal(result.importSummary.imported,1);
 const assignment=f.events.find(e=>e.method==='material.role_set');
 assert.equal(assignment.p.role,'textbook');
 assert(!f.events.some(e=>['enqueue','cloud.prepare','review.auto_decide'].includes(e.method)));
});
