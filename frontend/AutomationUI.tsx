import type {Material,ProofReview} from './types';
import {ProofDiff} from './ProofreadUI';
const names:Record<string,string>={queued_recognize:'未开始识别',recognizing:'图片或 PDF 识别中',finish_recognize:'保存识别文字',queued_proofread:'未开始校对',proofreading:'结合本课资料校对中',awaiting_review:'有待处理的校对建议',queued_organize:'未开始整理',organizing:'整理资料中',finish_proofread:'保存校对结果',finish_organize:'保存整理结果',ready:'AI 预校对已完成',blocked:'上次处理未完成',failed:'上次处理未完成',interrupted:'处理被中断'};
// Only a step that is actually running blocks the controls.
export const automationBusy=(material:Material|undefined)=>!!material?.pipeline&&['recognizing','proofreading','organizing'].includes(material.pipeline.state);
export function AutomationReview({material,review,onlyIssues,onToggle,onRetry,disabled}:{material:Material;review:ProofReview|null;onlyIssues:boolean;onToggle:()=>void;onRetry:()=>void;disabled:boolean}){
  const pipeline=material.pipeline;if(!pipeline)return null;
  const pending=review?.segments.filter(s=>!s.textStale).flatMap(s=>s.edits).filter(e=>e.state==='pending')||[];
  const changes=review?.segments.flatMap(s=>s.edits).filter(e=>e.state==='accepted')||[];
  const unfinished=['blocked','failed','interrupted'].includes(pipeline.state);
  const errorText=pipeline.error?.includes('确定的术语建议必须有资料出处')?'上次校对时 AI 没有为术语修改提供可核查的出处。文字和录音仍在，可以重新预校对，或直接在下方人工修改。':pipeline.error?.includes('校对建议找不到对应原文')?'上次返回的部分建议与原句对不上，软件没有应用它们。文字仍然保留，可以重新预校对或人工修改。':unfinished?pipeline.error:null;
  const unreviewed=material.segments.filter(s=>s.text.trim()&&!s.reviewed).length;
  const heading=unfinished?'上次处理未完成':pending.length?`有 ${pending.length} 处建议待确认`:pipeline.state==='awaiting_review'?(unreviewed?`还有 ${unreviewed} 段文字待校对`:'AI 预校对已完成'):names[pipeline.state]||'资料处理状态';
  const summary=pending.length?`修订 ${pipeline.applied||0} 处 · 待确认 ${pending.length} 处`:`已处理 ${changes.length} 处建议`;
  return <section className="automation-review" aria-label="AI 预校对结果">
    <div className="automation-heading"><strong>{heading}</strong><span>{summary}</span></div>
    <div className="review-buttons">
      {!!pending.length&&<button disabled={disabled} onClick={onToggle}>{onlyIssues?'查看全部文字':'只看待确认疑点'}</button>}
      <button className="small" disabled={disabled} onClick={onRetry}>重新预校对</button>
    </div>
    {errorText&&<p className="warning">{errorText}</p>}
    <details className="automation-details"><summary>修改记录与参考资料</summary>
      <p className="muted">校对的修改只作用于文字：已接受的写入正文，待确认的保留原文并在下方标出。确认整份文字后，才能生成笔记。</p>
      {review?.references?.length?<details><summary>本次参考资料（{new Set(review.references.map(r=>r.location.split(' / ')[0])).size} 份）</summary>{review.references.map((r,i)=><p key={i}>{r.location} · {r.reviewed?'已确认文字':'原始提取文字'}</p>)}</details>:<p className="muted">当前没有其他可参考的文字，无法确认的专业内容会留为疑点。</p>}
      {!!review?.unavailable?.length&&<p className="warning">尚未参与对照：{review.unavailable.join('；')}。补充识别文字后可重新处理。</p>}
      {changes.length>0&&<details className="automatic-change-history"><summary>查看已处理的修改（{changes.length}）</summary>{changes.map((e,i)=><div className="proofread-item" key={i}><ProofDiff edit={e}/><p>{e.reason}</p></div>)}</details>}
    </details>
  </section>;
}
