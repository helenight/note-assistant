import {Fragment,type ReactNode} from 'react';
import type {RichNode} from './types';

type Mark={type:string;attrs?:Record<string,unknown>};
type Piece={text:string;marks:Mark[]};
type Rule={re:RegExp;mark?:string;html?:boolean};

// The note writer emits LaTeX-ish inline markers without `$...$` and ordinary
// Markdown emphasis. These are formatting, not text the reader should see.
const RULES:Rule[]=[
  {re:/\*\*(.+?)\*\*/s,mark:'bold'},
  {re:/(?<![\w*])\*(?!\*)(.+?)(?<!\*)\*(?!\*)/s,mark:'italic'},
  {re:/(?<![\w])_(?!\{)(.+?)_(?![\w])/s,mark:'italic'},
  {re:/_\{([^{}\n]+)\}/,mark:'subscript'},
  {re:/\^\{([^{}\n]+)\}/,mark:'superscript'},
  {re:/`([^`\n]+)`/,mark:'code'},
  {re:/<(sub|sup|em|i|strong|b|u|s)>(.*?)<\/\1>/is,html:true},
];
const HTML_MARKS:Record<string,string>={sub:'subscript',sup:'superscript',em:'italic',i:'italic',strong:'bold',b:'bold',u:'underline',s:'strike'};

function mergePieces(pieces:Piece[]):Piece[]{
  const merged:Piece[]=[];
  for(const piece of pieces){
    if(!piece.text)continue;
    const previous=merged[merged.length-1];
    if(previous&&JSON.stringify(previous.marks)===JSON.stringify(piece.marks))previous.text+=piece.text;
    else merged.push({text:piece.text,marks:[...piece.marks]});
  }
  return merged;
}

function scan(text:string,marks:Mark[],out:Piece[]):void{
  if(!text)return;
  if(marks.some(mark=>mark.type==='code')){out.push({text,marks:[...marks]});return;}
  let best:{match:RegExpExecArray;rule:Rule}|null=null;
  for(const rule of RULES){
    const match=rule.re.exec(text);
    if(match&&(best===null||match.index<best.match.index))best={match,rule};
  }
  if(!best){out.push({text,marks:[...marks]});return;}
  const {match,rule}=best;
  if(match.index)out.push({text:text.slice(0,match.index),marks:[...marks]});
  if(rule.html){
    const parsed=HTML_MARKS[match[1].toLowerCase()];
    if(parsed)scan(match[2],[...marks,{type:parsed}],out);
    else scan(match[2],marks,out);
  }else if(rule.mark==='subscript'||rule.mark==='superscript'){
    out.push({text:match[1],marks:[...marks,{type:rule.mark}]});
  }else if(rule.mark){
    scan(match[1],[...marks,{type:rule.mark}],out);
  }
  scan(text.slice(match.index+match[0].length),marks,out);
}

export function parseInline(text:string,baseMarks:Mark[]=[]):Piece[]{
  const out:Piece[]=[];
  scan(String(text||''),baseMarks,out);
  return mergePieces(out);
}

function wrap(value:ReactNode,mark:Mark,key:number):ReactNode{
  switch(mark.type){
    case 'subscript':return <sub key={key}>{value}</sub>;
    case 'superscript':return <sup key={key}>{value}</sup>;
    case 'bold':return <strong key={key}>{value}</strong>;
    case 'italic':return <em key={key}>{value}</em>;
    case 'underline':return <u key={key}>{value}</u>;
    case 'strike':return <s key={key}>{value}</s>;
    case 'code':return <code key={key}>{value}</code>;
    case 'highlight':return <mark key={key}>{value}</mark>;
    case 'aiHighlight':return <mark data-ai="true" key={key}>{value}</mark>;
    case 'link':return <a key={key} href={String(mark.attrs?.href||'')}>{value}</a>;
    default:return value;
  }
}

export function InlineText({text,marks=[]}:{text:string;marks?:Mark[]}){
  return <>{parseInline(text,marks).map((piece,index)=>{
    let value:ReactNode=piece.text;
    piece.marks.forEach((mark,markIndex)=>{value=wrap(value,mark,index*100+markIndex);});
    return <Fragment key={index}>{value}</Fragment>;
  })}</>;
}

function textNodes(text:string,marks:Mark[]):RichNode[]{
  return parseInline(text,marks).map(piece=>({type:'text',text:piece.text,...(piece.marks.length?{marks:piece.marks}:{})}));
}

// Tiptap shows the stored JSON literally. Convert inline notation to native
// marks before the editor opens, so editing an older card also shows CO₂ and
// italics instead of `CO_{2}` and `*...*`. Only the in-memory editor copy is
// changed; the saved note is untouched until the person edits and saves it.
export function normalizeRichContent(node:RichNode):RichNode{
  if(!node||typeof node!=='object')return node;
  if(node.type==='text'||['inlineMath','blockMath','noteFigure','codeBlock'].includes(node.type))return node;
  if(!node.content)return node;
  const content:RichNode[]=[];
  for(const child of node.content){
    if(child.type==='text')content.push(...textNodes(child.text||'',child.marks||[]));
    else content.push(normalizeRichContent(child));
  }
  return {...node,content};
}
