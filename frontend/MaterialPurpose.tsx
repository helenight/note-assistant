import {useState} from 'react';
import type {LessonData,Material,MaterialRole,MaterialScope,MaterialUse} from './types';

const useGroups:{title:string;hint:string;keys:(keyof MaterialUse)[]}[]=[
  {title:'结构依据',hint:'决定章节层级和先后顺序',keys:['scope','order']},
  {title:'内容核对',hint:'用于校正文字、图表和补充内容',keys:['terms','figures','tables','examples','exercises','enrichment']},
];
const useLabels:[keyof MaterialUse,string][]=[
  ['scope','决定范围'],['order','决定顺序'],['terms','术语核对'],['figures','图表'],
  ['tables','表格'],['examples','例子'],['exercises','习题'],['enrichment','教材补充'],
];

const defaults:(role:string)=>{use:MaterialUse;scope:MaterialScope}=role=>{
  const base={scope:false,order:false,terms:false,figures:false,tables:false,examples:false,exercises:false,enrichment:false};
  const whole={mode:'whole' as const,pages:[],chapters:[],topicKeys:[],excludedPages:[]};
  if(role==='lecture')return{use:{...base,scope:true,order:true},scope:whole};
  if(role==='textbook')return{use:{...base,order:true,terms:true},scope:whole};
  if(role==='courseware')return{use:{...base,terms:true,figures:true,tables:true},scope:{...whole,mode:'topic-linked'}};
  if(role==='reference')return{use:{...base,terms:true},scope:whole};
  return{use:base,scope:whole};
};

export function purposeName(material:Material){
  const role=material.materialRole?.displayRole||(material.materialRole?.role==='lecture'?'lecture':material.materialRole?.role==='textbook'?'textbook':material.materialRole?.contentAuthority==='courseware'?'courseware':material.materialRole?.role==='ignore'?'ignore':'reference');
  return role==='lecture'?'课堂主源':role==='textbook'?'教材':role==='courseware'?'正式课件':role==='ignore'?'不使用':'参考资料';
}

function parsePages(text:string){
  const result:number[]=[];
  for(const part of text.replace(/，/g,',').split(',')){
    const value=part.trim();if(!value)continue;
    if(/^\d+$/.test(value))result.push(Number(value));
    else if(/^\d+\s*-\s*\d+$/.test(value)){
      const [start,end]=value.split('-').map(Number);
      if(start>=1&&end>=start&&end-start<=2000)for(let page=start;page<=end;page++)result.push(page);
    }
  }
  return [...new Set(result)].sort((a,b)=>a-b).slice(0,2000);
}

