// Reduce a blind packet to a fixed number of cards per lesson and origin,
// then re-number and reshuffle so ids never hint at the previous packet.
const fs=require('node:fs'),path=require('node:path');
const args=process.argv.slice(2);
function option(name,fallback){const index=args.indexOf(name);return index>=0?args[index+1]:fallback;}
const source=option('--source');
const out=option('--out',path.join(source,'sampled'));
const perOrigin=Number(option('--per-origin',4));
const packet=JSON.parse(fs.readFileSync(path.join(source,'packet.json'),'utf8'));
const key=JSON.parse(fs.readFileSync(path.join(source,'key.json'),'utf8')).key;
const byId=new Map(packet.items.map(item=>[item.id,item]));
function seeded(seed){let value=seed>>>0;return()=>{value=(value*1664525+1013904223)>>>0;return value/4294967296;};}
const random=seeded(778899);
function sample(list,count){const copy=[...list];for(let i=copy.length-1;i>0;i--){const j=Math.floor(random()*(i+1));[copy[i],copy[j]]=[copy[j],copy[i]];}return copy.slice(0,count);}
const groups=new Map();
for(const row of key){const group=row.lesson+'|'+row.origin;if(!groups.has(group))groups.set(group,[]);groups.get(group).push(row);}
const chosen=[];
for(const [group,rows] of [...groups.entries()].sort())for(const row of sample(rows,Math.min(perOrigin,rows.length)))chosen.push(row);
for(let i=chosen.length-1;i>0;i--){const j=Math.floor(random()*(i+1));[chosen[i],chosen[j]]=[chosen[j],chosen[i]];}
const items=[],newKey=[];
chosen.forEach((row,index)=>{
 const item=byId.get(row.id);
 const id='C'+String(index+1).padStart(3,'0');
 items.push({id,lesson:item.lesson,title:item.title,kind:item.kind,text:item.text});
 newKey.push({id,lesson:row.lesson,origin:row.origin,index:row.index});
});
fs.mkdirSync(out,{recursive:true});
fs.writeFileSync(path.join(out,'packet.json'),JSON.stringify({stamp:new Date().toISOString(),lectures:packet.lectures,items},null,1));
fs.writeFileSync(path.join(out,'key.json'),JSON.stringify({stamp:new Date().toISOString(),sampledFrom:source,perOrigin,key:newKey},null,1));
const counts={};for(const row of newKey)counts[row.lesson+' '+row.origin]=(counts[row.lesson+' '+row.origin]||0)+1;
console.log('items',items.length);
for(const [name,count] of Object.entries(counts))console.log('  '+name+': '+count);
