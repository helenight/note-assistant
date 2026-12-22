// Local length policy for the readable card body. The writer may return a
// dense answer; prose beyond the budget must not push the whole lesson into an
// unreadable wall. Overflow stays in the same card as an expandable detail
// section, so no fact is discarded. Cards carrying structured table/flow blocks
// are never folded: their layout is part of the note, not spare prose.
const DEFAULT_LIMIT=1000;
const TABLE_LINE=/^\s*\|.*\|\s*$/;
// A pipe-delimited header may omit the outer pipes; its separator row is the
// unambiguous signal that the pair is a Markdown table.
const TABLE_SEPARATOR=/^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)+\|?\s*$/;

function visibleLength(value){
 return Array.from(String(value||'').replace(/\s+/g,'')).length;
}

// Prose budget ignores Markdown table rows so a wide table does not count as
// a wall of text. The table itself is handled by the structure checks.
function proseLength(value){
 const lines=String(value||'').replace(/\r\n/g,'\n').split('\n').filter(line=>!TABLE_LINE.test(line));
 return visibleLength(lines.join('\n'));
}

function hasVisualSection(block){
 return Array.isArray(block&&block.sections)&&block.sections.some(section=>section&&(section.kind==='table'||section.kind==='flow'));
}

// Legacy cards carry no structured sections; a Markdown table in the body is
// still part of the note and must not be cut into an expandable detail.
function hasMarkdownTable(value){
 const lines=String(value||'').replace(/\r\n/g,'\n').split('\n');
 return lines.some((line,index)=>TABLE_LINE.test(line)||(line.includes('|')&&TABLE_SEPARATOR.test(lines[index+1]||'')));
}

function sectionsOf(text){
 const rows=String(text||'').replace(/\r\n/g,'\n').split(/\n{2,}/).map(v=>v.trim()).filter(Boolean);
 const sections=[];let current={heading:'',blocks:[]};
 for(const row of rows){
  const lines=row.split('\n');
  if(/^#{1,6}\s+/.test(lines[0])){
   if(current.blocks.length||current.heading)sections.push(current);
   current={heading:lines[0],blocks:lines.slice(1).filter(Boolean)};
  }else current.blocks.push(row);
 }
 if(current.blocks.length||current.heading)sections.push(current);
 return sections;
}


function sentenceParts(value){
 const text=String(value||'');const parts=[];let start=0;
 for(let i=0;i<text.length;i++){
  if(/[。！？!?；;]/.test(text[i])){
   const end=i+1;if(end-start>0)parts.push(text.slice(start,end));start=end;
  }
 }
 if(start<text.length)parts.push(text.slice(start));
 return parts.map(v=>v.trim()).filter(Boolean);
}

function sectionText(section){return [section.heading,...section.blocks].filter(Boolean).join('\n\n');}

function splitCard(text,{limit=DEFAULT_LIMIT}={}){
 const source=String(text||'').trim();
 if(!source||visibleLength(source)<=limit)return{body:source,details:'',moved:0};
 if(hasMarkdownTable(source))return{body:source,details:'',moved:0};
 const sections=sectionsOf(source);
 if(!sections.length)return{body:source,details:'',moved:0};
 const body=[],details=[];let used=0,overflow=false;
 for(const section of sections){
  const value=sectionText(section),size=visibleLength(value);
  if(!overflow&&(!body.length||used+size<=limit)){body.push(value);used+=size;continue;}
  // Keep original order. Once one section no longer fits, every later section
  // belongs to the expandable details too; we never skip ahead to a smaller
  // section and silently reorder the mechanism.
  overflow=true;
  if(!details.length&&body.length){
   const kept=[],rest=[];let count=visibleLength(section.heading);
   for(const part of section.blocks){
    for(const piece of sentenceParts(part)){
     const pieceSize=visibleLength(piece);
     if(!rest.length&&count+pieceSize<=limit){kept.push(piece);count+=pieceSize;}
     else rest.push(piece);
    }
   }
   if(kept.length){body.push([section.heading,...kept].filter(Boolean).join('\n\n'));details.push(rest.join(''));continue;}
  }
  details.push(value);
 }
 if(!details.length){
  // One oversized opening: cut at paragraph boundaries inside it.
  const parts=sections[0].blocks.length?sections[0].blocks:[sections[0].heading];
  const kept=[];let count=visibleLength(sections[0].heading);
  for(const part of parts){
   const size=visibleLength(part);
   if(kept.length&&count+size>limit){details.push(part);continue;}
   kept.push(part);count+=size;
  }
  return{body:[sections[0].heading,...kept].filter(Boolean).join('\n\n').trim(),details:details.join('\n\n').trim(),moved:details.length};
 }
 let outputBody=body.join('\n\n').trim(),outputDetails=details.join('\n\n').trim();
 // Sentence splitting can leave a few characters over the limit because
 // headings and punctuation are counted too. Move the last sentence to the
 // expandable section rather than silently exceeding the hard cap.
 while(visibleLength(outputBody)>limit&&outputBody.includes('\n\n')){
  const rows=outputBody.split(/\n{2,}/);const last=rows.pop();outputDetails=last+'\n\n'+outputDetails;outputBody=rows.join('\n\n').trim();
 }
 if(visibleLength(outputBody)>limit){
  const pieces=sentenceParts(outputBody);
  while(pieces.length&&visibleLength(pieces.join(''))>limit){outputDetails=pieces.pop()+'\n\n'+outputDetails;}
  if(pieces.length)outputBody=pieces.join('').trim();
 }
 return{body:outputBody,details:outputDetails.trim(),moved:details.length};
}

function apply(blocks,{limit=DEFAULT_LIMIT}={}){
 let changed=0;
 for(const block of Array.isArray(blocks)?blocks:[]){
  if(!block||typeof block.text!=='string'||block.expandedDetails)continue;
  if(hasVisualSection(block)||hasMarkdownTable(block.text))continue;
  const result=splitCard(block.text,{limit});
  if(!result.details)continue;
  block.text=result.body;block.expandedDetails=result.details;
  block.cardLength={version:1,limit,bodyChars:visibleLength(result.body),detailChars:visibleLength(result.details)};
  changed++;
 }
 return changed;
}

module.exports={DEFAULT_LIMIT,visibleLength,proseLength,hasMarkdownTable,splitCard,apply};
