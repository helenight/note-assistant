const axes=/横轴|纵轴|[xy][ -]?axis|initial\s+rate|external\s+concentration|V[_\\{}a-z\s]{0,12}max/i;
const relationship=/上升|下降|先升|先降|趋于|平台|饱和|线性|非线性|保持稳定|水平|不变|高于|低于|相交|交叉|峰值|increas|decreas|plateau|saturat|linear|rise|fall|constant|above|below/i;
function needsVisualDetails(text){return !text.includes('【图表关系待核实】')&&axes.test(text)&&!relationship.test(text);}
function visualText(value){
 const lines=[];const clean=v=>typeof v==='string'?v.trim():'';
 for(const [i,plot] of (Array.isArray(value?.plots)?value.plots:[]).slice(0,12).entries()){
  const series=(Array.isArray(plot.series)?plot.series:[]).filter(s=>clean(s.label)&&clean(s.trend));if(!series.length)continue;
  lines.push('### 图表 '+(i+1)+(clean(plot.title)?'：'+plot.title:''));
  if(clean(plot.xAxis))lines.push('- 横轴：'+plot.xAxis);if(clean(plot.yAxis))lines.push('- 纵轴：'+plot.yAxis);
  for(const s of series)lines.push('- '+s.label+'：'+s.trend);
  for(const s of Array.isArray(plot.comparisons)?plot.comparisons:[])if(clean(s))lines.push('- 曲线比较：'+s);
  for(const s of Array.isArray(plot.uncertain)?plot.uncertain:[])if(clean(s))lines.push('- 待核实：'+s);
 }
 for(const [i,diagram] of (Array.isArray(value?.diagrams)?value.diagrams:[]).slice(0,16).entries()){
  const relations=(Array.isArray(diagram.relations)?diagram.relations:[]).filter(clean);if(!relations.length)continue;
  lines.push('### 示意图 '+(i+1)+(clean(diagram.title)?'：'+diagram.title:''));for(const s of relations)lines.push('- '+s);
 }
 return lines.join('\n');
}
const schema='返回JSON {"text":"全部原文及表格，不删已有文字","plots":[{"title":"图题","xAxis":"横轴变量与原单位；未标注就明确写未标注","yAxis":"纵轴变量与原单位","series":[{"label":"对应图例或对象的原标签","trend":"按可见线条描述方向、平台、峰或相对关系，不能只抄标签"}],"comparisons":["同一范围内各曲线的可见差异"],"uncertain":["读不清或不能可靠判断的内容"]}],"diagrams":[{"title":"流程或结构图名称","relations":["图中各箭头的起点到终点、对象和相互关系"]}]}。没有相应图形时返回空数组；曲线必须在plots中描述，流程/结构图必须写relations，不要只做OCR标签抄写。';
const detailInstruction='本页上一轮只识别了坐标/图例文字，缺少图形关系。重新直接看原图，只提取图表的轴含义、单位、每条曲线对应对象、变化方向、平台/峰及曲线之间可见比较。不要根据专业常识推断图中没有的结论，不猜精确坐标，不增加疾病或例子。看不清就写uncertain。text可写简短图形说明，不重复整页正文。'+schema;
module.exports={needsVisualDetails,hasVisualRelationship:text=>relationship.test(text),visualText,schema,detailInstruction};
