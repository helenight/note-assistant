"""Conservative, free final checks on generated classroom notes."""
import copy,re,hashlib,json

def card_hash(card):
    return hashlib.sha256(json.dumps([card.get('key',''),card['title'],card['text']],ensure_ascii=False,separators=(',',':')).encode('utf8')).hexdigest()

def safe_summary_quote(card,quote):
    start=card['text'].find(quote)
    if start<0 or re.search(r'(?:资料疑点|待确认|待核实|尚未核实)\s*[:：（(]|暂不作为确定结论',quote):return False
    end=start+len(quote)
    for risk in card.get('summaryExcludedQuotes',[]):
        at=card['text'].find(risk)
        if at>=0 and start<at+len(risk) and end>at:return False
    return True


def visual_summary_quotes(card):
    quotes=[]
    for field in card.get('verifiedVisualFields',[]):
        text=field.get('text') if isinstance(field,dict) else None
        if isinstance(text,str) and text.strip() and len(text)<=1200 and safe_summary_quote(card,text) and len(re.findall(r'(?<!\\)\$',text))%2==0 and text not in quotes:quotes.append(text)
    return quotes

def summary_paragraph(card):
    blocks=[];heading='';lines=[]
    def flush():
        value='\n'.join(lines).strip()
        parts=re.split(r'(?=^\s*(?:[-*]|\d+[.)、])\s)',value,flags=re.M) if len(value)>450 else [value]
        for part in parts:
            if part.strip():blocks.append((heading,part.strip()))
        lines.clear()
    for line in card['text'].splitlines():
        match=re.match(r'^\s*#{1,6}\s+(.+)',line)
        if match:flush();heading=match[1]
        elif not line.strip() or re.match(r'^\s*>',line):flush()
        else:lines.append(line)
    flush();groups={};excerpts=[]
    priority=lambda heading:3 if re.search(r'关键|核心|计量|能量|机制|步骤|比较|定义|结论|要点',heading) else -1 if re.search(r'背景|补充|举例',heading) else 0
    for heading,text in sorted(blocks,key=lambda b:-priority(b[0])):groups.setdefault(heading,[]).append(text)
    for paragraphs in groups.values():
        candidates=[]
        for order,paragraph in enumerate(paragraphs):
            if re.search(r'[:：]\s*$', paragraph):continue
            if paragraph.startswith('|'):
                rows=paragraph.splitlines();chosen=[]
                if len(rows)>=3 and re.match(r'^\s*\|?\s*:?-{2,}',rows[1]):
                    for row in rows[2:]:
                        if not safe_summary_quote(card,row) or len(re.findall(r'(?<!\\)\$',row))%2:continue
                        value='\n'.join(rows[:2]+chosen+[row])
                        if len(value)<=450 and len(chosen)<3:chosen.append(row)
                    if chosen:candidates.append((order,2,'\n'.join(rows[:2]+chosen)))
                continue
            if paragraph.startswith('$$'):
                if paragraph.endswith('$$') and len(paragraph)<=450 and safe_summary_quote(card,paragraph):candidates.append((order,2,paragraph))
                continue
            chosen=[]
            for sentence in re.findall(r'[^。！？]+[。！？][”’"\'）)]*',paragraph):
                if len(sentence)>450 or not safe_summary_quote(card,sentence):continue
                if len(re.findall(r'(?<!\\)\$',sentence))%2:continue
                if chosen and len(''.join(chosen))+len(sentence)>300:break
                chosen.append(sentence)
            text=''.join(chosen) if chosen else paragraph if safe_summary_quote(card,paragraph) and len(paragraph)<=450 and len(re.findall(r'(?<!\\)\$',paragraph))%2==0 else None
            if text:candidates.append((order,2 if re.search(r'^(?:\d+[.)、]|[-*])\s',paragraph,re.M) else 0,text))
        selected=candidates if len(candidates)<=3 else [candidates[0],*sorted(candidates[1:-1],key=lambda x:(-x[1],x[0]))[:1],candidates[-1]]
        for _,_,text in sorted(selected):
            if text not in excerpts:excerpts.append(text)
    text='\n\n'.join(excerpts)
    for quote in visual_summary_quotes(card):
        if quote not in text:text+='\n\n'+quote if text else quote
    if text:return text
    if card.get('summaryExcludedQuotes'):return card['title']+'：本卡片仍有未核实的资料疑点，原文保留，暂不提取确定结论。'
    return card['title']+'：暂无可安全提取的简明要点，请阅读本卡正文。'

