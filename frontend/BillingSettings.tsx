import {useEffect, useState} from 'react';
import type {Settings} from './types';

const api=window.noteAssistant;
type Group={key:string|null;name:string;amount:number;percentage:number;articleCodes?:string[]};
type LessonShare={lessonId:string;title:string;estimate:number;jobs?:number;actual:number|null};
type Snapshot={month:string;currency:string;totalAmount:number;pretaxAmount?:number;taxAmount?:number;fetchedAt?:string;canAllocate?:boolean;byKey?:{groups:Group[]};byModel?:{groups:Group[]};local?:{total:number;lessons:LessonShare[]};allocation?:LessonShare[]};

export function BillingSettings({settings,onSaved,onError}:{settings:Settings;onSaved:(settings:Settings)=>void;onError:(error:unknown)=>void}){
  const [config,setConfig]=useState<{apiKeyId?:string}>({});
  const [hasKey,setHasKey]=useState(false),[snapshot,setSnapshot]=useState<Snapshot|null>(null);
  const [accessKeyId,setAccessKeyId]=useState(''),[secret,setSecret]=useState(''),[apiKeyId,setApiKeyId]=useState('');
  const [month,setMonth]=useState(new Date(Date.now()+8*3600*1000).toISOString().slice(0,7));
  const [busy,setBusy]=useState(false),[notice,setNotice]=useState('');
  useEffect(()=>{let active=true;void api.billingRead().then(result=>{if(!active)return;setConfig(result.config||{});setHasKey(!!result.hasKey);setApiKeyId(result.config?.apiKeyId||'');setSnapshot((result.snapshot as Snapshot|null)||null);}).catch(()=>{});return()=>{active=false;};},[]);
  async function saveAndSync(){
    setBusy(true);setNotice('');
    try{
      const saved=await api.billingSave({accessKeyId,accessKeySecret:secret,apiKeyId});
      setHasKey(!!saved.hasKey);setAccessKeyId('');setSecret('');
      const result=await api.billingSync({month}) as unknown as Snapshot;setSnapshot(result);setNotice('账单已同步。');
    }catch(error){onError(error);}finally{setBusy(false);}
  }
  const symbol=snapshot?.currency==='USD'?'$':snapshot?.currency&&snapshot.currency!=='CNY'?snapshot.currency+' ':'¥';
  const money=(value:number)=>`${symbol}${Number(value||0).toFixed(2)}`;
  return <section className="settings-section billing-settings">
    <h3>账单同步（可选）</h3>
    <p className="modal-hint">用阿里云只读 RAM AccessKey 查询本月百炼实际账单。它不是现在的百炼 API Key，只保存在本机并加密；不填也可以继续使用本地估算。账单入口在新版百炼控制台「模型 &gt; 管理及费用 &gt; 费用用量」。</p>
    <label>AccessKey ID<input value={accessKeyId} onChange={e=>setAccessKeyId(e.target.value)} placeholder={hasKey?'已保存；留空保留原密钥':'填写只读 RAM AccessKey ID'} autoComplete="off"/></label>
    <label>AccessKey Secret<input type="password" value={secret} onChange={e=>setSecret(e.target.value)} placeholder={hasKey?'已加密保存；留空保留原密钥':'填写只读 RAM AccessKey Secret'} autoComplete="off"/></label>
    <label>API Key ID（可选）<input value={apiKeyId} onChange={e=>setApiKeyId(e.target.value)} placeholder="只统计本应用这个 Key；留空统计整个百炼产品"/></label>
    <label>账单月份<input type="month" value={month} onChange={e=>setMonth(e.target.value)}/></label>
    <div className="review-buttons"><button className="primary" disabled={busy||(!hasKey&&(!accessKeyId.trim()||!secret.trim()))} onClick={()=>void saveAndSync()}>{busy?'同步中…':'保存密钥并同步账单'}</button></div>
    {notice&&<p role="status" className="modal-hint">{notice}</p>}
    {snapshot&&<div className="billing-actual">
      <p className="budget-preview"><span>百炼实际账单 · {snapshot.month}<strong>{money(snapshot.totalAmount)}</strong></span>{snapshot.fetchedAt&&<span className="muted">同步于 {new Date(snapshot.fetchedAt).toLocaleString('zh-CN')}</span>}</p>
      {!!snapshot.byModel?.groups?.length&&<details><summary>按模型拆分</summary>{snapshot.byModel.groups.map((group,index)=><p key={index}>{group.name}：{money(group.amount)}</p>)}</details>}
      {!!snapshot.byKey?.groups?.length&&<details><summary>按 API Key 拆分</summary>{snapshot.byKey.groups.map((group,index)=><p key={index}>{group.name||group.key||'未命名'}：{money(group.amount)}</p>)}</details>}
      {!!snapshot.allocation?.length&&<div className="billing-allocation"><strong>按本机用量分摊到课次</strong>{snapshot.allocation.map(item=><p key={item.lessonId}>{item.title}：{item.actual==null?'未分摊':'实际分摊 '+money(item.actual)} <span className="muted">（本地估算 {money(item.estimate)}）</span></p>)}</div>}
      {!snapshot.canAllocate&&<p className="modal-hint">账单里没有指定 API Key，且包含多个 Key；为避免把其他应用的消费算到本课，暂不按课次分摊，只显示本地估算。填写本应用 API Key ID 后可分摊。</p>}<p className="modal-hint">账单是按产品/API Key 返回的月度金额，不能直接按课次拆分；课次金额是按本机记录的 token 用量比例分摊。账单通常延迟约 24 小时，最终金额以次月 3 日后账单为准。</p>
    </div>}
  </section>;
}
