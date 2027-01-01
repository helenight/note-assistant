#!/usr/bin/env node
// Release gate: local worker, current Node suites, and the offline desktop flows.
const {spawnSync}=require('node:child_process');
const fs=require('node:fs');
const path=require('node:path');
const root=path.join(__dirname,'..');
const node=process.execPath;

function run(label,args){
  console.log('\n== '+label+' ==');
  const result=spawnSync(node,args,{cwd:root,stdio:'inherit',env:process.env,windowsHide:true});
  if(result.status!==0)process.exit(result.status||1);
}

const unitTests=fs.readdirSync(path.join(root,'tests'))
  .filter(name=>name.endsWith('.test.cjs'))
  .sort()
  .map(name=>path.join('tests',name));

run('Python worker tests',['scripts/python.cjs','-m','unittest','discover','-s','tests','-p','test_*.py']);
run('Node unit tests',['--test',...unitTests]);
run('Desktop smoke',[path.join('tests','desktop-smoke.cjs')]);
run('Study notes desktop flow',[path.join('tests','study-notes-desktop.cjs')]);
run('Draft navigation desktop flow',[path.join('tests','draft-navigation-desktop.cjs')]);
run('Segment removal desktop flow',[path.join('tests','segment-removal-desktop.cjs')]);
run('Focus highlight desktop flow',[path.join('tests','focus-desktop.cjs')]);
run('Proofread desktop flow',[path.join('tests','proofread-desktop.cjs')]);
run('Proofread queue position',[path.join('tests','review-position-desktop.cjs')]);
run('Review pack desktop flow',[path.join('tests','review-pack-desktop.cjs')]);
run('Atomic review desktop flow',[path.join('tests','atomic-review-desktop.cjs')]);
console.log('\nRelease gate passed.');
