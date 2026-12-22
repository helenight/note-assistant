#!/usr/bin/env node
// Set one semantic version everywhere the build and updater read it.
// Usage: npm run version:set -- 1.2.3
const fs=require('node:fs');
const path=require('node:path');

const root=path.join(__dirname,'..');
const version=process.argv[2];
if(!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version||'')){
  console.error('版本号必须为 MAJOR.MINOR.PATCH，例如 1.1.0');
  process.exit(1);
}

function read(file){
  const filename=path.join(root,file);
  return [filename,JSON.parse(fs.readFileSync(filename,'utf8'))];
}
function write(filename,data){
  fs.writeFileSync(filename,JSON.stringify(data,null,2)+'\n');
}

const [pkgFile,pkg]=read('package.json');
pkg.version=version;
write(pkgFile,pkg);

const [lockFile,lock]=read('package-lock.json');
lock.version=version;
if(lock.packages?.[''])lock.packages[''].version=version;
write(lockFile,lock);

const notes=JSON.parse(fs.readFileSync(path.join(root,'desktop/release-notes.json'),'utf8'));
const exists=notes.releases.some(release=>release.version===version);
if(!exists)console.warn('提醒：desktop/release-notes.json 还没有 '+version+' 的发布说明，打包前请补上。');
console.log('版本已设为 '+version+'（package.json、package-lock.json 同步）。');
