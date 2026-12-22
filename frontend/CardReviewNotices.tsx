import {Pencil} from 'lucide-react';
type Notice={quote:string;reason:string;code?:string};
export function CardReviewNotices({items,onEdit,disabled}:{items:Notice[];onEdit:()=>void;disabled?:boolean}){
  const deferred=items.filter(n=>n.code==='pending-figure-caption'&&!n.quote);
  const historical=items.filter(n=>n.code==='legacy-scope-policy');
  const local=items.filter(n=>!deferred.includes(n)&&!historical.includes(n));
  return <>{local.length>0&&<details className="focus-reason"><summary>局部核验提示 · 可直接修改</summary><button className="small" disabled={disabled} onClick={onEdit}><Pencil size={13}/>修改此卡</button>{local.map((n,i)=><div key={i}>{n.quote&&<blockquote>{n.quote}</blockquote>}<p>{n.reason}</p></div>)}</details>}{historical.length>0&&<details className="focus-reason reference-candidates"><summary>旧版范围检查记录 · 不阻塞使用</summary><p>这些记录按旧版“需要逐字口播”规则产生。现允许正式课件提供对应主题的内容；原判断保留供追溯，不代表新规则下的失败，也不等于已经重新核实。</p><button className="small" disabled={disabled} onClick={onEdit}><Pencil size={13}/>修改此卡</button>{historical.map((n,i)=><p key={i}>{n.reason}</p>)}</details>}{deferred.length>0&&<details className="focus-reason reference-candidates" style={{background:'#edf3f7',borderColor:'#c4d0da',color:'#536b7d'}}><summary>参考图示：{deferred.length} 项候选未纳入正文</summary><p>这些参考记录仍保留，未作为笔记结论加入。可通过本卡“出处”对照原资料。</p>{deferred.map((n,i)=><p key={i}>{n.reason}</p>)}</details>}</>;
}
