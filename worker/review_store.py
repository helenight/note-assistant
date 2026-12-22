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
    for span in result['segments']:
        original=next(s for s in snap['materialSegments'] if s['id']==span['segmentId'])
        store.db.execute('INSERT INTO proofread_reviews VALUES(?,?,?,?)',(item['id'],original['id'],original['text'],original['version']))
        for edit in span['edits']:
            store.db.execute('INSERT INTO proofread_edits(id,job_id,segment_id,detail) VALUES(?,?,?,?)',(uuid.uuid4().hex,item['id'],original['id'],json.dumps(edit,ensure_ascii=False)))
        store.db.execute('UPDATE segments SET reviewed=0 WHERE id=?',(original['id'],))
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


def listing(store, material_id):
    store.exists('materials',material_id)
    rows=store.rows("SELECT j.* FROM cloud_jobs j WHERE action='proofread' AND adopted=1 ORDER BY created DESC")
    item=next((r for r in rows if json.loads(r['snapshot']).get('materialId')==material_id),None)
    if not item: return None
    snap=json.loads(item['snapshot']);context_stale=False
    try: pipeline_store.check_references(store,snap)
    except ValueError: context_stale=True
    for source in snap.get('evidence',[]):
        current=store.exists('segments',source['id'])
        if not current['active'] or not current['reviewed'] or current['version']!=source['version']: context_stale=True
    spans=[]
    for row in store.rows('SELECT * FROM proofread_reviews WHERE job_id=?',(item['id'],)):
        segment=store.exists('segments',row['segment_id'])
        edits=[{**json.loads(e['detail']),'id':e['id'],'state':e['state']} for e in store.rows('SELECT * FROM proofread_edits WHERE job_id=? AND segment_id=? ORDER BY rowid',(item['id'],segment['id']))]
        variants=(rendered(row['base_text'],edits),rendered(row['base_text'],edits,include_flags=True))
        text_stale=not segment['active'] or segment['version']!=row['version'] or segment['text'] not in variants and source_view(store,segment) not in variants
        stale=context_stale or text_stale
        spans.append(dict(segmentId=segment['id'],page=segment['page'],baseText=row['base_text'],expectedVersion=row['version'],stale=stale,textStale=text_stale,referenceStale=context_stale,edits=edits))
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