def finalize(snapshot,result):
    result=copy.deepcopy(result)
    # Preserve unambiguous taught themes even if the model abbreviates an ID.
    topics=(result.get('quality',{}).get('scope') or {}).get('topics',[])
    norm=lambda value:re.sub(r'\s+','',str(value or '')).replace('—','-').replace('–','-').replace('（','(').replace('）',')')
    known={t.get('key') for t in topics};used={b.get('key') for b in result.get('blocks',[]) if b.get('key') in known};aliases={}
    for b in result.get('blocks',[]):
        if b.get('key') in known:continue
        matches=[t for t in topics if norm(t.get('title'))==norm(b['title']) and t.get('key') not in used]
        if len(matches)==1:
            key=matches[0]['key']
            if b.get('key'):aliases[b['key']]=key
            b['key']=key;used.add(key)
    for b in result.get('blocks',[]):b['relatedKeys']=[aliases.get(k,k) for k in b.get('relatedKeys',[])]
    for value in result.get('summary',[]):
        if value.get('cardKeys'):value['cardKeys']=[aliases.get(k,k) for k in value['cardKeys']]
    previous=result.get('quality',{}).get('localValidation',{})
    scope_keys={t.get('key') for t in (result.get('quality',{}).get('scope') or {}).get('topics',[]) if t.get('key')}
    lecture=[e for e in snapshot.get('evidence',[]) if e.get('role')=='lecture']
    sources={e['id']:e for e in lecture};rank={e['id']:i for i,e in enumerate(lecture)}
    def quote_ok(block):
        return any(isinstance(q,dict) and isinstance(q.get('quote'),str) and 12<=len(q['quote'])<=160 and q.get('sourceId') in sources and q['quote'] in sources[q['sourceId']]['text'] for q in block.get('evidenceQuotes',[]))
    removed=[];blocks=[]
    for block in result.get('blocks',[]):
        if scope_keys and block.get('key') not in scope_keys and not quote_ok(block):removed.append(block['title'])
        else:blocks.append(block)
    # Preserve a recoverable draft if the scope itself was unavailable.
    if blocks:result['blocks']=blocks
    else:removed=[]
    repaired=0
    for item in result.get('blocks',[])+result.get('summary',[]):
        def repair(match):
            nonlocal repaired
            if match[0].count('（')==match[0].count('）'):return match[0]
            repaired+=1
            return '（资料疑点：此处的专业表述尚无法可靠核实，暂不作为确定结论。）'
        item['text']=re.sub(r'（资料疑点[^\n]*',repair,item['text'])
    def first_rank(block):return min((rank[s] for s in block.get('sourceIds',[]) if s in rank),default=float('inf'))
    def first_quote(block):
        r=first_rank(block)
        return min((sources[q['sourceId']]['text'].find(q['quote']) for q in block.get('evidenceQuotes',[]) if q.get('sourceId') in sources and rank[q['sourceId']]==r and q.get('quote') and q['quote'] in sources[q['sourceId']]['text']),default=float('inf'))
    # Keep the outline order; insert verified later additions near their actual
    # lecture passage instead of leaving them after the end of the lesson.
    if scope_keys:
        base=[b for b in result['blocks'] if b.get('key') in scope_keys]
        extra=[b for b in result['blocks'] if b.get('key') not in scope_keys]
        for block in sorted(extra,key=lambda b:(first_rank(b),first_quote(b))):
            point=next((i for i,b in enumerate(base) if first_rank(b)>first_rank(block) or (first_rank(b)==first_rank(block) and first_quote(b)>first_quote(block))),len(base))
            base.insert(point,block)
        result['blocks']=base
    keys={b.get('key') for b in result.get('blocks',[])}
    for b in result.get('blocks',[]):b['relatedKeys']=[key for key in b.get('relatedKeys',[]) if key in keys and key!=b.get('key')]
    summaries=[]
    if scope_keys:
        for b in result.get('blocks',[]):
            if b.get('key') in scope_keys or not quote_ok(b) or any(s['title']==b['title'] for s in result.get('summary',[])):continue
            paragraph=next((p.strip() for p in b['text'].split('\n\n') if p.strip() and not p.lstrip().startswith('#')),'')
            if len(paragraph)>360:
                stop=paragraph.rfind('。',0,360);paragraph=paragraph[:stop+1] if stop>=30 else ''
            if len(paragraph)<30:continue
            result.setdefault('summary',[]).append(dict(title=b['title'],text=paragraph,sourceIds=b['sourceIds']))
            summaries.append(b['title'])
    result.setdefault('quality',{})['localValidation']=dict(supplementalRejected=list(dict.fromkeys(previous.get('supplementalRejected',[])+removed)),repairedDoubtNotes=previous.get('repairedDoubtNotes',0)+repaired,summarySynchronized=list(dict.fromkeys(previous.get('summarySynchronized',[])+summaries)),noCloudCharge=True)
    try:from .generated_note_view import separate_generated_notes
    except ImportError:from generated_note_view import separate_generated_notes
    separate_generated_notes(snapshot,result,card_hash)
    if result['quality'].get('summary') or any(s.get('cardHash') for s in result.get('summary',[])):
        current={s['cardKeys'][0]:s for s in result.get('summary',[]) if len(s.get('cardKeys',[]))==1}
        final=[];updated=[]
        for card in result['blocks']:
            value=current.get(card.get('key'));digest=card_hash(card)
            if not value or value.get('cardHash')!=digest or not all(safe_summary_quote(card,part) for part in value['text'].split('\n\n')) or any(q not in value['text'] for q in visual_summary_quotes(card)):
                value=dict(title=card['title'],text=summary_paragraph(card),cardKeys=[card.get('key')],cardHash=digest,sourceIds=card['sourceIds']);updated.append(card['title'])
            else:value=dict(value,title=card['title'],sourceIds=card['sourceIds'])
            final.append(value)
        # The framework overview is not derived from a single card; keep it in
        # front of the per-card summaries instead of dropping it on refresh.
        extras=[s for s in result.get('summary',[]) if not s.get('cardKeys')]
        result['summary']=extras+final
        earlier=result['quality'].get('summary',{}).get('postprocessRefreshed',[])
        result['quality'].setdefault('summary',{}).update(derivedFrom='final-cards',synchronized=True,cardCount=len(final),postprocessRefreshed=list(dict.fromkeys(earlier+updated)))
        result['quality']['localValidation']['summarySynchronized']=list(dict.fromkeys(result['quality']['localValidation']['summarySynchronized']+updated))
    return result
