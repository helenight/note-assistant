"""Reorganize existing prose without composing or supplying scientific answers."""
import copy
import hashlib
import json
import re
import math
import uuid
from datetime import datetime,timezone


def fold(doc):
    """Keep introductions and short sections visible; never discard a node."""
    doc=copy.deepcopy(doc);parts=[];section=[]
    def flush():
        if not section:return
        size=sum(len(text(n)) for n in section)
        machine=section[0]['type']=='heading' and re.match(r'^(课件图表\s*[·：]|本课图示要点)',text(section[0]))
        if machine:
            title=text(section[0]);body=section[1:]
            if body:parts.append(dict(type='noteDetails',attrs=dict(title=title[:180]+' · 原始识别细节'),content=body))
            else:parts.extend(section)
        elif size>620 and len(section)>2:
            heading=section[:1] if section[0]['type']=='heading' else []
            body=section[len(heading):];parts.extend(heading+body[:1])
            parts.append(dict(type='noteDetails',attrs=dict(title='展开完整解释、步骤与例子'),content=body[1:]))
        else:parts.extend(section)
        section.clear()
    for node in doc.get('content',[]):
        if node['type'] in {'heading','noteDetails','noteFigure'}:flush()
        if node['type'] in {'noteDetails','noteFigure'}:parts.append(node)
        else:section.append(node)
    flush();doc['content']=parts;return doc


def text(node):return node.get('text','')+''.join(text(c) for c in node.get('content',[]))


def plain(node):
    """Comparable text: marks are ignored and inline math keeps its latex.

    Parsed headings and raw section strings are both rendered through
    note_document.inline() first, so this is the one key that makes
    `CO_{2} 比较` and `$H_2O$ 比较` match on both sides.
    """
    if not isinstance(node,dict):return ''
    if node.get('type')=='inlineMath':return '$'+str((node.get('attrs') or {}).get('latex') or '')+'$'
    return str(node.get('text') or '')+''.join(plain(child) for child in node.get('content',[]))


def source_candidates(s,block,lesson_id):
    """Image relevance is distinct from scientific certification of OCR facts."""
    def terms(value):
        value=re.sub(r'与|以及|及其|的|和|、',' ',value.lower())
        value=re.sub(r'(基本|原理|作用|定义|结构|功能|特征|意义|分类|过程|阶段|来源|分布|方法|体系|效应|传递|信号|应用|鉴定|活化|临床|表面|标记|分子)',r' \1 ',value)
        words=re.findall(r'[a-z0-9_]+|[\u3400-\u9fff]+',value)
        return {part for word in words for part in ([word] if word.isascii() else [word[i:i+2] for i in range(len(word)-1)])}
    title=terms(block['title']);body=terms(block.get('text','')[:2000]);candidates=[];pages=[]
    counts={}
    for field in block.get('verifiedVisualFields',[]):
        key=field.get('sourceId')
        if key in block.get('sourceIds',[]):counts[key]=counts.get(key,0)+1
    if not counts and re.search(r'作业|讨论题|任务要求',block['title']):return []
    # Former strict review often kept only transcript IDs on the card. Match
    # current official courseware in this lesson too; textbook/reference sources
    # never gain this authority from the card's subject or a shared keyword.
    keys=list(block.get('sourceIds',[]))
    for material in s.rows("SELECT * FROM materials WHERE lesson_id=? AND id NOT IN (SELECT id FROM deleted_records WHERE table_name='materials')",(lesson_id,)):
        if material['kind'] not in {'pdf','image'} or s.material_roles.purpose(s,material).get('contentAuthority')!='courseware':continue
        keys.extend(r['id'] for r in s.rows('SELECT g.id FROM segments g LEFT JOIN pdf_pages p ON p.segment_id=g.id WHERE g.material_id=? AND g.active=1 AND COALESCE(p.has_visual,1)=1 ORDER BY g.position,g.id',(material['id'],)))
    for key in dict.fromkeys(keys):
        try:
            span=s.exists('segments',key);material=s.exists('materials',span['material_id'])
            if material['lesson_id']!=lesson_id or not span['active'] or s.features_store.is_deleted(s,'materials',material['id']):continue
            if s.material_roles.purpose(s,material).get('contentAuthority')!='courseware':continue
            # Whole supplementary pages can contain unrelated material. They
            # still require an explicit user-selected crop in the image editor.
            if material['kind'] not in {'pdf','image'}:continue
            native=s.db.execute('SELECT native_text FROM pdf_pages WHERE segment_id=?',(key,)).fetchone()
            native=native['native_text'] if native else ''
            if s.note_images.auto_region(s,key) is None:continue
            # Proposed terms in review notices aren't source figure content.
            source=span.get('original','') or re.sub(r'\[待确认：.*?\]','',span.get('text',''),flags=re.S)
            page=terms(source+'\n'+native)
            pages.append((key,page,span['position'],native))
        except (ValueError,KeyError):continue
    weights={term:1+math.log(1+len(pages)/(1+sum(term in page for _,page,_,_ in pages))) for term in title}
    total=sum(weights.values()) or 1
    body_weights={term:1+math.log(1+len(pages)/(1+sum(term in page for _,page,_,_ in pages))) for term in body}
    body_total=sum(body_weights.values()) or 1
    subjects=re.findall(r'[a-z][a-z0-9⁺⁻+/]*细胞',block['title'].lower())
    for key,page,position,native in pages:
        shared=title & page;score=sum(weights[t] for t in shared)/total
        if key not in counts:
            # A long concept repeated literally is more informative than
            # connective bigrams such as "的定" and "与比" in a card title.
            source=s.exists('segments',key).get('original','')+'\n'+native
            compact=re.sub(r'\s+','',source.lower())
            focus=re.split(r'的|与|及其|和|：|:',block['title'].lower())[0]
            leading=next((n for n in range(min(12,len(focus)),2,-1) if focus[:n] in compact),0)
            identifiers=set(re.findall(r'\b(?:cd\d+[a-z]*|[a-z]+-\d+[a-z]*|tcr|bcr|mhc|fitc)\b',block.get('text','').lower()))
            identifier_hits=identifiers & page
            # A picture is only attached when the card is clearly about that page.
            if (len(shared)<2 or score<.6) and not (leading>=4 or (len(identifier_hits)>=3 and shared)):continue
            if subjects and not any(subject in (native+'\n'+s.exists('segments',key)['text']).lower() for subject in subjects):continue
            score+=.45*sum(body_weights[t] for t in body & page)/body_total
            score+=.12*min(1,len(identifier_hits)/4)
            score+=.15*sum(weights[t] for t in title & terms(native[:180]))/total
        candidates.append((key,100+counts[key] if key in counts else score,position))
    return [key for key,_,_ in sorted(candidates,key=lambda x:(-x[1],x[2],x[0]))]


