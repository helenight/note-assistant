import {useMemo} from 'react';
import {Sparkles} from 'lucide-react';
import {formatTime} from './TimeLabel';
import {FormattedText} from './MathUI';
import {InlineText} from './Formatting';
import type {CloudJob, Lesson} from './types';
import './reading-compact.css';

type StudyLink={to?:string;type?:string;reason?:string};
type StudyBlock={key?:string;title?:string;links?:StudyLink[]};
type SummaryItem={title:string;text:string};
type Comparison={title:string;columns:string[];rows:string[][]};
type CoverageUnit={id?:string;label?:string;interval?:string;noteKeys?:string[];status?:string;reason?:string};
type Coverage={rate?:number;coveredSegments?:number;totalSegments?:number;omittedSegments?:number;units?:CoverageUnit[];missingPoints?:{term:string;locations?:string[]}[]};
type StudyQuality={workflow?:string;coverage?:Coverage;extras?:Record<string,number>};

function normalized(value:string){return value.replace(/\s+/g,'').replace(/[：:]/g,'');}
function stripNumber(value:string){return value.replace(/^\s*\d+[.、]\s*/,'').trim();}
function lines(value:string){return value.split('\n').map(line=>line.trim()).filter(Boolean);}

function parseNavigation(text:string){
  let throughline='',coreQuestion='';
  const questions:string[]=[];
  for(const line of lines(text)){
    if(/^核心问题[：:]/.test(line)){coreQuestion=line.replace(/^核心问题[：:]\s*/,'');continue;}
    if(/^\d+[.、]\s*/.test(line)){questions.push(stripNumber(line));continue;}
    if(!throughline&&!questions.length)throughline=line;
  }
  return {throughline,coreQuestion,questions};
}
function parseReview(text:string){
  return lines(text).map(line=>{
    const match=line.match(/^(.+?)（(\d+)\s*分钟）[：:]\s*(.*)$/);
    return match?{stage:match[1],minutes:match[2],task:match[3]}:{stage:'',minutes:'',task:line};
  });
}
function tableCells(line:string){
  return line.trim().replace(/^\|/,'').replace(/\|$/,'').split('|').map(cell=>cell.trim());
}
function parseMarkdownTables(text:string):Comparison[]{
  const rows=text.split('\n'),out:Comparison[]=[];
  for(let index=0;index<rows.length;index++){
    if(!/^\s*\|/.test(rows[index]))continue;
    if(!/^\s*\|?\s*:?-{2,}/.test(rows[index+1]||''))continue;
    let title='';
    for(let cursor=index-1;cursor>=0;cursor--){
      const value=rows[cursor].trim();
      if(!value)continue;
      if(value.startsWith('##')||value.startsWith('|'))break;
      title=value;break;
    }
    const columns=tableCells(rows[index]),body:string[][]=[];
    let cursor=index+2;
    for(;cursor<rows.length&&/^\s*\|/.test(rows[cursor]);cursor++){
      const cells=tableCells(rows[cursor]);
      if(cells.some(Boolean))body.push(cells);
    }
    if(columns.length>=2&&body.length)out.push({title:title||'横向对比',columns,rows:body});
    index=cursor-1;
  }
  return out;
}
function comparisonTables(summary:SummaryItem[]){
  const explicit=summary.find(item=>item.title==='横向对比');
  if(!explicit)return [];
  const seen=new Set<string>();
  return parseMarkdownTables(explicit.text).filter(table=>{
    const key=normalized(table.title)+'\u0000'+table.columns.join('\u0000');
    if(seen.has(key))return false;
    seen.add(key);return true;
  });
}
function confusionParts(value:string){
  const match=value.match(/错误理解[：:]\s*(.*?)\s*→\s*正确理解[：:]\s*(.*?)(?:\s*→\s*为什么[：:]\s*(.*))?$/s);
  return match?{wrong:match[1],right:match[2],why:match[3]||''}:null;
}

function StudyText({text}:{text:string}){
  const parts=String(text||'').split(/(\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|(?<!\\)\$[^$\n]+?\$|\\\([^\n]+?\\\))/g);
  return <>{parts.map((part,index)=>/^(?:\$\$[\s\S]+\$\$|\\\[[\s\S]+\\\]|\$[^$\n]+\$|\\\([^\n]+\\\))$/.test(part)?<FormattedText key={index} text={part}/>:<InlineText key={index} text={part}/>)}</>;
}
function StudyTable({columns,rows}:{columns:string[];rows:string[][]}){
  return <div className="study-table-wrap"><table className="study-note-table"><thead><tr>{columns.map((column,index)=><th key={index}><StudyText text={column}/></th>)}</tr></thead><tbody>{rows.map((row,rowIndex)=><tr key={rowIndex}>{columns.map((_,cellIndex)=><td key={cellIndex}><StudyText text={row[cellIndex]||''}/></td>)}</tr>)}</tbody></table></div>;
}

