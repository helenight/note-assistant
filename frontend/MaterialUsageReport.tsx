import type {LessonData,Material} from './types';
import {purposeName} from './MaterialPurpose';

const rank:Record<string,number>={lecture:0,textbook:1,courseware:2,reference:3,ignore:4};

export function MaterialUsageReport({data,onOpen,onSetPrimary,onSetDuration}:{data:LessonData;onOpen:(id:string)=>void;onSetPrimary?:(id:string)=>void;onSetDuration?:(minutes:number)=>void}){
  const materials=data.materials;
  if(!materials.length)return null;
  const roleOf=(material:Material)=>material.usageReport?.role||material.materialRole?.displayRole||(material.materialRole?.role==='lecture'?'lecture':material.materialRole?.role==='textbook'?'textbook':material.materialRole?.contentAuthority==='courseware'?'courseware':material.materialRole?.role==='ignore'?'ignore':'reference');
  const counts={lecture:0,textbook:0,courseware:0,reference:0,ignore:0};
  for(const material of materials)counts[roleOf(material) as keyof typeof counts]++;
  const noLecture=!materials.some(m=>m.materialRole?.role==='lecture'&&m.segments.some(s=>s.reviewed&&s.text.trim()));
  const rows=[...materials].sort((a,b)=>(rank[roleOf(a)]??9)-(rank[roleOf(b)]??9));
  return <>
    {noLecture&&<p className="warning usage-warning usage-warning-visible">本课没有已确认的课堂主源，不会生成课堂笔记。请导入并确认课堂转写，或在资料校对页把实际转写设为“课堂主源”；若只有课件，可先设为“正式课件”，但结果会标记为非课堂笔记。</p>}
    <details className="usage-report">
    <summary>资料使用报告 · {materials.length} 份资料 · 课堂主源 {counts.lecture} / 教材 {counts.textbook} / 正式课件 {counts.courseware} / 参考资料 {counts.reference} / 不使用 {counts.ignore}</summary>
    <div className="duration-control">课时长度 <input key={data.durationMinutes} type="number" min={5} max={300} defaultValue={data.durationMinutes??90} disabled={!onSetDuration} onBlur={event=>{const value=Number(event.currentTarget.value);if(Number.isFinite(value)&&value>=5&&value<=300)onSetDuration?.(value);}}/> 分钟 · 目标 {data.cardTarget?.min??8}–{data.cardTarget?.max??12} 张核心卡</div>
    <table>
      <thead><tr><th>资料</th><th>用途</th><th>已确认</th><th>已用页</th><th>状态</th></tr></thead>
      <tbody>{rows.map(material=>{
        const report=material.usageReport;
        const reviewed=report?.reviewedSegments??material.segments.filter(s=>s.reviewed).length;
        const total=report?.totalSegments??material.segments.length;
        const used=report?.usedPages?.length??0;
        const pages=report?.pageCount??0;
        const noSegments=!total;
        const scanned=noSegments&&['pdf','slides','image'].includes(material.kind);
        const textEmpty=noSegments&&material.kind==='text';
        const state=scanned?'扫描件 · 未识别文字':material.kind==='audio'&&noSegments?'录音 · 待转写':textEmpty?'文字稿 · 无片段':report?.unusedReason||'已进入笔记';
        return <tr key={material.id}>
          <td><button className="small" onClick={()=>onOpen(material.id)} title={material.name}>{material.name}</button>{report?.duplicateOf&&<small className="usage-duplicate">与另一份资料重复</small>}</td>
          <td>{purposeName(material)}</td>
          <td>{total?`${reviewed}/${total} 段`:scanned?'扫描件 · 无文字':material.kind==='audio'?'录音 · 待转写':textEmpty?'无片段':'—'}</td>
          <td>{pages?`${used}/${pages} 页`:'—'}</td>
          <td className={state==='已进入笔记'?'usage-ok':'usage-muted'}>{state}{report?.note?` · ${report.note}`:''}</td>
        </tr>;
      })}</tbody>
    </table>
    <p className="usage-footnote">“已用页”按知识卡出处统计；课件页是否讲过，仍需在资料校对页逐页确认。未确认、重复或不使用的资料不会进入生成。</p>
    {!!data.transcriptReport?.length&&<details className="transcript-report" open={data.transcriptReport.length>1}>
      <summary>主转写对比 · {data.transcriptReport.length} 份课堂主源</summary>
      <table><thead><tr><th>主源</th><th>确认/段</th><th>字数</th><th>关联 ASR</th><th>相似度</th><th></th></tr></thead>
        <tbody>{data.transcriptReport.map(item=><tr key={item.materialId}>
          <td><button className="small" onClick={()=>onOpen(item.materialId)} title={item.name}>{item.name}</button>{item.primary&&<small className="usage-duplicate">当前主转写</small>}</td>
          <td>{item.reviewed}/{item.segments} 段</td>
          <td>{item.chars}</td>
          <td>{item.asr?`${item.asr.segments} 段 / ${item.asr.chars} 字`:'未关联或未转写'}</td>
          <td>{item.asr?`${Math.round(item.asr.similarity*100)}%`:'—'}</td>
          <td>{!item.primary&&onSetPrimary?<button className="small" onClick={()=>onSetPrimary(item.materialId)}>设为主转写</button>:item.recommended?'推荐':''}</td>
        </tr>)}</tbody></table>
      <p className="usage-footnote">“相似度”是文字二元组重合度，不是逐字对齐；ASR 只用于对照，不能直接替代已确认的课堂文字。差异较大时建议先核对术语再生成。</p>
    </details>}
    {!!data.referenceRetrieval?.length&&<details className="reference-hits"><summary>参考页命中记录 · 解释每轮用了哪些页</summary>
      <table><thead><tr><th>知识单元</th><th>页</th><th>页面标题</th><th>采用</th><th>原因</th></tr></thead>
        <tbody>{data.referenceRetrieval.flatMap(group=>group.hits.slice(0,8).map(hit=>({...hit,topicKey:group.topicKey,topicTitle:group.topicTitle}))).slice(0,40).map((hit,index)=><tr key={hit.sourceId+index}>
          <td>{hit.topicTitle||data.blocks.find(block=>block.title===hit.topicKey)?.title||hit.topicKey}</td>
          <td>{hit.page??'—'}</td>
          <td>{hit.title||hit.location}</td>
          <td className={hit.selected?'usage-ok':'usage-muted'}>{hit.selected?'采用':'未采用'}</td>
          <td>{hit.reason}{typeof hit.score==='number'?` · ${hit.score}`:''}</td>
        </tr>)}</tbody></table>
      <p className="usage-footnote">只显示每个知识单元前 8 个候选页；分数是页/标题词面相关度，录音标记和课堂提到的页码会额外加分。</p>
    </details>}
    </details>
  </>;
}
