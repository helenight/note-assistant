import type {LessonData,Material} from './types';
import {learningMaterials} from './materials';
import {automationBusy} from './AutomationUI';

export function materialState(material:Material){
  // Courseware and textbook pages are reference text; they are never "waiting
  // for proofreading", only scanned pages may still need text recognition.
  const role=material.materialRole?.role,text=(material.segments||[]).map(s=>String(s.text||'')).join('');
  if(role&&role!=='lecture'&&['pdf','slides','image'].includes(material.kind)){
    if(!text.trim())return '扫描件或图片页 · 未识别文字';
    const body=text.split('【图片与图表识别】')[0];
    const uncertain=(text.match(/〔\?〕/g)||[]).length+(body.match(/待确认/g)||[]).length;
    return uncertain?'参考文字 · '+uncertain+' 处需确认':'参考文字，无需校对';
  }
  const names:Record<string,string>={queued_recognize:'等待识别',recognizing:'正在识别',finish_recognize:'保存识别结果',queued_proofread:'等待校对',proofreading:'正在校对',finish_proofread:'保存校对结果',awaiting_review:'有疑点需确认',queued_organize:'等待整理',organizing:'正在整理',finish_organize:'保存整理结果',ready:'可生成笔记',blocked:'处理已暂停',failed:'处理未完成',interrupted:'处理已中断'};
  return material.pipeline?names[material.pipeline.state]||'待处理':material.error?'导入失败':material.sourceKind==='audio'&&!material.segments.length?'需转写录音':material.segments.length&&material.segments.every(s=>s.reviewed)?'可生成笔记':'待校对';
}

