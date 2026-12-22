// Merge course-outline headings into a course glossary as extra spelling hints.
// Headings are free (no OCR, no model call) and only ever suggest terminology.
const fs=require('node:fs'),path=require('node:path');
const [glossaryPath,outlinePath,sourceLabel]=process.argv.slice(2);
if(!glossaryPath||!outlinePath)throw new Error('用法：merge-outline-terms.cjs <术语表.json> <大纲.json> [来源名]');
const glossary=JSON.parse(fs.readFileSync(glossaryPath,'utf8'));
const outline=JSON.parse(fs.readFileSync(outlinePath,'utf8'));
const known=new Set((glossary.terms||[]).map(row=>String(row.zh||'').replace(/\s+/g,'')));
let added=0;
for(const row of outline.terms||[]){
 const value=String(row.zh||'').replace(/\s+/g,'');
 if(value.length<2||value.length>10||/[、，；：:()（）]/.test(value)||known.has(value))continue;
 known.add(value);glossary.terms.push({term:'',zh:value,source:sourceLabel||'outline',page:row.page??null});
 added++;
}
glossary.version=(glossary.version||1)+1;
fs.writeFileSync(glossaryPath,JSON.stringify(glossary,null,1));
console.log(JSON.stringify({added,terms:glossary.terms.length,version:glossary.version}));
