"""Anchored, user-approved proofreading and local transcript/audio links."""
import copy
import json
import math
import re
import uuid
from datetime import datetime, timezone
from pathlib import Path
try:
    from . import pipeline_store, recording_markers
except ImportError:
    import pipeline_store, recording_markers


def initialize(store):
    try:from . import review_assist
    except ImportError:import review_assist
    review_assist.initialize(store)
    recording_markers.initialize(store)
    pipeline_store.initialize(store)
    store.db.executescript('''
    CREATE TABLE IF NOT EXISTS material_audio(material_id TEXT PRIMARY KEY, audio_id TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS segment_times(segment_id TEXT PRIMARY KEY, start REAL NOT NULL, end REAL NOT NULL, origin TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS proofread_reviews(job_id TEXT NOT NULL, segment_id TEXT NOT NULL, base_text TEXT NOT NULL, version INTEGER NOT NULL, PRIMARY KEY(job_id,segment_id));
    CREATE TABLE IF NOT EXISTS proofread_edits(id TEXT PRIMARY KEY, job_id TEXT NOT NULL, segment_id TEXT NOT NULL, detail TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'pending');
    ''')
    store.db.commit()


def retire_stale(store, segment_id=None):
    """Retire suggestions whose anchored text no longer exists.

    This is data cleanup, not a user decision. Keeping them as pending work
    made old libraries look unfinished and forced extra buttons.
    """
    sql='''UPDATE proofread_edits SET state='ignored'
        WHERE state IN ('pending','flagged') AND EXISTS(
            SELECT 1 FROM proofread_reviews r JOIN segments g ON g.id=r.segment_id
            WHERE r.job_id=proofread_edits.job_id AND r.segment_id=proofread_edits.segment_id
            AND (g.active=0 OR r.version<>g.version))'''
    if segment_id:
        store.db.execute(sql+' AND segment_id=?',(segment_id,))
    else:
        store.db.execute(sql)

def match_audio(store, materials):
    def stem(m):return re.sub(r'分享原文|分享文本|转写稿|转录稿|原文|[\s_\-]|录音|转写|转录|文字|文本|字幕','',Path(m['name']).stem).casefold()
    materials=[m for m in materials if m['status'] not in {'failed','importing'}]
    audios=[m for m in materials if m['kind']=='audio']
    candidates=[]
    for material in materials:
        if material['kind']!='text':continue
        purpose=store.material_roles.purpose(store,material)
        if purpose['role']=='lecture' or purpose['choice']=='auto' and purpose['basis']=='uncertain':candidates.append(material)
    for audio in audios:
        if store.db.execute('SELECT 1 FROM material_audio WHERE audio_id=?',(audio['id'],)).fetchone():continue
        texts=[m for m in candidates if not store.db.execute('SELECT 1 FROM material_audio WHERE material_id=?',(m['id'],)).fetchone()]
        matches=[m for m in texts if stem(m) and stem(m)==stem(audio)]
        lectures=[m for m in texts if store.material_roles.purpose(store,m)['role']=='lecture']
        if not matches and len(audios)==1 and len(lectures)==1:matches=lectures
        if len(matches)==1:store.db.execute('INSERT OR IGNORE INTO material_audio VALUES(?,?)',(matches[0]['id'],audio['id']))


def backfill_audio_links(store):
    if store.db.execute("SELECT 1 FROM settings WHERE key='audio_pairing_v036'").fetchone():return
    with store.db:
        for lesson in store.rows("SELECT id FROM lessons WHERE id NOT IN (SELECT id FROM deleted_records WHERE table_name='lessons')"):
            materials=store.rows("SELECT * FROM materials WHERE lesson_id=? AND id NOT IN (SELECT id FROM deleted_records WHERE table_name='materials')",(lesson['id'],))
            match_audio(store,materials)
        store.db.execute("INSERT INTO settings VALUES('audio_pairing_v036','true')")


def clock(value):
    fields=value.replace(',', '.').strip().split(':')
    if len(fields) not in (2, 3): raise ValueError('时间格式应为 分:秒 或 时:分:秒')
    try:
        numbers=[float(field) for field in fields]
    except ValueError: raise ValueError('时间格式无效')
    if any(not math.isfinite(n) or n < 0 for n in numbers) or any(n >= 60 for n in numbers[1:]): raise ValueError('时间格式无效')
    return sum(n * 60**i for i, n in enumerate(reversed(numbers)))


def timing(start, end):
    if type(start) not in (int,float) or type(end) not in (int,float) or not all(math.isfinite(n) for n in (start,end)) or not 0 <= start < end <= 43200:
        raise ValueError('起止时间必须有效，结束时间应晚于开始时间，且不超过12小时')


def subtitles(text):
    result=[]
    for cue in re.split(r'\n\s*\n', text.replace('\r\n','\n').replace('\r','\n').strip()):
        lines=cue.splitlines()
        index=next((i for i,line in enumerate(lines) if '-->' in line), None)
        if index is None: continue  # WEBVTT headers, notes and metadata
        bounds=lines[index].split('-->')
        if len(bounds)!=2: raise ValueError('字幕时间标记无效')
        start, end=clock(bounds[0]),clock(bounds[1].strip().split()[0])
        timing(start,end)
        body='\n'.join(lines[index+1:]).strip()
        if body: result.append((bounds[0].strip()+'–'+bounds[1].strip().split()[0], body, start, end))
    if not result: raise ValueError('字幕中没有有效的时间段和文字，请检查 SRT/VTT 格式')
    return result


