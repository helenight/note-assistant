import {Fragment} from 'react';
import {CardFigure} from './CardFigures';
import {MathFormula,makeMathDocument} from './MathUI';
import {InlineText} from './Formatting';
import type {Block,RichNode} from './types';

const CALLOUT_FIELDS=['terms','example','confusion','links','doubts'];
function calloutClass(field:string){return CALLOUT_FIELDS.includes(field)?'note-callout note-callout-'+field:undefined;}
function flowParts(node:RichNode){
  const parts=contentText(node).split(/\s*(?:→|⇒|->)\s*/).map(part=>part.trim()).filter(Boolean);
  return parts.length>1?parts:null;
}

export function contentText(node:RichNode):string{
  return node.type==='noteFigure'?String(node.attrs?.caption||'资料配图'):['inlineMath','blockMath'].includes(node.type)?'$'+String(node.attrs?.latex||'')+'$':node.type==='text'?node.text||'':(node.content||[]).map(contentText).join(node.type==='doc'?'\n':'');
}

export function makeDocument(text:string):RichNode{return makeMathDocument(text);}

export function RichContent({node}:{node:RichNode}){
  const blockId=typeof node.attrs?.blockId==='string'?node.attrs.blockId:'';
  const anchor=blockId?{id:'note-block-'+blockId,'data-block-id':blockId}:{};
  if(node.type==='noteFigure')return <CardFigure node={node}/>;
  if(node.type==='noteCues')return <aside className="note-cue" {...anchor}><h3>{String(node.attrs?.title||'回忆线索')}</h3><div className="note-cue-content">{(node.content||[]).map((child,i)=><RichContent key={i} node={child}/>)}</div></aside>;
  if(node.type==='noteDetails')return <details className="note-details"><summary>{String(node.attrs?.title||'详细说明')}</summary><div className="note-details-content">{(node.content||[]).map((child,i)=><RichContent key={i} node={child}/>)}</div></details>;
  if(['inlineMath','blockMath'].includes(node.type))return <MathFormula latex={String(node.attrs?.latex||'')} display={node.type==='blockMath'}/>;
  if(node.type==='text')return <InlineText text={node.text||''} marks={node.marks}/>;
  const field=typeof node.attrs?.field==='string'?node.attrs.field:'';
  const callout=calloutClass(field);
  if(node.type==='paragraph'&&field==='flow'){
    const parts=flowParts(node);
    if(parts)return <p className="note-flow" {...anchor}>{parts.map((part,i)=><Fragment key={i}>{i>0&&<span className="note-flow-arrow" aria-hidden="true">→</span>}<span className="note-flow-node">{part}</span></Fragment>)}</p>;
  }
  const children=(node.content||[]).map((child,i)=><RichContent key={i} node={child}/>);
  if(node.type==='table')return <table className="study-note-table" {...anchor}><tbody>{children}</tbody></table>;
  if(node.type==='tableRow')return <tr>{children}</tr>;
  if(node.type==='tableCell')return <td>{children}</td>;
  if(node.type==='tableHeader')return <th>{children}</th>;
  if(node.type==='paragraph')return <p className={callout} {...anchor}>{children.length?children:<br/>}</p>;
  if(node.type==='heading')return <h3 {...anchor}>{children}</h3>;
  if(node.type==='bulletList')return <ul className={callout} {...anchor}>{children}</ul>;
  if(node.type==='orderedList')return <ol className={callout} {...anchor}>{children}</ol>;
  if(node.type==='listItem')return <li>{children}</li>;
  if(node.type==='blockquote')return <blockquote {...anchor}>{children}</blockquote>;
  if(node.type==='codeBlock')return <pre {...anchor}>{children}</pre>;
  if(node.type==='hardBreak')return <br/>;
  if(node.type==='horizontalRule')return <hr/>;
  return <>{children}</>;
}

function blockHeadings(node:RichNode):{id:string;text:string}[]{
  const result:{id:string;text:string}[]=[];
  const walk=(value:RichNode)=>{
    if(value.type==='heading'){
      const text=contentText(value).trim();
      if(text)result.push({id:typeof value.attrs?.blockId==='string'?value.attrs.blockId:'',text});
      return;
    }
    for(const child of value.content||[])walk(child);
  };
  walk(node);
  return result;
}

export function OutlineBlocks({block,onJump}:{block:Block;onJump:(blockId:string)=>void}){
  const headings=blockHeadings(block.content);
  if(!headings.length)return null;
  return <div className="outline-subitems">{headings.map((item,index)=><button key={(item.id||'heading')+index} className="outline-subitem" onClick={()=>item.id&&onJump(item.id)} disabled={!item.id}>{item.text}</button>)}</div>;
}