function Navigation({item,blocks,byKey}:{item?:SummaryItem;blocks:StudyBlock[];byKey:Map<string,{block:StudyBlock;index:number}>}){
  const navigation=item?parseNavigation(item.text):{throughline:'',coreQuestion:'',questions:[]};
  const links=blocks.flatMap(block=>(block.links||[]).map(link=>({block,link}))).filter(item=>item.link.to&&byKey.has(item.link.to));
  if(!navigation.coreQuestion&&!navigation.questions.length&&!blocks.length)return null;
  return <details className="study-section study-overview">
    <summary><h2>本课导航</h2></summary>
    <div className="study-nav-grid">
      {navigation.coreQuestion&&<div className="study-nav-card"><h3>核心问题</h3><p><StudyText text={navigation.coreQuestion}/></p></div>}
      {!!navigation.questions.length&&<div className="study-nav-card"><h3>问题链</h3><ol>{navigation.questions.map((question,index)=><li key={index}><StudyText text={question}/></li>)}</ol></div>}
    </div>
    {!!blocks.length&&<div className="study-nav-grid study-nav-grid-list">
      <div className="study-nav-card"><h3>目录</h3><ol className="study-toc">{blocks.map((block,index)=><li key={index}>N{index+1} · {block.title||'知识卡片'}</li>)}</ol></div>
      {!!links.length&&<div className="study-nav-card"><h3>笔记之间的关系</h3><ul className="study-relations">{links.map(({link},index)=>{const target=byKey.get(link.to!)!;return <li key={index}>N{target.index+1} {target.block.title}：{link.reason||link.type||'与当前卡片相关'}</li>;})}</ul></div>}
    </div>}
  </details>;
}

function CoverageSection({item,quality,byKey}:{item?:SummaryItem;quality?:StudyQuality;byKey:Map<string,{block:StudyBlock;index:number}>}){
  const coverage=quality?.coverage;
  const units=(coverage?.units||[]).slice(0,200);
  const missing=coverage?.missingPoints||[];
  if(!item&&!coverage)return null;
  const labelOf=(unit:CoverageUnit)=>(unit.noteKeys||[]).map(key=>{const target=byKey.get(key);return target?'N'+(target.index+1):'';}).filter(Boolean).join('、')||'—';
  return <section className="study-section">
    <h2>覆盖与出处</h2>
    {!!coverage&&<p className="study-coverage-line">已关联 {coverage.coveredSegments??0}/{coverage.totalSegments??0} 段（{((coverage.rate??0)*100).toFixed(1)}%）{!!coverage.omittedSegments&&` · 明确省略 ${coverage.omittedSegments} 段`}</p>}
    {!!missing.length&&<><p>以下名称出现在课堂资料中，正文可能缺少讲解或使用了其他叫法。</p>
      <StudyTable columns={['待检查的名称','课堂位置']} rows={missing.map(point=>[point.term,point.locations?.join('、')||'—'])}/></>}
    {!!units.length&&<StudyTable columns={['课堂片段','对应笔记','状态']} rows={units.map(unit=>[unit.interval||unit.label||'',labelOf(unit),unit.status==='omitted'?'明确省略':unit.status==='unassigned'?'未归属':unit.status==='partial'?'部分关联':'已关联'])}/>}
    {!units.length&&item&&<div className="study-coverage-text">{lines(item.text).map((line,index)=><p key={index}><StudyText text={line}/></p>)}</div>}
  </section>;
}