export function LessonWorkflow({data,disabled,onImport,onReview,onGenerate,onSettings,onRead,onRetryNotes,onStartPrep,onCancelPrep,onCoursewareMode,onClassroomMode,onHybridMode}:{data:LessonData;disabled:boolean;onImport:()=>void;onReview:(id:string)=>void;onGenerate:()=>void;onSettings:()=>void;onRead:()=>void;onRetryNotes?:()=>void;onStartPrep?:()=>void;onCancelPrep?:()=>void;onCoursewareMode?:()=>void;onClassroomMode?:()=>void;onHybridMode?:()=>void}){
  if(data.automaticNotes?.state==='ready'&&data.automaticNotes.sourceBackup)return <section className="lesson-workflow" aria-label="本课处理进度"><div><strong>生成中断，已保存课堂原文备份</strong><p className="modal-hint">这份备份尚未整理成正式笔记，可先阅读和编辑；已有回执保留，不会自动追加收费重试。</p></div><button disabled={disabled} onClick={onRead}>阅读课堂原文备份</button></section>;
  if(data.automaticNotes?.state==='ready'&&data.automaticNotes.qualityPending)return <section className="lesson-workflow" aria-label="本课处理进度"><div><strong>笔记已生成，可以阅读</strong><p className="modal-hint">{data.automaticNotes.unresolvedDoubts?`仍有 ${data.automaticNotes.unresolvedDoubts} 处专业疑点。`:''}{data.automaticNotes.qualityWarnings?.join(' ')||(!data.automaticNotes.unresolvedDoubts?'部分内容尚未完成检查。':'')}你可以继续阅读、编辑和复习。系统不会自动付费重跑。</p></div><button disabled={disabled} onClick={onRead}>阅读已保存笔记</button></section>;
  if(data.automaticNotes&&['running','finish_notes','failed','blocked','interrupted'].includes(data.automaticNotes.state))return <section className="lesson-workflow" aria-label="本课处理进度"><div><strong>{['running','finish_notes'].includes(data.automaticNotes.state)?'正在自动生成详细笔记与摘要':'笔记生成已暂停'}</strong><p className="modal-hint">{data.automaticNotes.error||'软件正在分段整理、合并与核对出处，无需逐项确认；进度在底部显示。'}</p></div>{data.automaticNotes.error&&<button disabled={disabled} onClick={onRetryNotes}>继续生成笔记</button>}</section>;
  const allMaterials=learningMaterials(data),failedImports=allMaterials.filter(m=>m.status==='failed');
  const materials=allMaterials.filter(m=>m.status!=='failed'),active=materials.filter(automationBusy);
  const paused=materials.filter(m=>['blocked','failed','interrupted'].includes(m.pipeline?.state||'')||m.error);
  if(!allMaterials.length&&!data.blocks.length)return null;
  // Only the classroom transcript has to be confirmed line by line.
  const pending=materials.filter(m=>m.materialRole?.role==='lecture'&&!automationBusy(m)&&(!m.segments.length||m.segments.some(s=>!s.reviewed)));
  const ready=materials.some(m=>m.segments.some(s=>s.reviewed&&s.text.trim()));
  const canHybrid=data.notesMode!=='hybrid'&&materials.some(m=>m.materialRole?.role==='lecture'&&m.segments.some(s=>s.reviewed&&s.text.trim()))&&materials.some(m=>(m.materialRole?.displayRole==='courseware'||m.materialRole?.contentAuthority==='courseware')&&m.segments.some(s=>s.reviewed&&s.text.trim()));
  const target=paused[0]||pending[0]||active[0]||materials[0];
  if(!materials.length&&failedImports.length&&!data.blocks.length)return <section className="lesson-workflow" aria-label="本课处理进度"><div><strong>资料未能导入，请重新选择</strong><p className="modal-hint">失败文件没有发送给 AI，可检查文件是否存在或能正常打开后再导入。</p></div><div className="workflow-actions"><button className="primary" disabled={disabled} onClick={onImport}>重新选择资料</button><button disabled={disabled} onClick={()=>onReview(failedImports[0].id)}>查看导入失败</button></div></section>;
  if(materials.length&&!materials.some(m=>m.materialRole?.role==='lecture')&&!data.blocks.length){
    const courseware=materials.some(m=>(m.materialRole?.displayRole==='courseware'||m.materialRole?.contentAuthority==='courseware')&&m.segments.some(s=>s.reviewed&&s.text.trim()));
    return <section className="lesson-workflow" aria-label="本课处理进度"><div><strong>下一步：加入课堂转写，或仅用课件</strong><p className="modal-hint">现有资料用于参考核对。导入实际课堂转写后继续生成；若只有课件，可显式选择“仅课件提纲”，结果会标记为非课堂笔记。</p></div><div className="workflow-actions"><button className="primary" disabled={disabled} onClick={onImport}>导入课堂转写</button><button disabled={disabled} onClick={()=>onReview(target.id)}>查看资料用途</button>{courseware&&onCoursewareMode&&<button disabled={disabled} onClick={onCoursewareMode}>仅用课件生成提纲</button>}</div></section>;
  }
  const missingKey=paused.find(m=>m.pipeline?.error?.includes('保存百炼密钥'));
  const stale=data.blocks.filter(b=>b.source_stale).length;
  const done=!!data.blocks.length&&!paused.length&&!pending.length&&!active.length;
  const heading=!materials.length&&!data.blocks.length?'下一步：导入本课资料':missingKey?'下一步：配置百炼密钥':paused.length?'下一步：检查暂停原因':pending.length?'下一步：确认剩余资料':active.length?'正在校对与整理':stale?'下一步：核对笔记出处':data.blocks.length?'下一步：阅读笔记或复习':'下一步：生成本课笔记';
  const detail=done?(stale?`${stale} 个知识块的出处需核对。可编辑出处，或从回收站恢复资料。`:`已保存 ${data.blocks.length} 个知识块，可继续编辑，或切换到复习摘要、课程导图和复习测试。`):!materials.length?'导入本课课件、课本文字或转写稿，再打开资料按需校对和整理。':paused.length?`${paused.length} 份资料处理暂停，打开资料查看原因并继续。`:pending.length?`${pending.length} 份资料仍需确认或补充文字；已处理的内容可以先生成笔记。`:active.length?`${active.length} 份资料正在后台处理，可以切换资料或继续编辑笔记。`:'资料已完成处理，可以生成详细笔记与复习摘要。';
  return <section className="lesson-workflow" aria-label="本课处理进度"><div><div className="workflow-heading"><strong>{heading}</strong><span>{`本课 ${allMaterials.length} 份资料${failedImports.length?` · 已跳过 ${failedImports.length} 份导入失败资料`:""}`}</span></div>{data.notesMode==='courseware'&&<p className="workflow-mode-warning">本课使用“仅课件提纲”生成，内容不是课堂笔记；引用和范围仅代表课件，不代表老师实际讲授。{onClassroomMode&&<button className="small" disabled={disabled} onClick={onClassroomMode}>切回课堂模式</button>}</p>}{data.notesMode==='hybrid'&&<p className="workflow-mode-warning">本课以正式课件为骨架、录音为补充；课件有这一页不等于老师讲过，录音没提到的内容只作课件补充。{onClassroomMode&&<button className="small" disabled={disabled} onClick={onClassroomMode}>切回纯课堂模式</button>}</p>}<details className="workflow-detail"><summary>流程说明</summary><p>{detail}</p><p className="workflow-path">导入资料 → 校对与整理 → 生成笔记 → 阅读与复习</p></details></div><div className="workflow-actions">{done?<button className="primary" disabled={disabled} onClick={onRead}>{stale?'核对笔记出处':'阅读本课笔记'}</button>:!materials.length?<button className="primary" disabled={disabled} onClick={onImport}>导入本课资料</button>:missingKey?<button className="primary" disabled={disabled} onClick={onSettings}>配置百炼密钥</button>:<button disabled={disabled} onClick={()=>onReview(target.id)}>{paused.length?'查看暂停原因':pending.length?'处理待确认资料':active.length?'查看处理进度':'查看已整理资料'}</button>}{!done&&!!materials.length&&onStartPrep&&<button className="primary" disabled={disabled} onClick={onStartPrep}>开始预校对</button>}{!!active.length&&onCancelPrep&&<button className="danger" disabled={disabled} onClick={onCancelPrep}>取消预校对</button>}{ready&&!done&&<button className="primary" disabled={disabled} onClick={onGenerate}>{data.blocks.length?'从已处理资料生成笔记':'生成本课笔记'}</button>}{canHybrid&&onHybridMode&&<button disabled={disabled} onClick={onHybridMode}>课件骨架 + 录音补充</button>}{!!failedImports.length&&<button disabled={disabled} onClick={()=>onReview(failedImports[0].id)}>查看导入失败</button>}</div></section>;
}