def decorate(store, material):
    linked=store.db.execute('SELECT audio_id FROM material_audio WHERE material_id=?',(material['id'],)).fetchone()
    material['linkedAudioId']=material['id'] if material['kind']=='audio' else linked['audio_id'] if linked and not store.features_store.is_deleted(store,'materials',linked['audio_id']) else None
    material['recordingMarkers']=recording_markers.timeline(store,material)
    pipeline=store.db.execute('SELECT * FROM material_pipeline WHERE material_id=?',(material['id'],)).fetchone()
    material['pipeline']=dict(pipeline) if pipeline else None
    sections={row['segment_id']:(row['section_title'],row['section_index']) for row in store.rows('SELECT segment_id,section_title,section_index FROM segment_sections WHERE segment_id IN (SELECT id FROM segments WHERE material_id=?)',(material['id'],))}
    for span in material['segments']:
        if span['id'] in sections: span['sectionTitle'],span['sectionIndex']=sections[span['id']]
        mode=store.db.execute('SELECT mode FROM segment_review_mode WHERE segment_id=?',(span['id'],)).fetchone()
        span['reviewMode']=mode['mode'] if mode else 'manual'
        row=store.db.execute('SELECT start,end,origin FROM segment_times WHERE segment_id=?',(span['id'],)).fetchone()
        if row: span.update(start=row['start'],end=row['end'],timingSource=row['origin'])
        elif material['kind']=='audio':
            # Read existing timestamped ASR drafts without mutating old libraries.
            try:
                a,b=re.split('[–—]',span['page'])
                start,end=clock(a),clock(b)
                timing(start,end)
                span.update(start=start,end=end,timingSource='旧转写时间戳')
            except ValueError: pass


def normalize_evidence(snap, result):
    """Keep unsupported term suggestions for human review, never auto-apply them.

    Anchors and the remaining contract still require strict validation. A model's
    certainty or an invented reference cannot become authority to alter a term.
    """
    result=copy.deepcopy(result)
    sources={s['id']:s for s in snap.get('evidence',[])+snap.get('referenceEvidence',[])}
    allowed=set(snap.get('referenceUsedIds',sources)) & sources.keys()
    spans=result.get('segments')
    if not isinstance(spans,list):
        if not snap.get('automatic'):return result
        spans=[];result['segments']=[]
    for span in spans:
        if not isinstance(span,dict) or not isinstance(span.get('edits'),list):continue
        for edit in span['edits']:
            if not isinstance(edit,dict) or edit.get('kind')!='术语' or edit.get('confidence') not in {'较确定','需确认'}:continue
            if not isinstance(edit.get('reason'),str) or not 0<len(edit['reason'])<=600 or not isinstance(edit.get('after'),str):continue
            ids=edit.get('sourceIds');warning=None
            if not isinstance(ids,list) or not all(isinstance(x,str) for x in ids):
                ids=[];warning='AI 没有提供可核查的资料出处'
            elif not set(ids)<=allowed:
                ids=list(dict.fromkeys(x for x in ids if x in allowed));warning='AI 给出的部分出处不属于本次参考资料，无法核查'
            elif not ids:
                warning='AI 没有提供可核查的资料出处'
            elif edit['confidence']=='较确定' and not any(edit['after'].strip() and edit['after'].strip() in sources[x]['text'] for x in ids):
                warning='所引资料中没有找到建议术语的直接表述，无法确认此修改'
            if warning:
                edit['sourceIds']=ids
                edit['confidence']='需确认'
                # Keep the proposed wording visible, but original text unchanged
                # until the user explicitly accepts this individual suggestion.
                notice=warning+'；此术语建议仅供你核对，原文暂不修改。请结合资料或回听后接受或忽略。'
                if edit.get('evidenceNotice')!=notice:
                    edit['reason']=(notice+' AI 原因：'+edit['reason'])[:600]
                edit['evidenceNotice']=notice
    if not snap.get('automatic'):
        return result
    # Suggestions are optional edits, not the source itself. Malformed or empty
    # suggestions must never discard a class's original transcript.
    expected=[s for s in snap['materialSegments'] if re.sub(r'(?m)^备注[：:]\s*$', '', s['text']).strip()]
    proposed={};warnings=[]
    for span in result.get('segments',[]) if isinstance(result.get('segments'),list) else []:
        if isinstance(span,dict) and span.get('segmentId') not in proposed:proposed[span.get('segmentId')]=span
    normalized=[]
    for source in expected:
        span=proposed.get(source['id'],{});edits=span.get('edits',[]);safe=[]
        if not isinstance(edits,list):edits=[];warnings.append('一段校对建议格式无效，原文保留')
        for edit in edits[:4000]:
            if not isinstance(edit,dict) or not isinstance(edit.get('before'),str) or not 0<len(edit['before'])<=200 or not isinstance(edit.get('after'),str):
                warnings.append('跳过格式无效的建议，原文保留');continue
            edit=dict(edit);before=edit['before'];start,end=edit.get('start'),edit.get('end')
            if type(start)!=int or type(end)!=int or not 0<=start<end<=len(source['text']) or source['text'][start:end]!=before:
                start=source['text'].find(before)
                if start<0 or source['text'].find(before,start+len(before))>=0:
                    warnings.append('一条建议未准确引用原句，未修改原文');continue
                end=start+len(before)
            edit.update(start=start,end=end)
            edit['reason']=str(edit.get('reason') or 'AI 未给出充分说明，原文保留')[:600]
            if edit.get('confidence') not in {'较确定','需确认'}:edit['confidence']='需确认'
            values=edit.get('sourceIds');valid_ids=[x for x in values if isinstance(x,str) and x in allowed] if isinstance(values,list) else []
            if valid_ids!=values:edit['confidence']='需确认'
            edit['sourceIds']=list(dict.fromkeys(valid_ids))
            if edit.get('kind') not in {'文字','标点','术语','符号公式','待确认'} or len(edit['after'])>200:
                edit['kind']='待确认'
            if edit['kind']=='待确认':
                if edit['after']!=before:edit['suggestedAfter']=edit['after'][:200];edit['reason']=('AI 提议“'+edit['after'][:200]+'”，尚不能确认。'+edit['reason'])[:600]
                edit.update(after=before,confidence='需确认')
            elif edit['after']==before:
                warnings.append('忽略未改变原文的建议');continue
            safe.append(edit)
        safe.sort(key=lambda e:(e['start'],e['end']));selected=[];last=0
        for edit in safe:
            if edit['start']<last:warnings.append('忽略互相重叠的建议，原文保留');continue
            selected.append(edit);last=edit['end']
        normalized.append(dict(segmentId=source['id'],page=source['page'],edits=selected))
    result['segments']=normalized
    previous=result.get('normalizationWarnings',[])
    if not isinstance(previous,list):previous=[]
    if warnings or previous:result['normalizationWarnings']=list(dict.fromkeys([w for w in previous if isinstance(w,str)]+warnings))
    return result


