// Store visible page observations once. These are candidates, not a scientific
// verdict or permission to include the whole page in the classroom notes.
const kinds=new Set(['axis','legend','trend','direction','quantity','condition','control','observation','structure','step']);
const list=value=>Array.isArray(value)?value:[];
const instruction='同时返回facts:[{"id":"本页唯一id","kind":"axis/legend/trend/direction/quantity/condition/control/observation/structure/step","text":"直接可见事实，含原单位和限定对象","visibleText":"相关原图标注","region":[0,0,1,1]}]，region为0到1的原图区域，不确定可省略。特别保留曲线各系列趋势、箭头方向、计量和结构数量；事实只是候选，不以常识补全。';
function capture(value,{complete=true}={}){
 const facts=[],seen=new Set();let truncated=false;
 function add(kind,text,visibleText,region){
  if(typeof text!=='string'||!text.trim())return;
  if(text.length>1200||facts.length>=160){truncated=true;return;}
  const identity=kind+'\0'+text;if(seen.has(identity))return;seen.add(identity);
  const bounded=Array.isArray(region)&&region.length===4&&region.every(n=>typeof n==='number'&&n>=0&&n<=1)&&region[2]>region[0]&&region[3]>region[1]?region:undefined;
  facts.push({id:'f'+(facts.length+1),kind,text:text.trim(),visibleText:typeof visibleText==='string'?visibleText.slice(0,500):'',...(bounded?{region:bounded}:{})});
 }
 for(const f of list(value?.facts))if(f&&kinds.has(f.kind))add(f.kind,f.text,f.visibleText,f.region);
 for(const p of list(value?.plots)){
  if(!p||typeof p!=='object'){truncated=true;continue;}
  if(typeof p.xAxis==='string')add('axis','横轴：'+p.xAxis,p.xAxis);
  if(typeof p.yAxis==='string')add('axis','纵轴：'+p.yAxis,p.yAxis);
  for(const s of list(p.series))if(s&&typeof s.label==='string'&&typeof s.trend==='string'){add('legend',s.label,s.label);add('trend',s.label+'：'+s.trend,s.label);}
  for(const c of list(p.comparisons))add('trend',c,p.title);
 }
 for(const d of list(value?.diagrams))for(const relation of list(d?.relations))add('direction',relation,d.title);
 const unreadable=[...list(value?.unreadable),...list(value?.plots).flatMap(p=>list(p?.uncertain))].filter(v=>typeof v==='string'&&v.trim());
 return{version:1,origin:'source-recognition',facts,unreadable,complete:!!(complete&&!truncated&&!unreadable.length),independentlyVerified:false};
}
function merge(a,b){
 if(!a)return b;if(!b)return a;
 return capture({facts:[...a.facts,...b.facts],unreadable:b.unreadable},{complete:a.complete&&b.complete});
}
module.exports={capture,merge,instruction};