export function StudyPack({lesson,courseName,job,summaryJob,onLaunch}:{lesson:Lesson;courseName:string;job:CloudJob|null;summaryJob:CloudJob|null;onLaunch:(params:Record<string,unknown>)=>Promise<void>}){
  const active=summaryJob||job;
  const summary=useMemo<SummaryItem[]>(()=>((active?.result?.summary||[]) as SummaryItem[]),[active?.id,active?.result?.summary]);
  const blocks=useMemo<StudyBlock[]>(()=>((job?.result?.blocks||[]) as StudyBlock[]).filter(block=>block&&(block.title||block.key)),[job?.id,job?.result?.blocks]);
  const byKey=useMemo(()=>new Map(blocks.map((block,index)=>[block.key||'n'+(index+1),{block,index}])),[blocks]);
  const navigation=summary.find(item=>item.title==='本课导航');
  const synthesis=summary.find(item=>item.title==='本课总结');
  const confusions=summary.find(item=>item.title==='常见混淆');
  const review=summary.find(item=>item.title==='复习计划');
  const coverage=summary.find(item=>item.title==='覆盖与出处');
  const comparisons=useMemo(()=>comparisonTables(summary),[summary]);
  const quality=(active?.result?.quality||job?.result?.quality) as StudyQuality|undefined;
  const generated=active?.progress?.updatedAt||active?.created;
  const count=blocks.length;
  const throughline=navigation?parseNavigation(navigation.text).throughline:'';
  if(!active)return <div className="study-pack"><header className="study-cover"><div className="study-cover-top"><h1>{lesson.title}</h1><button className="primary" onClick={()=>void onLaunch({action:'summary',lessonId:lesson.id})}><Sparkles size={15}/>生成复习摘要</button></div><div className="study-subtitle">{courseName||'本课学习包'}</div></header><div className="study-empty"><p className="muted">先确认资料，再生成摘要。生成详细笔记时也会同时生成一份学习包。</p></div></div>;
  return <div className="study-pack">
    <header className="study-cover">
      <div className="study-cover-top"><h1>{lesson.title}</h1><button className="primary" title="只更新本页的摘要、复习计划与覆盖说明，不改写详细笔记" onClick={()=>void onLaunch({action:'summary',lessonId:lesson.id})}><Sparkles size={15}/>重新生成摘要</button></div>
      <div className="study-subtitle">{courseName||'本课学习包'}</div>
      {throughline&&<div className="study-throughline"><strong>一句话主线：</strong><StudyText text={throughline}/></div>}
      {active.stale&&<div className="warning">资料或笔记已经修改，学习包需要重新生成。</div>}
      <details className="study-meta-details">
        <summary>生成范围与原则</summary>
        <div className="study-meta">
          <div><b>生成</b>{generated?formatTime(generated):'已保存'}</div>
          <div><b>全课</b>{count} 张原子卡片</div>
          {quality?.coverage?.rate!=null&&<div><b>已关联</b>{(quality.coverage.rate*100).toFixed(1)}% 已校对内容</div>}
          <div><b>原则</b>只依据已确认资料，不补写课外内容</div>
        </div>
      </details>
    </header>
    {synthesis&&<section className="study-section"><h2>本课总结</h2><div className="study-synthesis">{lines(synthesis.text).map((line,index)=><p key={index}><StudyText text={stripNumber(line)}/></p>)}</div></section>}
    {!!comparisons.length&&<section className="study-section"><h2>横向对比</h2>{comparisons.map((table,index)=><div className="study-comparison" key={index}>{table.title&&<h3><StudyText text={table.title}/></h3>}<StudyTable columns={table.columns} rows={table.rows}/></div>)}</section>}
    {confusions&&<section className="study-section"><h2>常见混淆</h2><div className="study-confusions">{lines(confusions.text).map((line,index)=>{const parts=confusionParts(stripNumber(line));return <div className="study-confusion-row" key={index}>{parts?<><p><b>容易混淆：</b><StudyText text={parts.wrong}/></p><p><b>正确理解：</b><StudyText text={parts.right}/></p>{parts.why&&<p><b>为什么：</b><StudyText text={parts.why}/></p>}</>:<p><StudyText text={stripNumber(line)}/></p>}</div>;})}</div></section>}
    {review&&<section className="study-section"><h2>复习计划</h2><StudyTable columns={['时间点','任务']} rows={parseReview(review.text).map(item=>[item.stage?`${item.stage}${item.minutes?`（${item.minutes} 分钟）`:''}`:'',item.task])}/></section>}
    <Navigation item={navigation} blocks={blocks} byKey={byKey}/>
    <CoverageSection item={coverage} quality={quality} byKey={byKey}/>
    <p className="study-footnote">本页是全课层面的复习摘要，只呈现主线、总结、对比、常见混淆、复习计划与覆盖情况；逐张卡片的术语、例子、线索和自测，请到详细笔记与复习卡片中查看。</p>
  </div>;
}