def validate(snap, result):
    expected={s['id']:s for s in snap['materialSegments'] if re.sub(r'(?m)^备注[：:]\s*$', '', s['text']).strip()}
    spans=result.get('segments')
    if not isinstance(spans,list) or len(spans)!=len(expected): raise ValueError('校对建议遗漏资料片段')
    seen=set(); refs=set(snap['referenceUsedIds']) if 'referenceUsedIds' in snap else {s['id'] for s in snap.get('evidence',[])+snap.get('referenceEvidence',[])}
    for span in spans:
        if not isinstance(span,dict) or span.get('segmentId') not in expected or span['segmentId'] in seen: raise ValueError('校对建议片段无效或重复')
        key=span['segmentId'];seen.add(key);source=expected[key]
        if span.get('page')!=source['page'] or not isinstance(span.get('edits'),list) or len(span['edits'])>4000: raise ValueError('校对建议结构无效')
        last=0
        for edit in span['edits']:
            if not isinstance(edit,dict): raise ValueError('校对建议无效')
            start,end=edit.get('start'),edit.get('end')
            if type(start)!=int or type(end)!=int or not last<=start<end<=len(source['text']) or source['text'][start:end]!=edit.get('before'): raise ValueError('校对建议原文定位无效或重叠')
            last=end
            if not isinstance(edit.get('before'),str) or len(edit['before'])>200 or not isinstance(edit.get('after'),str) or len(edit['after'])>200 or not isinstance(edit.get('reason'),str) or not 0<len(edit['reason'])<=600: raise ValueError('校对建议文字无效')
            if edit.get('kind') not in {'文字','标点','术语','符号公式','待确认'} or edit.get('confidence') not in {'较确定','需确认'}: raise ValueError('校对建议类型无效')
            ids=edit.get('sourceIds')
            if not isinstance(ids,list): ids=[]
            # Unknown reference IDs are dropped rather than failing the whole
            # lesson: the edit itself can still be a safe wording correction.
            edit['sourceIds']=[x for x in ids if isinstance(x,str) and x in refs]
            if edit['kind']=='术语' and edit['confidence']=='较确定' and not edit['sourceIds']:
                edit['confidence']='需确认'
            if edit['kind']=='待确认':
                # A model sometimes attaches a rewrite to an uncertain note.
                # Keep the note, but never apply it as a fact: the original
                # text stays and the person sees the reason.
                edit['after']=edit['before'];edit['confidence']='需确认'
            elif edit['after']==edit['before']: raise ValueError('修改建议没有变化')


def invalidate(store, ids):
    for block in store.rows('SELECT id,sources FROM blocks'):
        if set(ids)&{ref['segmentId'] for ref in json.loads(block['sources'])}:
            store.db.execute('UPDATE blocks SET source_stale=1 WHERE id=?',(block['id'],))


def adopt(store, item, snap, result):
    formatted = {}
    spellings = pipeline_store.lesson_spellings(snap)
    for span in result['segments']:
        original=next(s for s in snap['materialSegments'] if s['id']==span['segmentId'])
        store.db.execute('INSERT INTO proofread_reviews VALUES(?,?,?,?)',(item['id'],original['id'],original['text'],original['version']))
        anchored = []
        for edit in span['edits']:
            safe = pipeline_store.spelling_rule(edit,original['text'],spellings) is True
            state = 'accepted' if safe else 'pending'
            detail = dict(edit,automaticDecision=True) if safe else edit
            anchored.append(dict(detail,state=state))
            store.db.execute('INSERT INTO proofread_edits(id,job_id,segment_id,detail,state) VALUES(?,?,?,?,?)',(uuid.uuid4().hex,item['id'],original['id'],json.dumps(detail,ensure_ascii=False),state))
        if any(e['state']=='accepted' for e in anchored):
            formatted[original['id']] = dict(baseText=original['text'],expectedVersion=original['version'],edits=anchored)
        store.db.execute('UPDATE segments SET reviewed=0 WHERE id=?',(original['id'],))
    if formatted:
        write_review_spans(store,item['id'],snap['materialId'],formatted,confirm=False)
    invalidate(store,[s['segmentId'] for s in result['segments']])
    store.db.execute("UPDATE materials SET status='review' WHERE id=?",(snap['materialId'],))


def rendered(base, edits, include_flags=False):
    result=[];cursor=0
    for edit in edits:
        result.append(base[cursor:edit['start']])
        result.append(edit['after'] if edit['state']=='accepted' else edit['before'])
        if edit['state']=='flagged' and include_flags: result.append(' [待确认：'+edit['reason']+']')
        cursor=edit['end']
    result.append(base[cursor:]);return ''.join(result)


def seed_suggestion(base,edit):
    """Recover a missing candidate only for the specific pending occurrence."""
    before=edit['before']
    if (edit['state']!='pending' or edit['kind']=='符号公式' or before.count('总和')!=1
            or '种核' in edit['after'] or '种核' in (edit.get('suggestedAfter') or '')
            or re.search('未完整|未通过|没有准确引用|格式不完整|未应用这些建议',edit['reason'])
            or base[edit['start']:edit['end']]!=before):return None
    pos=edit['start']+before.index('总和')
    left,right=base[max(0,pos-55):pos],base[pos+2:pos+57]
    if not re.search(r'(?:提供|加入|形成|作为|组成|添加|产生|叫做|称为)(?:了|的|这样|这种|这个|一个|这样一个){0,3}$',left):return None
    if not re.search(r'微丝|[肌机]动蛋白|低聚物|限速步骤|亚基|成核反应|快速延长',left+' '+right):return None
    clause=re.split('[。，；]',left[-12:])[-1]+re.split('[。，；]',right[:8])[0]
    if re.search(r'长度|数值|数量|大小|质量|分数|面积|总量|之和|相加|求和|等于',clause):return None
    return before.replace('总和','种核')


def seed_pages(store,material_id,snap):
    # A legacy provider saw only its selected excerpts. Verify separately
    # against current, in-scope pages, and label this as a LOCAL suggestion.
    original={r['id']:r['text'] for r in snap.get('referenceEvidence',[])
              if r.get('useTerms') is not False and r.get('role') not in ('ignore','lecture')
              and re.search(r'低聚物\s*[（(]\s*种核\s*[）)]',r['text'])}
    if not original:return []
    materials={r['materialId'] for r in snap['referenceEvidence'] if r['id'] in original}
    pages,_=pipeline_store.references(store,store.exists('materials',material_id),materials,terms_only=True)
    return [r for r in pages if r['role'] not in ('ignore','lecture') and original.get(r['id'])==r['text']][:3]


