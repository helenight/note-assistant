import {useEffect,useRef,useState} from 'react';
import {ReactFlow,Background,Controls,Position,applyNodeChanges,type Node,type Edge,type ReactFlowInstance} from '@xyflow/react';
import {Download} from 'lucide-react';
import '@xyflow/react/dist/style.css';
import type {Course} from './types';

const api=window.noteAssistant;
type MapItem={id:string;parentId:string|null;title:string;blockId:string|null;lessonId?:string};

export function KnowledgeMapPage({course,revision,onError,onOpenCard}:{course:Course;revision:number;onError:(e:unknown)=>void;onOpenCard:(id:string)=>Promise<void>}){
  const [nodes,setNodes]=useState<Node[]>([]),[edges,setEdges]=useState<Edge[]>([]),[count,setCount]=useState(0),[collapsed,setCollapsed]=useState<Set<string>|null>(null);
  const positions=useRef<Record<string,{x:number;y:number}>>({}),folded=useRef(new Set<string>()),flow=useRef<ReactFlowInstance|null>(null);
  useEffect(()=>{const frame=requestAnimationFrame(()=>void flow.current?.fitView({padding:.12,maxZoom:1}));return()=>cancelAnimationFrame(frame);},[nodes.length,course.id]);
  useEffect(()=>{setCollapsed(null);},[course.id]);
  useEffect(()=>{let active=true;void Promise.all([api.request<{nodes:MapItem[]}>('card.map',{courseId:course.id}),api.request<Record<string,{x:number;y:number}>|null>('settings.get',{key:'map_positions:'+course.id})]).then(([map,saved])=>{
    if(!active)return;positions.current=saved||{};const values:Node[]=[],links:Edge[]=[];let row=0;
    const cardCount=map.nodes.filter(n=>n.blockId).length;folded.current=collapsed||new Set(cardCount>8?map.nodes.filter(n=>map.nodes.some(c=>c.parentId===n.id&&c.blockId)).map(n=>n.id):[]);
    const visit=(item:MapItem,depth:number):number=>{const allChildren=map.nodes.filter(n=>n.parentId===item.id),children=folded.current.has(item.id)?[]:allChildren;const ys=children.map(c=>visit(c,depth+1));const y=ys.length?ys.reduce((a,b)=>a+b,0)/ys.length:row++*78;
      const label=(allChildren.length?(folded.current.has(item.id)?'＋ ':'− '):'')+item.title+(allChildren.some(c=>c.blockId)?`（${allChildren.length}）`:'');
      values.push({id:item.id,position:collapsed?{x:depth*245,y}:saved?.[item.id]||{x:depth*245,y},data:{label,blockId:item.blockId,hasChildren:!!allChildren.length},style:{width:220,fontSize:14,borderColor:item.blockId?'#6e5aab':'#b7c2ce'},sourcePosition:Position.Right,targetPosition:Position.Left});if(item.parentId)links.push({id:'edge:'+item.id,source:item.parentId,target:item.id,type:'smoothstep'});return y;};
    const root=map.nodes.find(n=>n.parentId===null);if(root)visit(root,0);setNodes(values);setEdges(links);setCount(map.nodes.filter(n=>n.blockId).length);
  }).catch(onError);return()=>{active=false;};},[course.id,revision,course.lessons.length,collapsed]);
  return <div className="knowledge-map"><div className="map-caption"><span>{count?`课程知识体系 · ${count} 张卡片 · 点分组展开或收起，点卡片跳转笔记`:'生成知识卡片后，这里会自动形成课程导图。'}</span><button className="small" disabled={!count} onClick={()=>void api.exportFile('course',course.id,'freemind').catch(onError)}><Download size={14}/>导出 FreeMind</button></div>{count?<div className="flow-wrap"><ReactFlow onInit={instance=>{flow.current=instance;}} nodes={nodes} edges={edges} onNodesChange={changes=>setNodes(current=>applyNodeChanges(changes,current))} onNodeClick={(_e,node)=>{if(typeof node.data.blockId==='string')void onOpenCard(node.data.blockId);else if(node.data.hasChildren)setCollapsed(current=>{const next=new Set(current||folded.current);if(next.has(node.id))next.delete(node.id);else next.add(node.id);return next;});}} onNodeDragStop={(_e,node)=>{positions.current={...positions.current,[node.id]:node.position};void api.request('settings.save',{key:'map_positions:'+course.id,value:positions.current}).catch(onError);}} nodesConnectable={false} fitView fitViewOptions={{padding:.12,maxZoom:1}} minZoom={.15} maxZoom={2} proOptions={{hideAttribution:true}}><Background gap={24} color="#bcc4ce"/><Controls showInteractive={false}/></ReactFlow></div>:<div className="empty"><h2>课程思维导图</h2><p>本课程的章节、知识分组和卡片会随着笔记增加自动更新。</p></div>}</div>;
}