def _append_visual_details(block,nodes):
    """Append recognized visual details the body does not already carry."""
    body=block.get('text','')
    details=[f for f in block.get('verifiedVisualFields',[]) if isinstance(f.get('text'),str) and f['text'] not in body]
    if not details:return
    groups={}
    for f in details:groups.setdefault(f.get('sourceLocation') or '资料图示',[]).append(f)
    for title,rows in groups.items():
        nodes.append(dict(type='noteDetails',attrs=dict(title=title[:180]+' · 原始识别细节'),content=[dict(type='bulletList',content=[dict(type='listItem',content=[dict(type='paragraph',content=[dict(type='text',text=f['text'])])]) for f in rows])]))


_REVIEW_MARK = re.compile(r'待确认|待核验|待核实')
_EDITORIAL_HEADINGS = {'待确认','待核验','待核实','资料疑点','名称核对','资料核对','资料分歧 · 不作考点'}


def _reading_text(value):
    """Remove generated editorial asides, not scientific qualifiers or user edits."""
    if not value:return value
    lines=[]
    skip=False
    for line in value.splitlines():
        heading=re.match(r'^#{1,6}\s+(.+?)\s*$',line)
        if heading:skip=heading[1].strip() in _EDITORIAL_HEADINGS
        if skip:continue
        if _REVIEW_MARK.search(line):
            # A source comparison is an entire aside, not just its trailing tag.
            line=re.sub(r'[；;](?:课件|教材|课堂|录音|转写)[^；;。|\n]*(?:待确认|待核验|待核实)[）)]?', '',line)
            line=re.sub(r'[（(【\[]\s*(?:(?:数值|名称|具体细节)?(?:待确认|待核验|待核实)|(?:教材转写|课件识别)[^()（）\n|]*?待确认)[^）)】\]\n|]*[）)】\]]','',line)
            # Don't turn a remaining unresolved assertion into a study fact.
            if _REVIEW_MARK.search(line):
                if line.lstrip().startswith('|'):
                    line='|'.join(' — ' if _REVIEW_MARK.search(c) else c for c in line.split('|'))
                else:
                    line=''.join(s for s in re.split(r'(?<=[。！？])',line) if not _REVIEW_MARK.search(s))
        lines.append(line)
    return '\n'.join(lines)