def listing(store, material_id):
    store.exists('materials',material_id)
    rows=store.rows("SELECT j.* FROM cloud_jobs j WHERE action='proofread' AND adopted=1 ORDER BY created DESC,j.rowid DESC")
    item=next((r for r in rows if json.loads(r['snapshot']).get('materialId')==material_id and not json.loads(r['snapshot']).get('assistVersion')),None)
    if not item: return None
    snap=json.loads(item['snapshot']);context_stale=False
    try: pipeline_store.check_references(store,snap)
    except ValueError: context_stale=True
    for source in snap.get('evidence',[]):
        current=store.exists('segments',source['id'])
        if not current['active'] or not current['reviewed'] or current['version']!=source['version']: context_stale=True
    spans=[];seed_refs=None;blocked=None
    spellings = pipeline_store.lesson_spellings(snap)
    for row in store.rows('SELECT * FROM proofread_reviews WHERE job_id=?',(item['id'],)):
        segment=store.exists('segments',row['segment_id'])
        edits=[{**json.loads(e['detail']),'id':e['id'],'state':e['state']} for e in store.rows('SELECT * FROM proofread_edits WHERE job_id=? AND segment_id=? ORDER BY rowid',(item['id'],segment['id']))]
        variants=(rendered(row['base_text'],edits),rendered(row['base_text'],edits,include_flags=True))
        text_stale=not segment['active'] or segment['version']!=row['version'] or segment['text'] not in variants and source_view(store,segment) not in variants
        stale=context_stale or text_stale
        if not stale and not segment['reviewed'] and '总和' in row['base_text']:
            for e in edits:
                candidate=seed_suggestion(row['base_text'],e)
                if not candidate:continue
                if seed_refs is None:seed_refs=seed_pages(store,material_id,snap)
                if not seed_refs:continue
                if blocked is None:
                    try:from . import review_assist
                    except ImportError:import review_assist
                    blocked=review_assist.blocked_segments(store,material_id)
                if segment['id'] in blocked:continue
                pages='、'.join(r['location'] for r in seed_refs)
                prior=e.get('suggestedAfter',e['after'])
                note='原建议：“'+(prior or '删除')+'”。' if prior!=e['before'] else ''
                e.update(kind='待确认',confidence='需确认',after=e['before'],suggestedAfter=candidate,
                         localSeedSources=[r['id'] for r in seed_refs],
                         separateReview=bool(note and e['before']!='总和'),
                         reason=('本地资料核对：'+pages+' 写作“低聚物（种核）”。仅建议核对这个词，其余原话不变。'+note+e['reason'])[:600])
        for e in edits:
            e['formatOnly'] = e['state']=='pending' and pipeline_store.spelling_rule(e,row['base_text'],spellings) is True
        accepted_only = (not stale and not segment['reviewed'] and bool(edits)
                         and all(e['state']=='accepted' and not e.get('separateReview') for e in edits)
                         and segment['text']==variants[0] and bool(segment['text'].strip())
                         and not any(mark in segment['text'] for mark in ('〔?〕','待确认')))
        spans.append(dict(segmentId=segment['id'],page=segment['page'],baseText=row['base_text'],expectedVersion=row['version'],stale=stale,textStale=text_stale,referenceStale=context_stale,edits=edits,acceptedOnly=accepted_only))
    result=json.loads(item['result']) if item.get('result') else {}
    return dict(jobId=item['id'],segments=spans,references=[dict(id=r['id'],location=r['location'],reviewed=r['reviewed']) for r in snap.get('referenceEvidence',[]) if 'referenceUsedIds' not in snap or r['id'] in snap['referenceUsedIds']],unavailable=snap.get('referenceUnavailable',[]),warnings=result.get('normalizationWarnings',[]))


def source_view(store, segment):
    """Remove only machine annotations proven by persisted review history.

    No regex removal of user brackets or formulas; original and history remain
    immutable. A manually changed segment is left verbatim.
    """
    text=segment['text']
    if ' [待确认：' not in text:return text
    rows=store.rows('SELECT * FROM proofread_reviews WHERE segment_id=? ORDER BY rowid',(segment['id'],))
    variants={};owned=False
    for row in rows:
        edits=[{**json.loads(e['detail']),'state':e['state']} for e in store.rows('SELECT * FROM proofread_edits WHERE job_id=? AND segment_id=? ORDER BY rowid',(row['job_id'],segment['id']))]
        base=row['base_text'];inherited=variants.get(base,[])
        for flags in (False,True):
            result=[];ranges=[];cursor=0;length=0
            def append_source(start,end):
                nonlocal length
                result.append(base[start:end])
                for left,right in inherited:
                    a,b=max(left,start),min(right,end)
                    if a<b:ranges.append((length+a-start,length+b-start))
                length+=end-start
            for edit in edits:
                append_source(cursor,edit['start'])
                value=edit['after'] if edit['state']=='accepted' else edit['before']
                result.append(value)
                # Later automatic proofreading may edit words *inside* an old
                # explanation. Propagate provenance, never match bracket syntax.
                if any(left<=edit['start'] and edit['end']<=right for left,right in inherited):ranges.append((length,length+len(value)))
                elif edit['state']!='accepted':
                    for left,right in inherited:
                        a,b=max(left,edit['start']),min(right,edit['end'])
                        if a<b:ranges.append((length+a-edit['start'],length+b-edit['start']))
                length+=len(value)
                if flags and edit['state']=='flagged':
                    marker=' [待确认：'+edit['reason']+']';result.append(marker);ranges.append((length,length+len(marker)));length+=len(marker)
                cursor=edit['end']
            append_source(cursor,len(base));value=''.join(result);variants[value]=ranges
            if segment['version']==row['version'] and text==value:owned=True
    if not owned or text not in variants:return text
    ranges=sorted(variants[text]);result=[];cursor=0
    for start,end in ranges:
        if start>cursor:result.append(text[cursor:start])
        cursor=max(cursor,end)
    result.append(text[cursor:]);return ''.join(result)