def dispatch(store, method, p):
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
        span=next((s for s in data['segments'] if s['segmentId']==p['segmentId']),None)
        edit=next((e for e in (span['edits'] if span else []) if e['id']==p['editId']),None)
        if not span or not edit or edit['state'] not in {'pending','flagged'}: raise ValueError('这条建议已处理，请刷新')
        current=store.exists('segments',span['segmentId'])
        candidate=edit.get('suggestedAfter') or (edit['after'] if edit['after']!=edit['before'] else None)
        if not candidate:
            found=re.search(r'(?:疑为|应为|改为|建议(?:改为|核对为))\s*[“"]([^”"]{1,40})[”"]',edit.get('reason') or '')
            candidate=found.group(1) if found else None
        changed=False
        text=current['text']
        # A text-stale suggestion refers to wording that has already moved on.
        # Never overwrite the person's newer text with it; clearing it confirms
        # the line as it stands now. A reference-only change does not invalidate
        # an anchored wording edit.
        if span.get('textStale',span['stale']):
            candidate=None
        if candidate and candidate!=edit['before']:
            index=text.find(edit['before'])
            if index<0: raise ValueError('原文已修改，找不到这条建议的原位置；请重新预校对')
            text=text[:index]+candidate+text[index+len(edit['before']):]
            changed=True
        with store.db:
            store.db.execute('UPDATE proofread_edits SET state=? WHERE id=?',('accepted' if changed else 'ignored',edit['id']))
            # The rest of this segment is now judged by the person; stale anchors
            # from the same segment must not remain as pending work.
            store.db.execute("UPDATE proofread_edits SET state='ignored' WHERE job_id=? AND segment_id=? AND id<>? AND state='pending'",(item['id'],span['segmentId'],edit['id']))
            store.db.execute('UPDATE segments SET text=?,version=version+1,reviewed=1 WHERE id=?',(text,span['segmentId']))
            store.db.execute('UPDATE proofread_reviews SET version=version+1 WHERE job_id=? AND segment_id=?',(item['id'],span['segmentId']))
        try: invalidate(store,[span['segmentId']])
        except Exception: pass
        try: pipeline_store.after_review(store,material['id'])
        except Exception: pass
        return listing(store,material['id'])
    if method=='proofread.decide':
        item=store.cloud_store.job(store,p['jobId']);snap=json.loads(item['snapshot'])
        data=listing(store,snap['materialId'])
        if not data or data['jobId']!=item['id']: raise ValueError('请使用最新的校对建议')
        choices=p.get('choices');versions=p.get('expectedVersions',{});confirm=p.get('confirm',True)
        if not isinstance(choices,list) or not choices or len(choices)>10000 or len({x.get('editId') for x in choices})!=len(choices): raise ValueError('请选择有效的校对建议')
        edited={};new_flags=set();spans={s['segmentId']:s for s in data['segments']}
        all_edits={e['id']:(s,e) for s in data['segments'] for e in s['edits']}
        for choice in choices:
            if choice.get('editId') not in all_edits or choice.get('decision') not in {'accept','ignore','flag'}: raise ValueError('校对操作无效')
            span,edit=all_edits[choice['editId']]; key=span['segmentId']
            stale=span['stale'] or versions.get(key)!=span['expectedVersion']
            if stale and (choice.get('decision')!='ignore' or edit['state']!='flagged'): raise ValueError('文字或参考资料已修改，请保存并重新预校对')
            if stale:
                # Clearing an old annotation is safe even when the page changed;
                # it never edits the segment text.
                store.db.execute("UPDATE proofread_edits SET state='ignored' WHERE id=?",(choice['editId'],))
                continue
            state={'accept':'accepted','ignore':'ignored','flag':'flagged'}[choice['decision']]
            if state=='accepted' and edit['kind']=='待确认' or state=='flagged' and edit['kind']!='待确认': raise ValueError('待确认内容应标记或忽略')
            if edit['state']!='pending' and edit['state']!=state and not (edit['state']=='flagged' and state=='ignored'): raise ValueError('这条建议已处理，请重新预校对以调整')
            if edit['state']=='pending' and state=='flagged':new_flags.add(key)
            edit['state']=state;edited[key]=span
        with store.db:
            for choice in choices:
                store.db.execute('UPDATE proofread_edits SET state=? WHERE id=?',(all_edits[choice['editId']][1]['state'],choice['editId']))
            changed=[]
            for key,span in edited.items():
                text=rendered(span['baseText'],span['edits']);current=store.exists('segments',key)
                pending=any(e['state']=='pending' for e in span['edits'])
                flagged=any(e['state']=='flagged' for e in span['edits'])
                # A person resolved every suggestion for this line; accepting or
                # ignoring is the confirmation, so it leaves the to-do list.
                reviewed=1 if confirm and not pending and not flagged else 0
                if text!=current['text'] or key in new_flags:
                    changed.append(key)
                    store.db.execute('UPDATE segments SET text=?,version=version+1,reviewed=? WHERE id=?',(text,reviewed,key))
                    store.db.execute('UPDATE proofread_reviews SET version=version+1 WHERE job_id=? AND segment_id=?',(item['id'],key))
                elif reviewed and not current['reviewed']:
                    store.db.execute('UPDATE segments SET reviewed=1 WHERE id=?',(key,))
            invalidate(store,changed)
            if changed: store.db.execute("UPDATE materials SET status='review' WHERE id=?",(snap['materialId'],))
        pipeline_store.after_review(store,snap['materialId'])
        return listing(store,snap['materialId'])
    if method=='review.group_sections':
        material=store.exists('materials',p['materialId'])
        # The textbook's own headings win when the chapter has been recognized;
        # otherwise fall back to pause/transition heuristics.
        result=store.transcript_sections.group_by_syllabus(store,material['id'],p.get('textbookMaterialId'))
        return result if result.get('source')=='syllabus' else store.transcript_sections.group(store,material['id'])
    if method=='review.auto_decide':
        material=store.exists('materials',p['materialId'])
        item=None
        for row in store.rows("SELECT * FROM cloud_jobs WHERE action='proofread' AND adopted=1 ORDER BY created DESC"):
            try: snap=json.loads(row['snapshot'])
            except (TypeError,ValueError): continue
            if snap.get('materialId')==material['id']: item=row;break
        if not item: return dict(accepted=0,pending=0)
        accepted=pending=ignored=0;ceiling=0
        with store.db:
            rows=store.rows("SELECT * FROM proofread_edits WHERE job_id=? AND state='pending'",(item['id'],))
            details={}
            for edit in rows:
                try: detail=json.loads(edit['detail'])
                except (TypeError,ValueError): pending+=1;continue
                details[edit['id']]=detail
                # Deterministic wording/punctuation edits are safe to apply
                # automatically; factual or uncertain edits stay for a person.
                reason=detail.get('reason') or ''
                fallback=any(mark in reason for mark in ('本批校对结果未完整返回','校对建议格式不完整','AI 的建议没有准确引用','本段有 ','AI 没有提供可核查的资料出处','所引资料中没有找到建议术语','原文暂不修改'))
                if fallback:
                    store.db.execute("UPDATE proofread_edits SET state='ignored' WHERE id=?",(edit['id'],))
                    ignored+=1
                elif detail.get('confidence')=='较确定' and detail.get('kind')!='待确认' and detail.get('after')!=detail.get('before'):
                    store.db.execute("UPDATE proofread_edits SET state='accepted' WHERE id=?",(edit['id'],))
                    accepted+=1
                else:
                    pending+=1
            # Keep the human load bounded: at most ~15% of lines may still be
            # waiting for a person (about 1.4x the previous manual load). Only
            # wording/punctuation/formula edits are auto-accepted for this cap;
            # factual "待确认" edits are never swallowed.
            total=store.db.execute("SELECT COUNT(*) FROM segments WHERE material_id=? AND active=1 AND TRIM(COALESCE(text,''))<>''",(material['id'],)).fetchone()[0]
            waiting={edit['segment_id'] for edit in rows if edit['id'] in details and details[edit['id']].get('kind')!='待确认' and details[edit['id']].get('after')!=details[edit['id']].get('before')}
            ceiling=max(20,int(total*.15))
            if len(waiting)>ceiling:
                for edit in rows:
                    if len(waiting)<=ceiling: break
                    detail=details.get(edit['id'])
                    if not detail or detail.get('kind')=='待确认' or detail.get('after')==detail.get('before'): continue
                    store.db.execute("UPDATE proofread_edits SET state='accepted' WHERE id=?",(edit['id'],))
                    waiting.discard(edit['segment_id']);accepted+=1;pending=max(0,pending-1)
        return dict(accepted=accepted,pending=pending,ignored=ignored,ceiling=ceiling)

    if method=='review.auto_apply':
        # Apply only what is safe without asking: pure "this may be wrong"
        # flags are retired, wording/punctuation edits are applied, and a
        # terminology change is applied only when its cited reference contains
        # the proposed term. Factual doubts stay pending.
        material=store.exists('materials',p['materialId'])
        item=None
        for row in store.rows("SELECT * FROM cloud_jobs WHERE action='proofread' AND adopted=1 ORDER BY created DESC"):
            try: snap=json.loads(row['snapshot'])
            except (TypeError,ValueError): continue
            if snap.get('materialId')==material['id']: item=row;break
        if not item: return dict(accepted=0,ignored=0,pending=0,changed=0)
        snapshot=json.loads(item['snapshot'])
        sources={e['id']:str(e.get('text') or '') for e in snapshot.get('evidence',[])+snapshot.get('referenceEvidence',[])}
        normalize=lambda value: ''.join(str(value or '').split()).casefold()
        rows=store.rows("SELECT * FROM proofread_edits WHERE job_id=? AND state='pending'",(item['id'],))
        accepted=ignored=pending=0
        accepted_segments=set()
        with store.db:
            for edit in rows:
                try: detail=json.loads(edit['detail'])
                except (TypeError,ValueError): pending+=1;continue
                before=str(detail.get('before') or '');after=str(detail.get('after') or '')
                kind=detail.get('kind');reason=str(detail.get('reason') or '')
                fallback=any(mark in reason for mark in ('本批校对结果未完整返回','校对建议格式不完整','AI 的建议没有准确引用','本段有 ','AI 没有提供可核查的资料出处','所引资料中没有找到建议术语','原文暂不修改'))
                pure=kind=='待确认' and after==before and not detail.get('suggestedAfter')
                safe_text=kind in {'文字','标点'} and after!=before and not pipeline_store.protected_math_change(before,after)
                source_ids=[x for x in (detail.get('sourceIds') or []) if isinstance(x,str)]
                term_ok=kind=='术语' and after!=before and any(normalize(after) in normalize(sources.get(sid,'')) for sid in source_ids)
                confident=detail.get('confidence')=='较确定' and kind!='待确认' and after!=before and not pipeline_store.protected_math_change(before,after)
                if fallback or pure:
                    store.db.execute("UPDATE proofread_edits SET state='ignored' WHERE id=?",(edit['id'],));ignored+=1
                elif safe_text or term_ok or confident:
                    store.db.execute("UPDATE proofread_edits SET state='accepted' WHERE id=?",(edit['id'],));accepted+=1;accepted_segments.add(edit['segment_id'])
                else:
                    pending+=1
            changed=[]
            for segment_id in accepted_segments:
                review=store.db.execute('SELECT * FROM proofread_reviews WHERE job_id=? AND segment_id=?',(item['id'],segment_id)).fetchone()
                if not review: continue
                raw=store.rows("SELECT * FROM proofread_edits WHERE job_id=? AND segment_id=? ORDER BY rowid",(item['id'],segment_id))
                edits=[{**json.loads(row['detail']),'state':row['state']} for row in raw]
                base=review['base_text'];current=store.exists('segments',segment_id)
                variants=(rendered(base,[dict(e) for e in edits]),rendered(base,[dict(e) for e in edits],include_flags=True))
                if current['text'] not in variants and current['text']!=base: continue
                text=rendered(base,edits)
                if text==current['text']: continue
                remaining=any(e['state']=='pending' for e in edits)
                store.db.execute('UPDATE segments SET text=?,version=version+1,reviewed=? WHERE id=?',(text,0 if remaining else 1,segment_id))
                store.db.execute('UPDATE proofread_reviews SET version=version+1 WHERE job_id=? AND segment_id=?',(item['id'],segment_id))
                changed.append(segment_id)
            invalidate(store,changed)
            if changed: store.db.execute("UPDATE materials SET status='review' WHERE id=?",(material['id'],))
            pending_left=store.db.execute("SELECT COUNT(*) FROM proofread_edits WHERE job_id=? AND state='pending'",(item['id'],)).fetchone()[0]
            unreviewed=store.db.execute("SELECT COUNT(*) FROM segments WHERE material_id=? AND active=1 AND reviewed=0 AND TRIM(COALESCE(text,''))<>''",(material['id'],)).fetchone()[0]
            applied_total=store.db.execute("SELECT COUNT(*) FROM proofread_edits WHERE job_id=? AND state='accepted'",(item['id'],)).fetchone()[0]
            state='awaiting_review' if pending_left or unreviewed else 'ready'
            store.db.execute('''INSERT INTO material_pipeline(material_id,state,proof_job,applied,error,updated) VALUES(?,?,?,?,NULL,?)
                ON CONFLICT(material_id) DO UPDATE SET state=excluded.state,proof_job=excluded.proof_job,applied=excluded.applied,error=NULL,updated=excluded.updated''',
                (material['id'],state,item['id'],applied_total,pipeline_store.stamp()))
        if changed: pipeline_store.after_review(store,material['id'])
        return dict(accepted=accepted,ignored=ignored,pending=pending,changed=len(changed))

    if method=='review.normalize_segments':
        # A rewrite that only removes spoken fillers keeps the segment confirmed:
        # it is a readability pass over text the user already accepted, and the
        # import original stays in `original` for comparison.
        material=store.exists('materials',p['materialId'])
        items=p.get('items')
        confirm_clean=p.get('confirmClean') is True
        if not isinstance(items,list) or len(items)>5000 or (not items and not confirm_clean): raise ValueError('整理结果无效')
        changed=[]
        with store.db:
            for item in items:
                if not isinstance(item,dict): raise ValueError('整理结果无效')
                try: segment=store.exists('segments',item.get('segmentId'))
                except ValueError: continue
                if segment['material_id']!=material['id'] or not segment['active']: raise ValueError('整理结果与资料不一致')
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
                    if '〔?〕' in (row['text'] or ''): continue
                    store.db.execute('UPDATE segments SET reviewed=1 WHERE id=?',(row['id'],))
                    store.db.execute("INSERT OR REPLACE INTO segment_review_mode VALUES(?,'automatic')",(row['id'],))
                    confirmed+=1
            pending=store.db.execute('SELECT 1 FROM segments WHERE material_id=? AND active=1 AND reviewed=0 LIMIT 1',(material['id'],)).fetchone()
            pending_edits=store.db.execute('''SELECT 1 FROM proofread_edits e
                JOIN proofread_reviews r ON r.job_id=e.job_id AND r.segment_id=e.segment_id
                JOIN segments s ON s.id=e.segment_id
                WHERE s.material_id=? AND e.state='pending' LIMIT 1''',(material['id'],)).fetchone()
            if confirm_clean and not pending and not pending_edits:
                store.db.execute("UPDATE materials SET status='ready' WHERE id=?",(material['id'],))
                store.db.execute("UPDATE material_pipeline SET state='ready',error=NULL,updated=? WHERE material_id=?",(pipeline_store.stamp(),material['id']))
            elif pending: store.db.execute("UPDATE materials SET status='review' WHERE id=?",(material['id'],))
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
