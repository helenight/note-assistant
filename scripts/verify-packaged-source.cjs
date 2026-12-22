const fs=require('node:fs'),path=require('node:path'),asar=require('@electron/asar'),vm=require('node:vm'),{createHash}=require('node:crypto');
const root=path.resolve(__dirname,'..'),file=path.join(root,'release/v0.3.47/win-unpacked/resources/app.asar');
function files(dir){return fs.readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?files(path.join(dir,e.name)):[path.join(dir,e.name)]);}
const checks=files(path.join(root,'desktop')).filter(p=>/\.(cjs|json)$/.test(p)).map(p=>{
 const name=path.relative(root,p).replaceAll('\\','/'),packed=asar.extractFile(file,name),source=fs.readFileSync(p);
 if(p.endsWith('.cjs'))new vm.Script(packed.toString(),{filename:name});else JSON.parse(packed);
 return{file:name,matched:packed.equals(source),sha256:createHash('sha256').update(packed).digest('hex')};
});
const result={version:JSON.parse(asar.extractFile(file,'package.json')).version,checked:checks.length,matched:checks.every(c=>c.matched),checks,syntaxValid:true};
fs.writeFileSync(path.join(root,'verification/b-plan-implementation-20261018/package-source-check.json'),JSON.stringify(result,null,2));
console.log(JSON.stringify({version:result.version,checked:result.checked,matched:result.matched,syntaxValid:true}));
if(!result.matched)process.exitCode=1;