def rich_document(s,block,lesson_id,existing=None):
    """Compose the rich card body from the authoritative text plus structure.

    Prose and headings come from the parsed Markdown. Sections only tag flow
    paragraphs and supply a table that the text does not already contain, so a
    long card is never folded away as it was in the compact layout.
    """
    nd=s.cloud_store.note_document
    reading=block.get('readingLayout')==2
    body=block.get('text','')
    core=block.get('core') or ''
    if reading and core and body.startswith(core+'\n\n## '):
        body=body[len(core)+2:]
    doc=copy.deepcopy(existing) if existing is not None else nd.document(_reading_text(body))
    content=doc.setdefault('content',[])
    # The compact-layout migration must never fold a rich card, including a
    # hand-edited one that no longer carries the structural nodes.
    if not isinstance(doc.get('attrs'),dict):doc['attrs']={}
    doc['attrs']['richCardVersion']=1

    def heading(value):
        return dict(type='heading',attrs={'level':2},content=nd.inline(value))

    def paragraph(value,field=None):
        node=dict(type='paragraph',content=nd.inline(value))
        if field:node['attrs']={'field':field}
        return node

    def bullet(items,field=None):
        node=dict(type='bulletList',content=[dict(type='listItem',content=[dict(type='paragraph',content=nd.inline(item))]) for item in items])
        if field:node['attrs']={'field':field}
        return node

    def table_node(section):
        rows=[dict(type='tableRow',content=[dict(type='tableHeader',content=[dict(type='paragraph',content=nd.inline(str(value)))]) for value in section['columns']])]
        rows.extend(dict(type='tableRow',content=[dict(type='tableCell',content=[dict(type='paragraph',content=nd.inline(str(value)))]) for value in row]) for row in section['rows'])
        return dict(type='table',content=rows)

    def heading_key(value):
        value=str(value or '').strip()
        return plain(dict(type='paragraph',content=nd.inline(value))) if value else ''

    def table_after_heading(value):
        key=heading_key(value)
        if not key:return None
        index=next((i for i,node in enumerate(content) if node.get('type')=='heading' and plain(node)==key),None)
        if index is None:return None
        for node in content[index+1:]:
            if node.get('type')=='heading':break
            if node.get('type')=='table':return index,node
        return index,None

    sections=[section for section in block.get('sections') or [] if isinstance(section,dict)]
    # block.text is the authoritative body and already serializes a table
    # section as `## heading` + a Markdown table. `sections` is structural
    # metadata only: when the heading or table is absent from text (a critic
    # removed it), skip it instead of resurrecting stale content. Heading keys
    # go through the same inline pipeline as the parsed doc; comparing the raw
    # string would miss CO_{2}, $math$ and emphasis.
    for section in sections:
        if section.get('kind')!='table':continue
        if len(section.get('columns') or [])<2 or not section.get('rows'):continue
        located=table_after_heading(section.get('heading'))
        if located is None or located[1] is None:continue

    for section in sections:
        if section.get('kind')!='flow':continue
        items=[str(item) for item in section.get('items') or []]
        if not items:continue
        path=' → '.join(items);path_key=plain(dict(type='paragraph',content=nd.inline(path)));key=heading_key(section.get('heading'))
        index=next((i for i,node in enumerate(content) if key and node.get('type')=='heading' and plain(node)==key),None)
        if index is None:continue
        following=content[index+1] if index+1<len(content) and content[index+1].get('type')!='heading' else None
        if following is not None and following.get('type')=='paragraph':
            if plain(following)==path_key or not path_key:
                following.setdefault('attrs',{})['field']='flow'
            continue
        # Mark the matching paragraph inside this section only; never append a
        # flow node whose text does not exist in block.text.
        for node in content[index+1:]:
            if node.get('type')=='heading':break
            if node.get('type')=='paragraph' and plain(node)==path_key:
                node.setdefault('attrs',{})['field']='flow'
                break

    terms=[]
    for item in block.get('terms') or []:
        if not isinstance(item,dict):continue
        term=str(item.get('term') or '').strip();meaning=str(item.get('meaning') or '').strip()
        if _REVIEW_MARK.search(term+meaning):continue
        if reading and term:terms.append(f'{term}（{meaning}）' if meaning else term)
        elif term or meaning:terms.append(f'{term}：{meaning}' if term else meaning)
    if terms and reading:
        content[:0]=[heading('专业名词'),paragraph(' ｜ '.join(terms),'terms')]
    elif terms:content.extend([heading('关键术语'),bullet(terms,'terms')])

    example=block.get('example')
    example_text=str(example.get('text') or '').strip() if isinstance(example,dict) else ''
    if example_text and not _REVIEW_MARK.search(example_text):content.extend([heading('例子 / 实验'),paragraph(example_text,'example')])

    confusion=block.get('confusion') if isinstance(block.get('confusion'),str) else ''
    if _REVIEW_MARK.search(confusion):confusion=''
    if not reading and confusion.strip():content.extend([heading('常见混淆'),paragraph(confusion.strip(),'confusion')])

    aids=[] if reading else content
    cues=[str(cue).strip() for cue in block.get('cues') or [] if str(cue).strip() and not _REVIEW_MARK.search(str(cue))]
    if cues:aids.append(dict(type='noteCues',attrs={'title':'回忆线索'},content=[bullet(cues)]))

    questions=[q for q in block.get('questions') or [] if isinstance(q,dict)
               and not _REVIEW_MARK.search(str(q.get('q'))+str(q.get('a')))]
    if questions:
        aids.append(heading('自测'))
        for question in questions:
            title=str(question.get('q') or '').strip();answer=str(question.get('a') or '').strip()
            if title or answer:aids.append(dict(type='noteDetails',attrs=dict(title=title),content=[paragraph(answer)]))

    links=[]
    for link in block.get('links') or []:
        if not isinstance(link,dict):continue
        if reading and not str(link.get('reason') or '').strip():continue
        target=str(link.get('title') or link.get('to') or '').strip();reason=str(link.get('reason') or '').strip()
        if _REVIEW_MARK.search(target+reason):continue
        item=f"{str(link.get('type') or '').strip()}：{target}"
        if reason:item+=' — '+reason
        links.append(item)
    if links:content.extend([heading('知识联系'),bullet(links,'links')])
    if reading and confusion.strip():content.extend([heading('常见混淆'),paragraph(confusion.strip(),'confusion')])
    if reading and aids:content.append(dict(type='noteDetails',attrs=dict(title='复习材料'),content=aids))

    # Keep doubts and verified source pairs on the job for provenance, never
    # append the writer's reasoning to reading-layout cards.
    for check in ([] if reading else block.get('checks') or []):
        if _REVIEW_MARK.search(str(check)):continue
        title = '资料分歧 · 不作考点' if check['kind'] == 'conflict' else '资料核对'
        lines = [paragraph('课堂：' + check['lectureQuote']),
                 paragraph(check['location'] + '：' + check['pageQuote'])]
        if check.get('reason'):
            lines.append(paragraph('核对说明：' + check['reason']))
        content.append(dict(type='noteDetails', attrs=dict(title=title), content=lines))

    expanded=_reading_text(block.get('expandedDetails')) if isinstance(block.get('expandedDetails'),str) else ''
    if expanded.strip():
        kept=[];skip=False
        for line in expanded.splitlines():
            heading_match=re.match(r'^##\s+(.+?)\s*$',line)
            if heading_match:
                skip=heading_match.group(1).strip()=='知识联系'
                if skip:continue
            if not skip:kept.append(line)
        remainder='\n'.join(kept).strip()
        if remainder:content.append(dict(type='noteDetails',attrs=dict(title='补充说明'),content=nd.document(remainder)['content']))

    _append_visual_details(block,content)

    return doc