def assert_resolved(store, segment):
    current=listing(store,segment['material_id'])
    span=next((s for s in (current or {}).get('segments',[]) if s['segmentId']==segment['id']),None)
    if span and not span['stale'] and any(e['state']=='pending' for e in span['edits']): raise ValueError('请先接受、忽略或标记未处理的 AI 校对建议，再确认文字')


def assert_material_resolved(store, material_id):
    current=listing(store,material_id)
    if current and any(not span['stale'] and any(e['state']=='pending' for e in span['edits']) for span in current['segments']):
        raise ValueError('请先接受、忽略或标记未处理的 AI 校对建议，再确认文字')


def write_review_spans(store, job_id, material_id, edited, *, confirm, new_flags=()):
    """Persist decisions and their anchored text in the caller's transaction."""
    changed = []
    for key, span in edited.items():
        current = store.exists('segments', key)
        if not current['active'] or current['version'] != span['expectedVersion']:
            raise ValueError('文字已修改，请重新预校对')
        text = rendered(span['baseText'], span['edits'])
        unresolved = any(e['state'] in {'pending', 'flagged'} for e in span['edits'])
        reviewed = int(confirm and not unresolved)
        if text != current['text'] or key in new_flags:
            changed.append(key)
            store.db.execute('UPDATE segments SET text=?,version=version+1,reviewed=? WHERE id=?', (text, reviewed, key))
            store.db.execute('UPDATE proofread_reviews SET version=version+1 WHERE job_id=? AND segment_id=?', (job_id, key))
        elif reviewed != current['reviewed'] and (reviewed or unresolved):
            store.db.execute('UPDATE segments SET reviewed=? WHERE id=?', (reviewed, key))
    if changed:
        invalidate(store, changed)
        store.db.execute("UPDATE materials SET status='review' WHERE id=?", (material_id,))
    return changed


def automatic_state(edit, sources):
    if edit.get('localSeedSources'):return 'pending'
    if pipeline_store.spelling_rule(edit) is not None:
        return 'accepted' if edit.get('formatOnly') else 'pending'
    reason = edit.get('reason') or ''
    if reason.startswith(('本批校对结果未完整返回', '本批请求未完整返回', 'AI 校对建议格式不完整')):
        return 'pending'
    if any(mark in reason for mark in ('AI 的建议没有准确引用',
            '本段有 ', 'AI 没有提供可核查的资料出处', '所引资料中没有找到建议术语', '原文暂不修改')):
        return 'ignored'
    if edit['kind'] == '术语':
        if edit['confidence'] != '较确定':
            return 'pending'
        term = ''.join(edit['after'].split()).casefold()
        if (len(term) >= 2 and not pipeline_store.protected_math_change(edit['before'], edit['after'])
                and any(term in sources.get(sid, '') for sid in edit['sourceIds'])):
            return 'accepted'
        return 'pending'
    return 'accepted' if pipeline_store.automatic_edit(edit, []) else 'pending'


def automatic_review(store, material_id, *, finalize):
    data = listing(store, material_id)
    if not data:
        return dict(accepted=0, ignored=0, pending=0, changed=0)
    job_id = data['jobId']
    snap = json.loads(store.cloud_store.job(store, job_id)['snapshot'])
    sources = {s['id']: ''.join(s['text'].split()).casefold()
               for s in snap.get('evidence', []) + snap.get('referenceEvidence', [])}
    originals = {s['id']: s for s in snap['materialSegments']}
    edited = {}
    accepted = ignored = 0
    with store.db:
        for span in data['segments']:
            key = span['segmentId']
            if span['referenceStale']:
                continue
            legacy = span['textStale']
            if legacy:
                # 2.4.1 could mark edits accepted without ever writing text.
                # Only recover on explicit re-application to the untouched snapshot.
                original = originals.get(key)
                current = store.exists('segments', key)
                if not (finalize and original and current['active']
                        and current['version'] == span['expectedVersion'] == original['version']
                        and current['text'] == span['baseText'] == original['text']
                        and any(e['state'] == 'accepted' for e in span['edits'])):
                    continue
                edited[key] = span
            for edit in span['edits']:
                if edit['state'] != 'pending' and not (legacy and edit['state'] == 'accepted'):
                    continue
                state = automatic_state(edit, sources)
                if state == edit['state']:
                    continue
                detail={k:v for k,v in edit.items() if k not in {'id','state'}}
                detail['automaticDecision']=True
                store.db.execute('UPDATE proofread_edits SET state=?,detail=? WHERE id=?',(state,json.dumps(detail,ensure_ascii=False),edit['id']))
                edit['state'] = state
                accepted += state == 'accepted'
                ignored += state == 'ignored'
                edited[key] = span
        changed = write_review_spans(store, job_id, material_id, edited, confirm=False)
        counts = {row['state']: row['n'] for row in store.rows(
            'SELECT state,COUNT(*) AS n FROM proofread_edits WHERE job_id=? GROUP BY state', (job_id,))}
        pending = counts.get('pending', 0)
        if finalize:
            unreviewed = store.db.execute("SELECT 1 FROM segments WHERE material_id=? AND active=1 AND reviewed=0 AND TRIM(text)<>'' LIMIT 1", (material_id,)).fetchone()
            state = 'awaiting_review' if pending or unreviewed else 'ready'
            store.db.execute('''INSERT INTO material_pipeline(material_id,state,proof_job,applied,error,updated) VALUES(?,?,?,?,NULL,?)
                ON CONFLICT(material_id) DO UPDATE SET state=excluded.state,proof_job=excluded.proof_job,applied=excluded.applied,error=NULL,updated=excluded.updated''',
                (material_id, state, job_id, counts.get('accepted', 0), pipeline_store.stamp()))
    return dict(accepted=accepted, ignored=ignored, pending=pending, changed=len(changed))


