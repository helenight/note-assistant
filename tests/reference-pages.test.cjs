const test=require('node:test'),assert=require('node:assert/strict');
const {selectReferencePages,pageNumber}=require('../desktop/proofread.cjs');

const page=(id,materialId,number,text,nativeText=text)=>({id,materialId,location:`课件 / 第 ${number} 页`,pageNumber:number,text,nativeText,reviewed:1,kind:'pdf'});

test('page retrieval keeps a few relevant whole pages instead of 1200-character blocks',()=>{
 const refs=[
  page('p1','m1',1,'封面和课程信息','封面'),
  page('p2','m1',2,'动作电位曲线的上升支、峰值和复极过程。','动作电位与时间曲线'),
  page('p3','m1',3,'静息电位与钠钾泵。','静息电位'),
  page('p4','m1',4,'动作电位传导与不应期。','传导与不应期'),
  page('p5','m1',5,'骨骼肌收缩。','肌丝滑行'),
  page('t90','m2',90,'动作电位的定义和阈值。','动作电位定义'),
 ];
 const result=selectReferencePages([{text:'动作电位 曲线 时间 峰值 复极'}],refs);
 assert(result.selected.length<=3);
 assert(result.selected.some(item=>item.id==='p2'));
 assert(result.selected.every(item=>item.pageNumber>0));
 assert(new Set(result.selected.map(item=>item.materialId+':'+item.pageNumber)).size===result.selected.length);
 assert(result.selected.reduce((n,item)=>n+item.text.length,0)<=4000);
 assert(result.hits.some(hit=>hit.sourceId==='p2'&&hit.selected));
});

test('a recording marker pins its page even when the words do not match',()=>{
 const refs=[page('p1','m1',1,'封面','封面'),page('p4','m1',4,'老师正在讲的图。','图 4')];
 const result=selectReferencePages([{text:'完全不同的查询',recordingMarkers:[{referenceMaterialId:'m1',referenceLocation:'课件 / 第 4 页'}]}],refs);
 assert(result.selected.some(item=>item.id==='p4'));
 assert(result.hits.find(hit=>hit.sourceId==='p4').reason.includes('录音标记'));
});

test('a page number mentioned in the lecture is treated as a page link',()=>{
 const refs=[page('p1','m1',1,'封面','封面'),page('p3','m1',3,'静息电位与钠钾泵。','静息电位')];
 const result=selectReferencePages([{text:'老师让大家看第 3 页的图'}],refs);
 assert(result.selected.some(item=>item.id==='p3'));
 assert(result.hits.find(hit=>hit.sourceId==='p3').reason.includes('页码'));
});

test('DOCX sections are grouped by heading and keep the section title',()=>{
 const refs=[
  {id:'s1',materialId:'m3',sectionTitle:'第一章 膜运输',sectionIndex:1,text:'被动运输和主动运输。',nativeText:'被动运输和主动运输。',kind:'text',reviewed:1},
  {id:'s2',materialId:'m3',sectionTitle:'第二章 能量来源',sectionIndex:2,text:'不同运输方式的能量来源。',nativeText:'不同运输方式的能量来源。',kind:'text',reviewed:1},
 ];
 const result=selectReferencePages([{text:'能量来源'}],refs);
 assert(result.selected.some(item=>item.id==='s2'));
 assert.equal(result.hits.find(hit=>hit.sourceId==='s2').title,'第二章 能量来源');
 assert.equal(result.selected.length,1);
});

test('page numbers parse from Chinese locations when the field is absent',()=>{
 assert.equal(pageNumber({location:'课件 / 幻灯片 12'}),12);
 assert.equal(pageNumber({location:'教材 / 第 7 页'}),7);
 assert.equal(pageNumber({location:'全文'}),null);
});