export function MaterialPurpose({material,disabled,onSaved,onError}:{material:Material;disabled:boolean;onSaved:(data:LessonData)=>void;onError:(error:unknown)=>void}){
  const purpose=material.materialRole,report=material.usageReport;
  const [choice,setChoice]=useState<MaterialRole['choice']>(purpose?.choice||'auto');
  const initial=defaults(purpose?.displayRole||purpose?.role||'reference');
  const [use,setUse]=useState<MaterialUse>({...initial.use,...(purpose?.use||{})});
  const [scope,setScope]=useState<MaterialScope>({...initial.scope,...(purpose?.scope||{})});
  const [pages,setPages]=useState((purpose?.scope?.pages||[]).join(','));
  const [chapters,setChapters]=useState((purpose?.scope?.chapters||[]).join('、'));
  const [primary,setPrimary]=useState(!!purpose?.primary);
  const [note,setNote]=useState(purpose?.note||'');
  const [saving,setSaving]=useState(false),[notice,setNotice]=useState('');

  async function changeChoice(next:MaterialRole['choice']){
    const nextDefaults=defaults(next==='auto'?purpose?.displayRole||'reference':next);
    setChoice(next);setUse(nextDefaults.use);setScope(nextDefaults.scope);setPages('');setChapters('');setSaving(true);setNotice('');
    try{
      onSaved(await window.noteAssistant.request<LessonData>('material.role_set',{materialId:material.id,role:next,use:nextDefaults.use,scope:nextDefaults.scope,primary,note,expectedVersion:purpose?.version||0}));
      setNotice('资料用途已保存。可继续调整使用方式后再次保存。');
    }catch(error){onError(error);setChoice(purpose?.choice||'auto');}finally{setSaving(false);}
  }

  async function save(){
    setSaving(true);setNotice('');
    try{
      const nextScope:MaterialScope={...scope,mode:scope.mode,pages:parsePages(pages),chapters:chapters.split(/[、,，]/).map(s=>s.trim()).filter(Boolean),topicKeys:scope.topicKeys||[],excludedPages:scope.excludedPages||[]};
      onSaved(await window.noteAssistant.request<LessonData>('material.role_set',{materialId:material.id,role:choice,use,scope:nextScope,primary,note,expectedVersion:purpose?.version||0}));
      setNotice('资料使用方式已保存。之后生成按当前设置整理；已生成的正文和个人补充保留。');
    }catch(error){onError(error);}finally{setSaving(false);}
  }

  async function togglePage(label:string){
    const number=Number((label.match(/\d+/)||[])[0]);if(!number||saving)return;
    const excluded=new Set(scope.excludedPages||[]);
    if(excluded.has(number))excluded.delete(number);else excluded.add(number);
    const nextScope:MaterialScope={...scope,excludedPages:[...excluded].sort((a,b)=>a-b)};
    setScope(nextScope);setSaving(true);setNotice('');
    try{
      onSaved(await window.noteAssistant.request<LessonData>('material.role_set',{materialId:material.id,role:choice,use,scope:{...nextScope,pages:parsePages(pages),chapters:chapters.split(/[、,，]/).map(s=>s.trim()).filter(Boolean)},primary,note,expectedVersion:purpose?.version||0}));
      setNotice(number&&excluded.has(number)?`已排除第 ${number} 页，之后生成不再使用这一页。`:`已恢复第 ${number} 页。`);
    }catch(error){onError(error);}finally{setSaving(false);}
  }

  const reviewed=report?.reviewedSegments??material.segments.filter(s=>s.reviewed).length;
  const total=report?.totalSegments??material.segments.length;
  const pageCount=report?.pageCount??0,usedPages=report?.usedPages?.length??0;
  const isLecture=choice==='lecture'||(choice==='auto'&&purposeName(material)==='课堂主源');
  return <div className="material-purpose" aria-label="资料使用设置">
    <div className="purpose-heading">
      <div className="purpose-role">
        <label>资料用途<select aria-label="资料用途" value={choice} disabled={disabled||saving} onChange={e=>changeChoice(e.target.value as MaterialRole['choice'])}>
          <option value="auto">自动判断：{purposeName(material)}</option>
          <option value="lecture">课堂主源 · 决定讲什么与顺序</option>
          <option value="textbook">教材 · 章节层级、分点顺序与术语</option>
          <option value="courseware">正式课件 · 术语、图表与页内细节</option>
          <option value="reference">参考资料 · 术语核对，默认不扩写</option>
          <option value="ignore">不使用 · 不进入生成</option>
        </select></label>
        <span className={'purpose-badge '+(choice==='lecture'?'lecture':choice==='textbook'?'textbook':choice==='ignore'?'ignored':'reference')}>{purposeName(material)}</span>
      </div>
      <small>{reviewed}/{total} 段已确认{pageCount?` · ${usedPages}/${pageCount} 页已用于笔记`:''}</small>
    </div>
    <div className="purpose-grid">
      <div className="purpose-uses">
        {useGroups.map(group=><section className="purpose-use-group" key={group.title}>
          <div className="purpose-group-title"><strong>{group.title}</strong><span>{group.hint}</span></div>
          <div className="purpose-use-options">{group.keys.map(key=><label key={key} className="purpose-check"><input type="checkbox" checked={!!use[key]} disabled={disabled||saving||choice==='ignore'} onChange={e=>setUse({...use,[key]:e.target.checked})}/><span>{useLabels.find(([value])=>value===key)?.[1]||key}</span></label>)}</div>
        </section>)}
      </div>
      <div className="purpose-scope">
        <label>使用范围<select aria-label="资料使用范围" value={scope.mode} disabled={disabled||saving||choice==='ignore'} onChange={e=>setScope({...scope,mode:e.target.value as MaterialScope['mode']})}>
          <option value="whole">整份资料</option>
          <option value="pages">仅指定页</option>
          <option value="chapters">仅指定章节</option>
          <option value="topic-linked">仅关联主题页</option>
        </select></label>
        {scope.mode==='pages'&&<label>页码<input value={pages} disabled={disabled||saving} onChange={e=>setPages(e.target.value)} placeholder="如 1-5,8"/></label>}
        {scope.mode==='chapters'&&<label>章节<input value={chapters} disabled={disabled||saving} onChange={e=>setChapters(e.target.value)} placeholder="如 第五章、第六章"/></label>}
        {isLecture&&<label className="purpose-check purpose-primary"><input type="checkbox" checked={primary} disabled={disabled||saving} onChange={e=>setPrimary(e.target.checked)}/><span>作为本课主转写</span></label>}
        <label>备注<input value={note} disabled={disabled||saving} onChange={e=>setNote(e.target.value)} placeholder="例如：老师发的课件，只用讲过的页"/></label>
      </div>
    </div>
    {report?.unusedReason&&<p className="purpose-warning">未使用原因：{report.unusedReason}{report.duplicateOf?'；可在上方选择“不使用”或保留一份。':''}</p>}
    {!!report?.pageMap?.length&&<details className="page-map"><summary>页面地图 · 已用 {usedPages}/{pageCount} 页 · 已排除 {report.excludedPages?.length||0} 页</summary><div className="page-map-grid">{report.pageMap.map(page=><button type="button" key={page.page} className={(page.excluded?'excluded ':page.used?'used':'')} disabled={disabled||saving} title={(page.reason?page.reason+' · ':'')+(page.topics.length?page.topics.join('、'):page.excluded?'已排除，不参与生成':'尚未被知识卡引用')} onClick={()=>void togglePage(page.page)}>{page.page}{page.excluded?' ✕':page.used?' ✓':''}</button>)}</div><p>点页码可排除老师没讲的页；排除后不进入生成，再点一次恢复。“✓”表示该页至少被一张知识卡引用{report.pageMap.some(page=>page.reason)?'；悬停可看参考页命中原因':''}。</p></details>}
    <div className="purpose-actions"><button className="small primary" disabled={disabled||saving} onClick={()=>void save()}>{saving?'保存中…':'保存使用方式'}</button>{notice&&<span role="status">{notice}</span>}</div>
    <details className="purpose-help"><summary>每种资料用途怎么工作</summary><p>课堂主源决定讲什么和顺序；教材只提供章节层级、分点顺序和术语，不补写老师没讲的内容；正式课件只补充对应主题的术语、图表和页内细节；参考资料默认只核对术语。录音与课件都是正式课堂内容。教材和正式课件不会被自动判断，导入的文档先作为参考资料，请在这里手动选择。</p></details>
  </div>;
}