def dispatch(store, method, p):
    if method.startswith('review.assist_'):
        try:from . import review_assist
        except ImportError:import review_assist
        return review_assist.dispatch(store,method,p)
    if method.startswith('review.marker'):return recording_markers.dispatch(store,method,p)
    if method=='review.match_audio':
        materials=store.rows("SELECT * FROM materials WHERE lesson_id=? AND id NOT IN (SELECT id FROM deleted_records WHERE table_name='materials')",(p['lessonId'],))
        with store.db:
            match_audio(store,materials)
        return store.lesson(p['lessonId'])
    if method=='proofread.list': return listing(store,p['materialId'])
    if method=='proofread.accept_review':
        item=store.cloud_store.job(store,p['jobId']);snap=json.loads(item['snapshot']);material=store.exists('materials',snap['materialId'])
        data=listing(store,material['id'])
        if not data or data['jobId']!=item['id']: raise ValueError('请使用最新的校对建议')
        if 'finishAccepted' in p:
            versions = p['finishAccepted']
            eligible = {s['segmentId']:s['expectedVersion'] for s in data['segments'] if s['acceptedOnly']}
            if (not isinstance(versions,dict) or not versions or
                    any(k not in eligible or eligible[k]!=v for k,v in versions.items())):
                raise ValueError('部分段落仍有疑问或已变更，请刷新后重新核对')
            with store.db:
                for key,version in versions.items():
                    row=store.db.execute('UPDATE segments SET reviewed=1 WHERE id=? AND version=? AND reviewed=0 AND active=1',(key,version))
                    if row.rowcount!=1:raise ValueError('段落状态已变化，请刷新')
                    store.db.execute("INSERT OR REPLACE INTO segment_review_mode VALUES(?,'manual')",(key,))
                store.db.execute("""UPDATE materials SET status='confirmed' WHERE id=? AND NOT EXISTS
                    (SELECT 1 FROM segments WHERE material_id=? AND active=1 AND reviewed=0)""",
                    (material['id'], material['id']))
            pipeline_store.after_review(store,material['id'])
            return listing(store,material['id'])
        batch = 'selected' in p
        choices = p['selected'] if batch else [p]
        if not isinstance(choices, list) or not choices:
            raise ValueError('请先选择修改建议')
        by_id = {e['id']:(s,e) for s in data['segments'] for e in s['edits']}
        touched, changed, separate = {}, {}, set()
        for choice in choices:
            span, edit = by_id.get(choice.get('editId'), (None, None))
            if (not edit or span['segmentId'] != choice.get('segmentId') or edit['id'] in changed
                    or edit['state'] not in (('pending',) if batch else ('pending','flagged'))):
                raise ValueError('这条建议已处理，请刷新')
            key = span['segmentId']
            if batch and (span['stale'] or choice.get('expectedVersion') != span['expectedVersion']
                          or (key not in touched and store.exists('segments',key)['reviewed'])):
                raise ValueError('文字或参考资料已修改，请刷新后重新核对')
            if span['textStale'] or choice.get('expectedVersion',span['expectedVersion']) != span['expectedVersion']:
                raise ValueError('文字已修改，请刷新后重新核对')
            candidate = edit.get('suggestedAfter') or edit['after']
            if candidate == edit['before']:
                found = re.search(r'(?:疑为|应为|改为|建议(?:改为|核对为))\s*[“"]([^”"]{1,40})[”"]', edit.get('reason') or '')
                if found:
                    candidate = found.group(1)
            if (('expectedSuggestion' in choice and choice['expectedSuggestion'] != edit.get('suggestedAfter'))
                    or (edit.get('localSeedSources') and 'expectedSuggestion' not in choice)
                    or (batch and (candidate == edit['before'] or candidate != choice.get('replacement')))):
                raise ValueError('核对建议或参考资料已变化，请刷新后再采用')
            edit['state'] = 'accepted' if candidate != edit['before'] else 'ignored'
            edit['after'] = candidate
            changed[edit['id']] = edit
            touched[key] = span
            if edit.get('separateReview'):
                separate.add(key)
        # Rebuild once per segment from original anchors, even for repeated words.
        complete = {}
        for key, span in touched.items():
            value = rendered(span['baseText'], span['edits'])
            if batch and ('〔?〕' in value or '待确认' in value):
                continue
            if (p.get('finish',True) is True and key not in separate
                    and not any(e['state'] in {'pending','flagged'} for e in span['edits'])):
                if not value.strip():
                    raise ValueError('空白内容不能标为已校对')
                complete[key] = span
        with store.db:
            for edit in changed.values():
                detail = {k:v for k,v in edit.items() if k not in {'id', 'state','formatOnly'}}
                store.db.execute('UPDATE proofread_edits SET state=?,detail=? WHERE id=?',
                                 (edit['state'], json.dumps(detail, ensure_ascii=False), edit['id']))
            partial = {k:v for k,v in touched.items() if k not in complete}
            if partial:
                write_review_spans(store, item['id'], material['id'], partial, confirm=False)
            if complete:
                write_review_spans(store, item['id'], material['id'], complete, confirm=True)
                store.db.executemany("INSERT OR REPLACE INTO segment_review_mode VALUES(?,'manual')", [(k,) for k in complete])
                store.db.execute("""UPDATE materials SET status='confirmed' WHERE id=? AND NOT EXISTS
                    (SELECT 1 FROM segments WHERE material_id=? AND active=1 AND reviewed=0)""",
                    (material['id'], material['id']))
        pipeline_store.after_review(store,material['id'])
        return listing(store,material['id'])
    if method=='proofread.decide':
        item=store.cloud_store.job(store,p['jobId']);snap=json.loads(item['snapshot'])
        data=listing(store,snap['materialId'])
        if not data or data['jobId']!=item['id']: raise ValueError('请使用最新的校对建议')
        choices=p.get('choices');versions=p.get('expectedVersions',{})
        if not isinstance(choices,list) or not choices or len(choices)>10000 or len({x.get('editId') for x in choices})!=len(choices): raise ValueError('请选择有效的校对建议')
        finish_selected=p.get('finishSelected') is True
        unchanged={c['editId'] for c in choices if c.get('decision')=='confirmUnchanged'}
        if unchanged:
            if not finish_selected or len(unchanged)!=len(choices):raise ValueError('请单独确认已核对的原文')
            eligible=set()
            for span in data['segments']:
                pending=[e for e in span['edits'] if e['state']=='pending']
                if not any(e['id'] in unchanged for e in pending):continue
                if (span['stale'] or any(e['state']=='flagged' for e in span['edits'])
                        or any(e['id'] not in unchanged or e['kind']!='待确认' or e['before']!=e['after']
                               or e.get('suggestedAfter') or e.get('separateReview') or e.get('localSeedSources')
                               or re.search(r'(?:疑为|应为|改为|建议(?:改为|核对为))\s*[“"]([^”"]{1,40})[”"]',e['reason'])
                               for e in pending)
                        or rendered(span['baseText'],span['edits'])!=store.exists('segments',span['segmentId'])['text']):
                    raise ValueError('本段还有其他修改建议或文字已变化，请逐条核对')
                eligible.update(e['id'] for e in pending)
            if eligible!=unchanged:raise ValueError('疑点已处理，请刷新')
            choices=[dict(c,decision='ignore') for c in choices]
        elif finish_selected and any(c.get('decision') not in ('accept','keepOriginal') for c in choices):raise ValueError('只能确认已核对的修改建议')
        edited={};new_flags=set();spans={s['segmentId']:s for s in data['segments']}
        all_edits={e['id']:(s,e) for s in data['segments'] for e in s['edits']}
        for choice in choices:
            if choice.get('editId') not in all_edits or choice.get('decision') not in {'accept','ignore','flag','keepOriginal'}: raise ValueError('校对操作无效')
            span,edit=all_edits[choice['editId']]; key=span['segmentId']
            if choice['decision']=='keepOriginal' and (not finish_selected or edit['kind']=='待确认'
                    or edit.get('separateReview') or edit['before']==edit['after']
                    or any(e['id']!=edit['id'] and e['state'] in ('flagged','pending') for e in span['edits'])):
                raise ValueError('只能逐句确认仅剩一条明确建议的原文')
            if finish_selected and (edit['state']!='pending' or store.exists('segments',key)['reviewed']):raise ValueError('该段已处理，请刷新校对结果')
            stale=span['stale'] or versions.get(key)!=span['expectedVersion']
            if stale and (choice.get('decision')!='ignore' or edit['state']!='flagged'): raise ValueError('文字或参考资料已修改，请保存并重新预校对')
            if stale:
                # Clearing an old annotation is safe even when the page changed;
                # it never edits the segment text.
                store.db.execute("UPDATE proofread_edits SET state='ignored' WHERE id=?",(choice['editId'],))
                continue
            state={'accept':'accepted','ignore':'ignored','keepOriginal':'ignored','flag':'flagged'}[choice['decision']]
            if state=='accepted' and edit['kind']=='待确认' or state=='flagged' and edit['kind']!='待确认': raise ValueError('待确认内容应标记或忽略')
            if edit['state']!='pending' and edit['state']!=state and not (edit['state']=='flagged' and state=='ignored'): raise ValueError('这条建议已处理，请重新预校对以调整')
            if edit['state']=='pending' and state=='flagged':new_flags.add(key)
            edit['state']=state;edited[key]=span
        with store.db:
            for choice in choices:
                store.db.execute('UPDATE proofread_edits SET state=? WHERE id=?',(all_edits[choice['editId']][1]['state'],choice['editId']))
            # Ordinary batch decisions are never whole-line confirmations.
            if finish_selected:
                for key,span in edited.items():
                    value=rendered(span['baseText'],span['edits'])
                    if not value.strip() or '〔?〕' in value or '待确认' in value:raise ValueError('该段还有疑点，不能整段确认')
            write_review_spans(store, item['id'], snap['materialId'], edited, confirm=finish_selected, new_flags=new_flags)
            if finish_selected:
                for key,span in edited.items():
                    if not any(e['state'] in {'pending','flagged'} for e in span['edits']):
                        store.db.execute("INSERT OR REPLACE INTO segment_review_mode VALUES(?,'manual')",(key,))
                store.db.execute("UPDATE materials SET status='confirmed' WHERE id=? AND NOT EXISTS(SELECT 1 FROM segments WHERE material_id=? AND active=1 AND reviewed=0)",(snap['materialId'],snap['materialId']))
        pipeline_store.after_review(store,snap['materialId'])
        return listing(store,snap['materialId'])
    if method=='review.group_sections':
        material=store.exists('materials',p['materialId'])
        # The textbook's own headings win when the chapter has been recognized;
        # otherwise fall back to pause/transition heuristics.
        result=store.transcript_sections.group_by_syllabus(store,material['id'],p.get('textbookMaterialId'))
        return result if result.get('source')=='syllabus' else store.transcript_sections.group(store,material['id'])
    if method in {'review.auto_decide', 'review.auto_apply'}:
        return automatic_review(store, p['materialId'], finalize=method=='review.auto_apply')

    if method=='review.normalize_segments':
        # A rewrite that only removes spoken fillers keeps the segment confirmed:
        # it is a readability pass over text the user already accepted, and the
        # import original stays in `original` for comparison.
        material=store.exists('materials',p['materialId'])
        items=p.get('items')
        confirm_clean=p.get('confirmClean') is True
        if not isinstance(items,list) or len(items)>5000 or (not items and not confirm_clean): raise ValueError('整理结果无效')
        review = listing(store, material['id'])
        spans = (review or {}).get('segments', [])
        unresolved = {span['segmentId'] for span in spans if not span['stale']
                      and any(e['state'] in {'pending', 'flagged'} for e in span['edits'])}
        blocked = unresolved | {span['segmentId'] for span in spans if span['stale']}
        changed=[]
        with store.db:
            if confirm_clean:
                # Older cleanup passes could confirm a line with pending edits.
                store.db.executemany("UPDATE segments SET reviewed=0 WHERE id=? AND reviewed=1 AND id IN (SELECT segment_id FROM segment_review_mode WHERE mode='automatic')",
                                     [(key,) for key in unresolved])
            for item in items:
                if not isinstance(item,dict): raise ValueError('整理结果无效')
                try: segment=store.exists('segments',item.get('segmentId'))
                except ValueError: continue
                if segment['material_id']!=material['id'] or not segment['active']: raise ValueError('整理结果与资料不一致')
                if segment['id'] in blocked: continue
                text=item.get('text') if isinstance(item.get('text'),str) else ''
                if not text.strip() or len(text)>500000 or text==segment['text']: continue
                # A line the cleanup could not read stays unconfirmed even if it
                # was confirmed before: 〔?〕 means a person still has to listen.
                reviewed=0 if '〔?〕' in text else segment['reviewed']
                store.db.execute('UPDATE segments SET text=?,version=version+1,reviewed=? WHERE id=?',(text,reviewed,segment['id']))
                store.db.execute("INSERT OR REPLACE INTO segment_review_mode VALUES(?,'automatic')",(segment['id'],))
                changed.append(segment['id'])
            invalidate(store,changed)
            # A machine pass may confirm the lines it read without doubt; only
            # the ones carrying 〔?〕 still need a person to listen to them.
            confirmed=0
            if confirm_clean:
                for row in store.rows('SELECT id,text FROM segments WHERE material_id=? AND active=1 AND reviewed=0',(material['id'],)):
                    if row['id'] in blocked or not (row['text'] or '').strip() or '〔?〕' in row['text']: continue
                    store.db.execute('UPDATE segments SET reviewed=1 WHERE id=?',(row['id'],))
                    store.db.execute("INSERT OR REPLACE INTO segment_review_mode VALUES(?,'automatic')",(row['id'],))
                    confirmed+=1
            pending=store.db.execute('SELECT 1 FROM segments WHERE material_id=? AND active=1 AND reviewed=0 LIMIT 1',(material['id'],)).fetchone()
            if confirm_clean and not pending and not unresolved:
                store.db.execute("UPDATE materials SET status='ready' WHERE id=?",(material['id'],))
                store.db.execute("UPDATE material_pipeline SET state='ready',error=NULL,updated=? WHERE material_id=?",(pipeline_store.stamp(),material['id']))
            elif pending or unresolved: store.db.execute("UPDATE materials SET status='review' WHERE id=?",(material['id'],))
            elif (changed or confirmed): store.db.execute("UPDATE materials SET status='ready' WHERE id=?",(material['id'],))
        pipeline_store.after_review(store,material['id'])
        return dict(changed=len(changed),confirmed=confirmed,lessonId=material['lesson_id'])
    if method=='review.audio_link':
        material=store.exists('materials',p['materialId']);audio=store.exists('materials',p['audioId']) if p.get('audioId') else None
        if material['kind']!='text' or audio and (audio['kind']!='audio' or audio['lesson_id']!=material['lesson_id']): raise ValueError('请选择本课录音与转写文字关联')
        with store.db:
            store.db.execute('DELETE FROM material_audio WHERE material_id=?',(material['id'],))
            if audio: store.db.execute('INSERT INTO material_audio VALUES(?,?)',(material['id'],audio['id']))
        return store.lesson(material['lesson_id'])
    if method in {'review.segment_remove','review.segment_restore'}:
        # Removing a sentence keeps the row and its recording interval; it only
        # leaves the active transcript, so notes no longer use it and the replay
        # skips that stretch. Only lines the user removed here can be restored;
        # text archived by an earlier transcript replacement stays archived.
        segment=store.exists('segments',p['segmentId'])
        if segment['version']!=p.get('expectedVersion'): raise ValueError('文字已变化，请刷新后再删除')
        if method=='review.segment_remove':
            with store.db:
                store.db.execute('UPDATE segments SET active=0,reviewed=0 WHERE id=?',(segment['id'],))
                store.db.execute('DELETE FROM segment_review_mode WHERE segment_id=?',(segment['id'],))
                store.db.execute('INSERT OR REPLACE INTO removed_segments VALUES(?,?,?)',(segment['id'],segment['material_id'],datetime.now(timezone.utc).isoformat()))
                invalidate(store,[segment['id']])
        else:
            if not store.db.execute('SELECT 1 FROM removed_segments WHERE segment_id=?',(segment['id'],)).fetchone():
                raise ValueError('这段不属于在本页删除的句子，不能从这里恢复')
            with store.db:
                store.db.execute('UPDATE segments SET active=1,reviewed=0 WHERE id=?',(segment['id'],))
                store.db.execute('DELETE FROM removed_segments WHERE segment_id=?',(segment['id'],))
        return store.lesson(store.exists('materials',segment['material_id'])['lesson_id'])
    if method=='review.group_syllabus':
        material=store.exists('materials',p['materialId'])
        return store.transcript_sections.group_by_syllabus(store,material['id'],p.get('textbookMaterialId'))
    if method=='review.removed':
        material=store.exists('materials',p['materialId'])
        rows=store.rows('''SELECT s.id,s.page,s.text,s.version,r.removed FROM removed_segments r JOIN segments s ON s.id=r.segment_id
            WHERE r.material_id=? AND s.active=0 ORDER BY s.position''',(material['id'],))
        return [dict(row) for row in rows]
    if method=='review.timing':
        segment=store.exists('segments',p['segmentId']);material=store.exists('materials',segment['material_id'])
        if not segment['active'] or segment['version']!=p['expectedVersion'] or material['kind'] not in {'text','audio'}: raise ValueError('资料已变化，请刷新后再设置时间')
        timing(p.get('start'),p.get('end'))
        with store.db: store.db.execute('INSERT OR REPLACE INTO segment_times VALUES(?,?,?,?)',(segment['id'],p['start'],p['end'],'手动对齐'))
        return store.lesson(material['lesson_id'])
    if method=='review.split':
        material=store.exists('materials',p['materialId'])
        spans=store.rows('SELECT * FROM segments WHERE material_id=? AND active=1',(material['id'],))
        if material['kind']!='text' or len(spans)!=1 or spans[0]['version']!=p['expectedVersion']: raise ValueError('仅支持将当前单段文字拆为多个段落，请先保存修改')
        span=spans[0];parts=[s.strip() for s in re.split(r'\n+|(?<=。)',span['text']) if s.strip()]
        if len(parts)<2: raise ValueError('没有找到分段位置，请在文字中添加换行后保存')
        with store.db:
            store.db.execute('UPDATE segments SET active=0,reviewed=0 WHERE id=?',(span['id'],))
            for index,part in enumerate(parts):
                store.db.execute('INSERT INTO segments(id,material_id,position,page,original,text) VALUES(?,?,?,?,?,?)',(uuid.uuid4().hex,material['id'],index,f'第 {index+1} 段',part,part))
            invalidate(store,[span['id']]);store.db.execute("UPDATE materials SET status='review' WHERE id=?",(material['id'],))
        return store.lesson(material['lesson_id'])
    raise ValueError('不支持的校对操作')