def document(s,block,lesson_id,enabled=False,existing=None,layout=True,rich=False):
    if rich:return rich_document(s,block,lesson_id,existing=existing)
    doc=copy.deepcopy(existing) if existing is not None else s.cloud_store.note_document.document(block['text'])
    if not enabled:return doc
    if layout:doc=fold(doc)
    expanded=block.get('expandedDetails') if isinstance(block.get('expandedDetails'),str) else ''
    if expanded.strip():
        body=s.cloud_store.note_document.document(expanded)['content']
        if body:doc['content'].append(dict(type='noteDetails',attrs=dict(title='展开完整解释、步骤与例子'),content=body))
    _append_visual_details(block,doc['content'])
    # Automatic illustrations are intentionally off: the user reads courseware
    # pages in the card's left thumbnail rail instead. Manual screenshots stay
    # available through the editor's figure tools.
    return doc


def apply_layout(s,lesson_id,images_only=False):
    """Explicit local operation; preserve current edited nodes, IDs and source links."""
    try:from . import note_diagnostics
    except ImportError:import note_diagnostics
    lookup={};aliases={};generated={r['block_id']:r for r in s.rows('SELECT * FROM generated_units WHERE lesson_id=?',(lesson_id,))};mapped={key:r['unit_key'] for key,r in generated.items()}
    for row in s.rows("SELECT result,snapshot FROM cloud_jobs WHERE target=? AND action='notes' AND adopted=1 ORDER BY created DESC LIMIT 1",(lesson_id,)):
        result=note_diagnostics.expand(json.loads(row['result'] or '{}'))
        lookup={b.get('key'):b for b in result.get('blocks',[])}
        for e in json.loads(row['snapshot']).get('evidence',[]):
            digest=hashlib.sha256(e['id'].encode()).hexdigest()[:12]
            aliases[('L' if e.get('role')=='lecture' else 'R')+'-'+digest]=e['id']
    changed=0;images=0
    with s.db:
        for b in s.lesson(lesson_id)['blocks']:
            base=s.focus_store.strip_marks(b['content'])
            raw=lookup.get(mapped.get(b['id']),{});before=s.document_text(base)
            # Untouched generated cards can retain their original observations.
            # Personally edited cards reuse only observations still present.
            untouched=s.generated_blocks.owned(s,b['id'],b)
            fields=[{**f,'sourceId':aliases.get(f.get('sourceId'),f.get('sourceId'))} for f in raw.get('verifiedVisualFields',[]) if f.get('text') and (untouched or f['text'] in before)]
            item=dict(title=b['title'],text=before,sourceIds=[r['segmentId'] for r in b['sources']],verifiedVisualFields=fields)
            if _has_rich_marker(b['content']):continue
            doc=document(s,item,lesson_id,enabled=True,existing=base,layout=not images_only)
            if doc==base:continue
            original=s.exists('blocks',b['id'])
            sources=json.loads(original['sources'] or '[]')
            doc,_=s.card_blocks.prepare(doc,b['id'],sources,original['version']+1)
            s.db.execute('INSERT INTO revisions VALUES(?,?,?,?)',(uuid.uuid4().hex,b['id'],json.dumps(original,ensure_ascii=False),datetime.now(timezone.utc).isoformat()))
            s.db.execute('UPDATE blocks SET content=?,version=version+1 WHERE id=?',(json.dumps(doc,ensure_ascii=False),b['id']))
            s.card_blocks.rebuild(s,b['id'],doc,original['version']+1,sources)
            s.focus_store.prune(s,b['id'],doc)
            if untouched:
                s.db.execute('UPDATE generated_units SET generated_signature=? WHERE lesson_id=? AND block_id=?',(s.unit_cards.signature({**b,'content':doc}),lesson_id,b['id']))
                s.generated_blocks.refresh(s,b['id'],{**b,'content':doc})
            changed+=1
            images+=sum(n['type']=='noteFigure' for n in doc['content'])
    return dict(data=s.lesson(lesson_id),report=dict(changedCards=changed,images=images,newModelCalls=0,rewrittenSentences=0))


