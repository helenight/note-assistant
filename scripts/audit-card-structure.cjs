// Local audit of saved card structure. No model calls, no writes to the library.
const fs=require('node:fs'),path=require('node:path');
const structure=require('../desktop/card-structure.cjs');
const root=path.resolve(__dirname,'..');
const input=process.argv[2]||path.join(root,'.test-artifacts','cards-dump.json');
const outDir=path.resolve(process.argv[3]||path.join(root,'verification','card-structure-audit-2026-10-25'));
function isFallback(doc){
 const get=node=>{if(!node||typeof node!=='object')return '';if(node.type==='text')return String(node.text||'');if(node.type==='noteDetails')return '';return (node.content||[]).map(get).join('')};
 return /^本单元整理未完整返回|^本单元自动写作未完成/.test(get(doc).trim());
}
const all=JSON.parse(fs.readFileSync(input,'utf8'));
const cards=all.filter(card=>!isFallback(card.doc)&&!card.archived&&card.course!=='测试');
const rows=cards.map(card=>{
 const result=structure.check(card.doc,{kind:card.kind});
 return {...card,doc:undefined,result};
});
const codes=new Map();
for(const row of rows)for(const issue of row.result.issues)codes.set(issue.code,(codes.get(issue.code)||0)+1);
const lessons=new Map();
for(const row of rows){
 const key=`${row.course} / ${row.lesson}${row.archived?'（历史）':''}`;
 if(!lessons.has(key))lessons.set(key,{cards:0,pass:0,errors:0,warnings:0});
 const item=lessons.get(key);item.cards++;
 if(row.result.ok)item.pass++;
 item.errors+=row.result.issues.filter(i=>i.severity==='error').length;
 item.warnings+=row.result.issues.filter(i=>i.severity==='warning').length;
}
const failing=rows.filter(row=>!row.result.ok);
const mechanism=rows.filter(row=>row.kind==='机制');
const summary={generatedAt:new Date().toISOString(),input,cards:rows.length,passed:rows.length-failing.length,failed:failing.length,
 mechanisms:mechanism.length,mechanismWithSteps:mechanism.filter(row=>!row.result.issues.some(i=>i.code==='steps-not-numbered'||i.code==='missing-steps')).length,
 withPitfalls:rows.filter(row=>!row.result.issues.some(i=>i.code==='missing-pitfalls')).length,
 issueCounts:Object.fromEntries([...codes.entries()].sort((a,b)=>b[1]-a[1]))};
fs.mkdirSync(outDir,{recursive:true});
fs.writeFileSync(path.join(outDir,'card-structure-audit.json'),JSON.stringify({summary,lessons:[...lessons.entries()].map(([lesson,value])=>({lesson,...value})),cards:rows},null,2));
let lines=['# 卡片结构检查','',`- 生成时间：${summary.generatedAt}`,`- 共 ${summary.cards} 张卡：通过 ${summary.passed} 张，存在结构错误 ${summary.failed} 张`,
 `- 机制卡 ${summary.mechanisms} 张，其中步骤合规 ${summary.mechanismWithSteps} 张`,`- 含“易错点/注意”小节 ${summary.withPitfalls} 张`,'',
 '## 问题分布','','| 问题 | 数量 | 说明 |','|---|---:|---|'];
const notes={ 'missing-pitfalls':'缺少易错点/注意小节','steps-not-numbered':'机制卡步骤没有编号','missing-steps':'没有步骤/过程小节',
 'missing-conclusion':'开头缺少一句结论','long-conclusion':'结论过长','uncertain-in-body':'正文夹着“待确认”','uncertain-heading':'“待确认”被当作小节标题',
 'vague-heading':'小节标题不能说明内容','dense-section':'单节过长','pitfalls-not-last':'易错点不在最后','too-many-sections':'小节超过 5 个','no-sections':'没有小节'};
for(const [code,count] of Object.entries(summary.issueCounts))lines.push(`| ${notes[code]||code} | ${count} | \`${code}\` |`);
lines=lines.concat(['','## 逐课','','| 课次 | 卡片 | 通过 | 结构错误 | 警告 |','|---|---:|---:|---:|---:|']);
for(const [lesson,value] of lessons)lines.push(`| ${lesson} | ${value.cards} | ${value.pass} | ${value.errors} | ${value.warnings} |`);
lines=lines.concat(['','## 需要修的卡片（前 40 张）','','| 课次 | 卡片 | 类型 | 问题 |','|---|---|---|---|']);
for(const row of failing.slice(0,40)){
 const detail=row.result.issues.filter(i=>i.severity==='error').map(i=>notes[i.code]||i.code).join('；');
 lines.push(`| ${row.lesson} | ${row.title} | ${row.kind} | ${detail} |`);
}
lines=lines.concat(['','## 说明','',
 '- 只检查结构，不判断事实对错；事实仍由逐单元核查与人工抽评负责。',
 '- “机制卡步骤编号”要求有序列表；散文式步骤即使内容正确也会被标出，因为读者无法判断先后。']);
fs.writeFileSync(path.join(outDir,'card-structure-audit.md'),lines.join('\n')+'\n');
console.log(JSON.stringify(summary,null,2));
console.log('REPORT',path.join(outDir,'card-structure-audit.md'));
