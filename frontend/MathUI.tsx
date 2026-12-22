import {Mark,Node as TiptapNode} from '@tiptap/core';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import type {RichNode} from './types';

const options={trust:false,strict:'ignore' as const,throwOnError:true,maxSize:5,maxExpand:500};
export function MathFormula({latex,display=false}:{latex:string;display?:boolean}){
  let html:string;try{html=katex.renderToString(latex,{...options,displayMode:display});}catch{return <code className="math-error">待确认公式：{latex}</code>;}
  return <span className={'note-math'+(display?' display-math':'')} role="math" aria-label={'公式 '+latex} title={latex} dangerouslySetInnerHTML={{__html:html}}/>;
}
const mathNode=(name:string,display:boolean)=>TiptapNode.create({
  name,group:display?'block':'inline',inline:!display,atom:true,
  addAttributes:()=>({latex:{default:''}}),
  parseHTML:()=>[{tag:'span[data-math="'+name+'"]',getAttrs:node=>({latex:(node as HTMLElement).getAttribute('data-latex')||''})}],
  renderHTML:({node})=>['span',{'data-math':name,'data-latex':node.attrs.latex},node.attrs.latex],
  addNodeView:()=>({node})=>{const dom=document.createElement('span');dom.className='note-math'+(display?' display-math':'');dom.setAttribute('role','math');dom.setAttribute('aria-label','公式 '+node.attrs.latex);dom.title='LaTeX：'+node.attrs.latex;try{dom.innerHTML=katex.renderToString(node.attrs.latex,{...options,displayMode:display});}catch{dom.textContent='待确认公式：'+node.attrs.latex;dom.classList.add('math-error');}return {dom};}
});
export const InlineMath=mathNode('inlineMath',false),BlockMath=mathNode('blockMath',true);
export const Subscript=Mark.create({name:'subscript',excludes:'superscript',parseHTML:()=>[{tag:'sub'}],renderHTML:()=>['sub',{},0]});
export const Superscript=Mark.create({name:'superscript',excludes:'subscript',parseHTML:()=>[{tag:'sup'}],renderHTML:()=>['sup',{},0]});
export function makeMathDocument(text:string):RichNode{
  const blocks:RichNode[]=[],regex=/\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|(?<!\\)\$([^$\n]+?)\$|\\\(([^\n]+?)\\\)/g;let inline:RichNode[]=[],cursor=0;
  const flush=()=>{blocks.push({type:'paragraph',...(inline.length?{content:inline}:{})});inline=[];};
  const append=(value:string)=>value.split('\n').forEach((line,i)=>{if(i)flush();if(line)inline.push({type:'text',text:line});});
  for(const match of text.matchAll(regex)){append(text.slice(cursor,match.index));const display=match[1]!==undefined||match[2]!==undefined,latex=match.slice(1).find(v=>v!==undefined)!;if(display){if(inline.length)flush();blocks.push({type:'blockMath',attrs:{latex:latex.trim()}});}else inline.push({type:'inlineMath',attrs:{latex:latex.trim()}});cursor=match.index!+match[0].length;}
  append(text.slice(cursor));if(inline.length||!blocks.length)flush();return {type:'doc',content:blocks};
}
export function FormattedText({text}:{text:string}){return <>{text.split(/(\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|(?<!\\)\$[^$\n]+?\$|\\\([^\n]+?\\\))/g).map((part,i)=>{const match=/^(?:\$\$([\s\S]+)\$\$|\\\[([\s\S]+)\\\]|\$([\s\S]+)\$|\\\(([\s\S]+)\\\))$/.exec(part);return match?<MathFormula key={i} latex={match.slice(1).find(x=>x!==undefined)!} display={match[1]!==undefined||match[2]!==undefined}/>:part;})}</>;}