_RICH_FIELDS={'flow','terms','example','confusion','links','doubts'}


def _has_rich_marker(doc):
    """Only the root marker proves a card was composed by rich_document.

    A legacy Markdown table also trips the structural heuristic, so layout
    migration must not use that broader test.
    """
    attrs=doc.get('attrs') if isinstance(doc,dict) else None
    return bool(isinstance(attrs,dict) and attrs.get('richCardVersion'))


def _is_rich_document(doc):
    """Structural fallback for the compact migration's split decision.

    `_split_existing_document` uses this so a rich body is never folded even
    when the root marker is absent. Layout migration uses `_has_rich_marker`
    instead, and `save_block` re-stamps the marker after editor saves.
    """
    attrs=doc.get('attrs') if isinstance(doc,dict) else None
    if isinstance(attrs,dict) and attrs.get('richCardVersion'):return True
    for node in doc.get('content') or [] if isinstance(doc,dict) else []:
        if not isinstance(node,dict):continue
        if node.get('type') in {'table','noteCues'}:return True
        if (node.get('attrs') or {}).get('field') in _RICH_FIELDS:return True
    return False


def _split_existing_document(doc,limit=700):
    """Move trailing prose into a noteDetails node without rewriting facts."""
    if _is_rich_document(doc):return None
    content=copy.deepcopy(doc).get('content',[])
    def body_node(node):return node.get('type') not in {'noteDetails','noteFigure'}
    def size(node):return len(re.sub(r'\s+','',text(node)))
    total=sum(size(node) for node in content if body_node(node))
    if total<=limit:return None
    used=0;cut=len(content)
    for index,node in enumerate(content):
        if not body_node(node):continue
        nxt=used+size(node)
        if nxt>limit and index>0:
            cut=index;break
        used=nxt
    if cut>=len(content):return None
    moved=[node for node in content[cut:] if node.get('type') not in {'noteDetails','noteFigure'}]
    if not moved:return None
    existing=[node for node in content[cut:] if node.get('type')=='noteDetails']
    figures=[node for node in content[cut:] if node.get('type')=='noteFigure']
    kept=[node for node in content[:cut] if node.get('type')!='noteDetails']+figures
    detail=dict(type='noteDetails',attrs=dict(title='展开完整解释、步骤与例子'),content=moved)
    # Merge into an existing expandable section when one is already present.
    old=next((node for node in content if node.get('type')=='noteDetails'),None)
    if old is not None:
        old=copy.deepcopy(old);old.setdefault('content',[]).extend(moved)
        kept=[node for node in kept if node.get('type')!='noteDetails']
        kept.append(old)
    else:kept.append(detail)
    return dict(type='doc',content=kept)


def compact_lesson(s,lesson_id,limit=700):
    """A free, one-time local layout migration for cards written before the
    700-character body budget existed. No model call and no fact is removed."""
    changed=0
    with s.db:
        for row in s.rows("SELECT * FROM blocks WHERE lesson_id=? AND id NOT IN (SELECT id FROM deleted_records WHERE table_name='blocks')",(lesson_id,)):
            try:doc=json.loads(row['content'])
            except (TypeError,ValueError):continue
            next_doc=_split_existing_document(doc,limit)
            if not next_doc:continue
            untouched=s.generated_blocks.owned(s,row['id'],row)
            sources=json.loads(row['sources'] or '[]')
            next_doc,_=s.card_blocks.prepare(next_doc,row['id'],sources,row['version']+1)
            s.db.execute('INSERT INTO revisions VALUES(?,?,?,?)',(uuid.uuid4().hex,row['id'],json.dumps(row,ensure_ascii=False),datetime.now(timezone.utc).isoformat()))
            s.db.execute('UPDATE blocks SET content=?,version=version+1,updated=? WHERE id=?',(json.dumps(next_doc,ensure_ascii=False),datetime.now(timezone.utc).isoformat(),row['id']))
            s.card_blocks.rebuild(s,row['id'],next_doc,row['version']+1,sources)
            if untouched:s.generated_blocks.refresh(s,row['id'],{**row,'content':next_doc})
            changed+=1
    return changed


def prepare_lesson(s,lesson_id):
    """Opening an existing lesson may add local images and the free length
    migration; it never schedules AI."""
    data=s.lesson(lesson_id)
    if not data['blocks']:return data
    length_key='note_length_v1:'+lesson_id
    if not s.db.execute('SELECT 1 FROM settings WHERE key=?',(length_key,)).fetchone():
        compact_lesson(s,lesson_id)
        with s.db:s.db.execute('INSERT OR REPLACE INTO settings VALUES(?,?)',(length_key,json.dumps(dict(completed=True,version=1,limit=700))))
        data=s.lesson(lesson_id)
    key='note_images_v108:'+lesson_id
    if not s.db.execute('SELECT 1 FROM settings WHERE key=?',(key,)).fetchone():
        result=apply_layout(s,lesson_id,images_only=True)
        # One free upgrade pass. A later user deletion is intentional and must not
        # be undone on every opening; the explicit layout action remains available.
        with s.db:s.db.execute('INSERT OR REPLACE INTO settings VALUES(?,?)',(key,json.dumps(dict(completed=True,version=1))))
        data=result['data']
    # Context is a local page/audio index. Build it only on the explicit
    # prepare path, never inside the read-only lesson() query.
    try:
        current=s.card_context.get(s,lesson_id)
        if any(block['id'] not in current for block in data['blocks']):
            s.card_context.build(s,lesson_id)
            data=s.lesson(lesson_id)
    except Exception:
        pass
    return data
