"""Persisted cloud drafts and a conservative, local monthly usage ledger."""
import hashlib
import json
import math
import re
import uuid
from datetime import datetime, timedelta, timezone
from xml.etree import ElementTree as ET
try:
    from . import review_store, note_document, note_receipts, note_diagnostics, card_store
except ImportError:
    import review_store, note_document, note_receipts, note_diagnostics, card_store


def course_term_pairs(store, course_id):
    """Only reuse explicit bilingual headwords, never another lesson's prose."""
    pairs = {}
    rows = store.db.execute("""SELECT b.content FROM blocks b JOIN lessons l ON l.id=b.lesson_id
        WHERE l.course_id=? AND b.source_stale=0 AND b.kind!='待确认'
        AND b.id NOT IN (SELECT id FROM deleted_records WHERE table_name='blocks')
        AND l.id NOT IN (SELECT id FROM deleted_records WHERE table_name='lessons')
        AND b.content LIKE '%"terms"%' ORDER BY b.rowid DESC""", (course_id,))
    for row in rows:
        for node in json.loads(row[0]).get('content', []):
            if (node.get('attrs') or {}).get('field') != 'terms' or node.get('type') != 'paragraph':
                continue
            for part in store.document_text(node).split('｜'):
                match = re.fullmatch(r'([^（）\n|]{2,32})（([^（）\n|]{1,70})）', part.strip())
                if not match or not re.search('[一-龥]', match[1]):
                    continue
                for term in re.split('[,，、]', match[2]):
                    if re.fullmatch(r'[A-Za-zα-ωΑ-Ω][A-Za-zα-ωΑ-Ω0-9₀-₉ /+‐–-]{0,64}', term.strip()):
                        pairs[(match[1],term.strip())] = dict(zh=match[1],term=term.strip())
    return list(pairs.values())[:4000]


def month_key():
    return datetime.now(timezone(timedelta(hours=8))).strftime('%Y-%m')


def lecture_sequence(store, material):
    """Order multiple recordings of one lesson by content, not import time.

    Textbook section index is the strongest signal. Without it, opening cues
    ("这一部分/上次课") come before continuation cues ("接着/我们回来"),
    and a recording ending with "下课" comes last.
    """
    rows = store.rows('''SELECT s.text, t.start, t.end, ss.section_index
        FROM segments s LEFT JOIN segment_times t ON t.segment_id=s.id
        LEFT JOIN segment_sections ss ON ss.segment_id=s.id
        WHERE s.material_id=? AND s.active=1 AND TRIM(COALESCE(s.text,''))<>''
        ORDER BY s.position,s.id''', (material['id'],))
    if not rows:
        return (999, 1, 0, str(material.get('created') or ''))
    indexes = [row['section_index'] for row in rows if row['section_index'] is not None]
    minimum = min(indexes) if indexes else 999
    first = ' '.join((row['text'] or '') for row in rows[:2])[:240]
    last = ' '.join((row['text'] or '') for row in rows[-2:])[-240:]
    opening = 0 if re.search(r'上次课|上节课|这一章|这一节|这一部分|这节课|今天我们', first) else 2 if re.search(r'接着|继续|刚才|上节课我们|我们回来', first) else 1
    closing = 2 if re.search(r'下课|今天就讲到这|今天就到这|下次课', last) else 1 if re.search(r'休息一下|休息', last) else 0
    return (minimum, opening, closing, str(material.get('created') or ''))


def ordered_materials(store, materials):
    """Lecture recordings in teaching order, then all reference materials."""
    lectures = [material for material in materials if material.get('materialRole', {}).get('role') == 'lecture']
    others = [material for material in materials if material.get('materialRole', {}).get('role') != 'lecture']
    if len(lectures) > 1:
        lectures.sort(key=lambda material: lecture_sequence(store, material))
    return lectures + others


def review_pack_card_pairs(store, lesson_ids):
    """Qualifying card identity for review-pack freshness: id + version only."""
    pairs = []
    for lesson_id in lesson_ids:
        try:
            data = store.lesson(lesson_id)
        except ValueError:
            continue
        for block in data.get('blocks') or []:
            if block.get('sources') and not block.get('source_stale') and block.get('kind') != '待确认':
                pairs.append([str(block['id']), int(block.get('version') or 0)])
    return sorted(pairs)


def review_pack_card_fingerprint(store, lesson_ids):
    payload = json.dumps(review_pack_card_pairs(store, lesson_ids), separators=(',', ':'))
    return hashlib.sha256(payload.encode('utf-8')).hexdigest()


def segment_in_scope(segment, purpose):
    scope = purpose.get('scope') or {}
    match = re.search(r'\d+', segment.get('page') or '')
    number = int(match.group()) if match else None
    if number and number in set(scope.get('excludedPages') or []): return False
    if scope.get('mode') != 'pages': return True
    pages = set(scope.get('pages') or [])
    if not pages: return True
    return bool(number and number in pages)


def reusable_source_review(previous, current, notes):
    """Reuse only a completed, bounded review of the identical frozen inputs.

    This is a content-review result, not a reused API receipt or a new charge.
    Graph annotations and summaries are still regenerated by the new policy.
    """
    plan = previous.get('notesPlan', {})
    report = notes.get('quality', {}).get('professionalReview') or {}
    if previous.get('notesPolicyVersion', 0) < 8 or not all(plan.get(k) for k in ('focusedReview', 'structuredFigures', 'typedDoubts')):
        return None
    if previous.get('evidence') != current.get('evidence') or previous.get('recordingWitnesses', []) != current.get('recordingWitnesses', []):
        return None
    if report.get('partial') is not False or report.get('reviewed') != len(notes.get('blocks', [])) or not report.get('model'):
        return None
    return report


def initialize(store):
    store.db.execute('CREATE TABLE IF NOT EXISTS cloud_partial(job_id TEXT PRIMARY KEY,data TEXT NOT NULL,updated TEXT NOT NULL)')
    review_store.initialize(store)
    columns = {r[1] for r in store.db.execute('PRAGMA table_info(segments)')}
    if 'active' not in columns:
        store.db.execute('ALTER TABLE segments ADD COLUMN active INTEGER NOT NULL DEFAULT 1')
    store.db.executescript('''
    CREATE TABLE IF NOT EXISTS cloud_jobs(
      id TEXT PRIMARY KEY, action TEXT NOT NULL, target TEXT NOT NULL, status TEXT NOT NULL,
      month TEXT NOT NULL, reserved REAL NOT NULL, cost REAL, model TEXT NOT NULL,
      snapshot TEXT NOT NULL, result TEXT, task_id TEXT, error TEXT, adopted INTEGER NOT NULL DEFAULT 0,
      created TEXT NOT NULL, usage TEXT, responses TEXT NOT NULL DEFAULT '{}');
    CREATE TABLE IF NOT EXISTS cloud_progress(job_id TEXT PRIMARY KEY REFERENCES cloud_jobs(id), state TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS cloud_bill_snapshots(month TEXT PRIMARY KEY,amount REAL NOT NULL,covered_ids TEXT NOT NULL,recorded TEXT NOT NULL);
    ''')
    columns = {row['name'] for row in store.db.execute('PRAGMA table_info(cloud_jobs)').fetchall()}
    added = False
    if 'material_id' not in columns:
        store.db.execute('ALTER TABLE cloud_jobs ADD COLUMN material_id TEXT')
        added = True
    if 'notes_task_id' not in columns:
        store.db.execute('ALTER TABLE cloud_jobs ADD COLUMN notes_task_id TEXT')
        added = True
    if added:
        # Backfill once so status-only list polling never has to parse snapshots.
        store.db.execute("UPDATE cloud_jobs SET material_id=json_extract(snapshot,'$.materialId'),notes_task_id=json_extract(snapshot,'$.notesTaskId')")
    store.db.commit()
    if store.db.execute('PRAGMA user_version').fetchone()[0]<2:store.db.execute('PRAGMA user_version = 2')


def job(store, job_id):
    row = store.db.execute('SELECT * FROM cloud_jobs WHERE id=?', (job_id,)).fetchone()
    if not row:
        raise ValueError('云端任务不存在')
    return dict(row)


def progress(store, job_id, stage, message, stamp, remote_status=None, **counts):
    action=job(store,job_id)['action']
    allowed={'upload','submit','transcribe','save','completed'} if action=='audio' else {'prepare','generate','validate','save','completed'}
    if stage not in allowed: raise ValueError('AI 处理阶段无效')
    previous = store.db.execute('SELECT state FROM cloud_progress WHERE job_id=?', (job_id,)).fetchone()
    state = json.loads(previous['state']) if previous else {}
    for key,value in counts.items():
        if type(value)!=int or not 0<=value<=10000: raise ValueError('AI 批次进度无效')
        state[key]=value
    if state.get('completedBatches',0)>state.get('totalBatches',10000): raise ValueError('已完成批次超出总数')
    state.update(stage=stage, message=str(message or '')[:300], startedAt=state.get('startedAt', stamp), updatedAt=stamp)
    if remote_status is not None:
        if remote_status not in {'PENDING', 'RUNNING', 'SUCCEEDED'}: raise ValueError('转写查询状态无效')
        state.update(remoteStatus=remote_status, lastCheckedAt=stamp)
    store.db.execute('INSERT OR REPLACE INTO cloud_progress(job_id,state) VALUES(?,?)', (job_id, json.dumps(state, ensure_ascii=False)))


def check_snapshot(store, snapshot):
    if snapshot.get('reviewClip'):
        try:from . import review_assist
        except ImportError:import review_assist
        if review_assist.clip_range(store,snapshot,snapshot['reviewClip']['segmentId'])!=snapshot['reviewClip']:raise ValueError('片段时间或绑定录音已变化，请重新预览')
    if snapshot.get('assistVersion'):
        try:from . import review_assist
        except ImportError:import review_assist
        review_assist.check(store,snapshot)
    store.material_roles.snapshot_valid(store,snapshot)
    for witness in snapshot.get('recordingWitnesses',[]):
        store.exists('materials',witness['audioId'])
        # Audio-only lectures have no separate text material to link; the
        # evidence's own audioId is the authoritative link.
        linked=any(e.get('role')=='lecture' and e.get('audioId')==witness['audioId'] for e in snapshot.get('evidence',[]))
        row=store.db.execute("SELECT status,snapshot,result FROM cloud_jobs WHERE id=? AND action='audio'",(witness['jobId'],)).fetchone()
        if not linked or not row or row['status']!='completed' or not row['result'] or json.loads(row['snapshot']).get('audioId')!=witness['audioId']:
            raise ValueError('关联录音或其转写结果已变化，请依据当前资料重新生成')
        spans=[{k:s[k] for k in ('text','start','end') if k in s} for s in json.loads(row['result']).get('segments',[])]
        if spans!=witness['segments']:raise ValueError('录音核对转写已变化，请重新生成')
    if snapshot.get('materialId'):store.exists('materials',snapshot['materialId'])
    if snapshot.get('audioId'):store.exists('materials',snapshot['audioId'])
    if snapshot.get('action')=='audio' and snapshot.get('path') and not snapshot.get('audioId'):
        legacy=store.db.execute('SELECT id FROM materials WHERE path=?',(snapshot['path'],)).fetchone()
        if legacy:store.exists('materials',legacy['id'])
    review_store.pipeline_store.check_references(store,snapshot)
    for item in snapshot.get('evidence', []):
        row = store.exists('segments', item['id'])
        if row['version'] != item['version'] or not row['reviewed'] or not row['active']:
            raise ValueError('资料已修改或尚未确认，请重新生成')
    for item in ([] if snapshot.get('action')=='notes' and snapshot.get('automaticNotes') else snapshot.get('blocks', [])):
        row = store.exists('blocks', item['id'])
        if row['version'] != item['version'] or row['source_stale']:
            raise ValueError('笔记已修改或出处已过期，请重新生成')
    for item in snapshot.get('materialSegments', []):
        row = store.exists('segments', item['id'])
        current_text=review_store.source_view(store,row) if snapshot.get('sourceViewVersion') else row['text']
        if row['version'] != item['version'] or current_text != item['text'] or row['reviewed'] != item['reviewed'] or not row['active']:
            raise ValueError('识别期间资料发生变化，旧稿已保留，请重新处理')
    material_id = snapshot.get('materialId')
    if material_id:
        current = store.rows('SELECT id FROM segments WHERE material_id=? AND active=1 ORDER BY position,id', (material_id,))
        if [r['id'] for r in current] != [r['id'] for r in snapshot.get('materialSegments', [])]:
            raise ValueError('资料已有新的识别结果，请重新处理')


def organizable(span):
    return bool(re.sub(r'(?m)^备注[：:]\s*$', '', span['text']).strip())


def reference_pending(store, materials):
    """Textbook/courseware pages that still have no recognized text.

    Proofreading and note writing must not run on a half-empty reference set.
    Generic references and materials with all their uses switched off do not
    block.
    """
    pending=[]
    for material in materials or []:
        purpose=store.material_roles.purpose(store,material)
        participates=(purpose.get('role')=='textbook' or purpose.get('contentAuthority') in {'textbook','courseware'})
        if not participates or material.get('kind') not in {'pdf','slides','image'}:continue
        use=purpose.get('use') or {}
        if not (use.get('terms') or use.get('figures') or use.get('tables')):continue
        has_text=store.db.execute("SELECT 1 FROM segments WHERE material_id=? AND active=1 AND TRIM(COALESCE(text,''))<>'' LIMIT 1",(material['id'],)).fetchone()
        if not has_text: pass
        elif not (use.get('figures') or use.get('tables')): continue
        pdf_info=material.get('pdfInfo') or {};visual_info=material.get('visualInfo') or {}
        needs=int(pdf_info.get('needsRecognition') or 0)+int(visual_info.get('needsRecognition') or 0)
        if not has_text or needs:
            pending.append(dict(materialId=material['id'],name=material['name'],role=purpose.get('displayRole') or purpose.get('role'),pages=needs))
    return pending


def snapshot(store, p):
    if p.get('notesTaskId'):
        return store.notes_store.frozen_snapshot(store,p['notesTaskId'])
    action = p['action']
    allowed = {'test', 'image', 'audio', 'organize', 'proofread', 'notes', 'summary', 'map', 'quiz', 'grade', 'assignments', 'focus', 'review_pack'}
    if action not in allowed:
        raise ValueError('云端处理类型无效')
    if action == 'test':
        return {'action': action, 'target': 'connection', 'evidence': [], 'blocks': []}
    if action in {'audio','proofread'}:
        selected=p.get('referenceIds')
        def course_name(lesson_id):
            lesson=store.exists('lessons',lesson_id)
            return store.exists('courses',lesson['course_id'])['name']
        def selected_materials(lesson_id):
            return [m for m in store.lesson(lesson_id)['materials'] if selected is None or m['id'] in selected]
    if action in {'organize','proofread'}:
        material = store.exists('materials', p['materialId'])
        spans = store.rows('SELECT id,version,text,reviewed,page FROM segments WHERE material_id=? AND active=1 ORDER BY position,id', (material['id'],))
        if not any(organizable(span) for span in spans):
            raise ValueError('请先提取文字、识别图片或采用录音转写草稿，再进行分点整理')
        references,unavailable=store.pipeline_store.references(store,material,selected) if action=='proofread' else ([],[])
        markers=review_store.recording_markers.timeline(store,material)
        for span in spans:
            span['text']=review_store.source_view(store,store.exists('segments',span['id']))
            span['recordingMarkers']=review_store.recording_markers.hints(store,material,store.exists('segments',span['id']),markers)
        result={'action': action, 'target': material['lesson_id'], 'materialId': material['id'], 'name': material['name'],
                'materialSegments': spans, 'evidence': [], 'blocks': [], 'automatic':bool(p.get('automatic')),
                'referenceEvidence':references,'referenceUnavailable':unavailable,'referencePending':reference_pending(store,selected_materials(material['lesson_id'])) if action=='proofread' else [],
                'handsFree':bool(p.get('handsFree')),'recordingTimeline':markers,'sourceViewVersion':1,
                **({'termCourse':course_name(material['lesson_id'])} if action=='proofread' else {})}
        if action=='proofread' and p.get('assist'):
            try:from . import review_assist
            except ImportError:import review_assist
            return review_assist.snapshot(store,result,independent=p.get('independentReview') is True,
                                          reduce_only=p.get('reduceOnly') is True)
        return result
    if action in {'image', 'audio'}:
        material = store.exists('materials', p['materialId'])
        if action=='image' and material['kind']=='pdf':
            pages=store.pdf_material.targets(store,material,retry_all=True)
            if not pages:raise ValueError('PDF没有可识别的页面，请检查文件是否完整')
            spans=store.rows('SELECT id,version,text,reviewed,page FROM segments WHERE material_id=? AND active=1 ORDER BY position,id',(material['id'],))
            result=dict(action='image',target=material['lesson_id'],materialId=material['id'],name=material['name'],pdfPages=pages,pdfVisionVersion=3,pageEvidenceVersion=1,materialSegments=spans,evidence=[],blocks=[])
            if p.get('automatic'):
                partial=store.pdf_material.checkpoint(store,material,spans,pages)
                archived=store.evidence_store.checkpoint(store,material,pages)
                by_id={x['segmentId']:x for x in archived['segments']}
                by_id.update({x['segmentId']:x for x in partial['segments']})
                result['pdfCheckpoint']=dict(segments=list(by_id.values()),jobIds=sorted(set(archived['jobIds']+partial['jobIds'])))
            return result
        if action=='image' and material['kind']=='slides':
            pages=store.slide_material.targets(store,material,retry_all=not p.get('automatic')) or store.slide_material.targets(store,material,retry_all=True)
            if not pages:raise ValueError('本课件没有需要补充识别的图片或矢量图形；文字、原生图表和表格已直接提取')
            return dict(action='image',target=material['lesson_id'],materialId=material['id'],name=material['name'],slidePages=pages,pageEvidenceVersion=1,slideCheckpoint=store.evidence_store.checkpoint(store,material,pages) if p.get('automatic') else {},materialSegments=store.rows('SELECT id,version,text,reviewed,page FROM segments WHERE material_id=? AND active=1 ORDER BY position,id',(material['id'],)),evidence=[],blocks=[])
        recording=material
        if action=='audio' and material['kind']=='text':
            link=store.db.execute('SELECT audio_id FROM material_audio WHERE material_id=?',(material['id'],)).fetchone()
            if not link:raise ValueError('请先在文本中绑定本课录音')
            recording=store.exists('materials',link['audio_id'])
        elif action=='audio':
            linked=store.db.execute('SELECT material_id FROM material_audio WHERE audio_id=? ORDER BY rowid DESC LIMIT 1',(material['id'],)).fetchone()
            if linked:material=store.exists('materials',linked['material_id'])
        if recording['kind'] != action:
            raise ValueError('资料类型不匹配')
        asset = store.asset(recording['id'])
        terms={}
        if action=='audio' and not p.get('estimateOnly'):
            refs,_=store.pipeline_store.references(store,material,selected,terms_only=True)
            terms=dict(termCourse=course_name(material['lesson_id']),termReferences=refs,referencePending=reference_pending(store,selected_materials(material['lesson_id'])))
        result={'action': action, 'target': material['lesson_id'], 'materialId': material['id'],
                **terms,
                'audioId':recording['id'] if action=='audio' else None,
                'name': material['name'], 'path': asset['path'],
                'materialSegments': store.rows('SELECT id,version,text,reviewed FROM segments WHERE material_id=? AND active=1 ORDER BY position,id', (material['id'],)),
                'evidence': [], 'blocks': []}
        if action=='audio' and p.get('reviewSegmentId'):
            try:from . import review_assist
            except ImportError:import review_assist
            result['reviewClip']=review_assist.clip_range(store,result,p['reviewSegmentId'])
        return result
    if action == 'grade':
        quiz = job(store, p['quizId'])
        if quiz['action'] != 'quiz' or not quiz['adopted']:
            raise ValueError('请先采用试卷')
        snap = json.loads(quiz['snapshot'])
        check_snapshot(store, snap)
        questions = json.loads(quiz['result'])['questions']
        index = int(p['questionIndex'])
        if index < 0 or index >= len(questions):
            raise ValueError('题号无效')
        question = questions[index]
        if question['type'] in {'单选', '判断'}:
            raise ValueError('客观题由软件按参考答案批改')
        response = json.loads(quiz['responses']).get(str(index), {}).get('answer', '')
        if not response.strip():
            raise ValueError('请先保存作答')
        return {**snap, 'action': 'grade', 'target': quiz['target'], 'quizId': quiz['id'],
                'questionIndex': index, 'question': question, 'response': response}
    if action in {'map', 'quiz'} or (action == 'review_pack' and not p.get('lessonId')):
        course = store.exists('courses', p['courseId'])
        lessons = course_lessons = store.rows("SELECT * FROM lessons WHERE course_id=? AND id NOT IN (SELECT id FROM deleted_records WHERE table_name='lessons') ORDER BY created,id", (course['id'],))
        if action == 'quiz':
            ids = p.get('lessonIds', [])
            if not ids or not set(ids).issubset({x['id'] for x in course_lessons}):
                raise ValueError('请选择本课程的课次')
            lessons = [x for x in lessons if x['id'] in ids]
        elif action == 'review_pack':
            # Course-scope review packs may aggregate every lesson, or only a
            # chosen subset; unlike quizzes, an empty lessonIds means all.
            ids = p.get('lessonIds', [])
            if ids and not set(ids).issubset({x['id'] for x in course_lessons}):
                raise ValueError('请选择本课程的课次')
            if ids:
                lessons = [x for x in lessons if x['id'] in ids]
        target = course['id']
    else:
        lessons = [store.exists('lessons', p['lessonId'])]
        course = store.exists('courses', lessons[0]['course_id'])
        target = lessons[0]['id']
    if action == 'review_pack' and p.get('lessonId'):
        running = store.db.execute(
            "SELECT 1 FROM cloud_jobs WHERE action='review_pack' AND target=? AND status='running' LIMIT 1",
            (target,)).fetchone()
        if running:
            raise ValueError('本课复习包正在生成，请稍候')
    evidence, blocks, pending_count, timelines = [], [], 0, {}
    focus_cards = []
    note_references = []
    reference_chars = 0
    FOCUS_CARD_LIMIT, FOCUS_CARD_TEXT, FOCUS_CARD_TOTAL = 40, 3000, 50000
    seen_hashes = {}
    for lesson in lessons:
        data = store.lesson(lesson['id'])
        primary_lecture = next((m['id'] for m in data['materials']
            if m['materialRole'].get('role') == 'lecture' and m['materialRole'].get('primary')
            and any(s['reviewed'] and s['text'].strip() for s in m['segments'])), None)
        # Audio-only lessons can contain several recordings of the same class.
        # Notes use all of them, in content order; a legacy manual "primary"
        # transcript still narrows focus/assignment work but not notes.
        materials = ordered_materials(store, data['materials']) if action in {'notes', 'focus', 'assignments', 'review_pack'} else data['materials']
        for material in materials:
            purpose=material['materialRole']
            use=purpose.get('use') or {}
            shown=purpose.get('displayRole') or ('courseware' if purpose.get('contentAuthority')=='courseware' else purpose.get('role'))
            if purpose.get('role') == 'ignore': continue
            if shown in {'reference','courseware','textbook'} and use and all(use.get(k) is False for k in ('terms','figures','tables','enrichment')): continue
            if purpose.get('role') == 'lecture' and use and all(use.get(k) is False for k in ('scope','order')): continue
            if primary_lecture and purpose.get('role') == 'lecture' and material['id'] != primary_lecture and action not in {'notes', 'review_pack'}: continue
            digest = material.get('hash')
            if digest:
                if purpose.get('choice') == 'auto' and digest in seen_hashes: continue
                seen_hashes.setdefault(digest, material['id'])
            markers=review_store.recording_markers.timeline(store,material)
            if markers:timelines[markers[0]['audio_id']]=markers
            linked=store.db.execute("SELECT a.audio_id FROM material_audio a WHERE a.material_id=? AND a.audio_id NOT IN (SELECT id FROM deleted_records WHERE table_name='materials')",(material['id'],)).fetchone()
            if action in {'focus','assignments'} and purpose['role']!='lecture':continue
            if action=='focus' and material['kind']!='audio' and not linked:continue
            if action in {'notes','focus','assignments'} and material['kind']=='audio' and store.db.execute('SELECT 1 FROM material_audio WHERE audio_id=?',(material['id'],)).fetchone():continue
            # Only explicitly assigned, recognized pages may supplement a
            # confirmed lecture. Never send an unconfirmed edit as OCR.
            recognized = set()
            if (action == 'notes' and purpose.get('choice') in {'courseware', 'textbook'}
                    and material['kind'] in {'pdf', 'slides'}
                    and any(use.get(k) for k in ('terms','figures','tables'))):
                table = 'pdf_pages' if material['kind'] == 'pdf' else 'slide_pages'
                recognized = {r[0] for r in store.db.execute(
                    f'SELECT s.id FROM segments s JOIN {table} p ON p.segment_id=s.id '
                    'WHERE s.material_id=? AND s.active=1 AND p.recognized=1 AND s.text=s.original',
                    (material['id'],))}
            if not material['segments'] and material['kind'] == 'audio':
                pending_count += 1
            material_review=review_store.listing(store,material['id'])
            review_spans={s['segmentId']:s for s in (material_review or {}).get('segments',[]) if not s['textStale']}
            for segment in material['segments']:
                if not segment_in_scope(segment, purpose): continue
                if not segment['reviewed']:
                    if (segment['id'] in recognized and segment['text'].strip()
                            and reference_chars + len(segment['text']) <= 1200000):
                        note_references.append(dict(
                            id=segment['id'], materialId=material['id'], version=segment['version'],
                            reviewed=False, basis='text', text=segment['text'], kind=material['kind'],
                            role=purpose['role'], roleVersion=purpose['scopeVersion'], usage=use,
                            contentAuthority=purpose['contentAuthority'],
                            location=material['name']+' / '+segment['page']))
                        reference_chars += len(segment['text'])
                    else:
                        pending_count += 1
                    continue
                if segment['text'].strip():
                    # Exclude unresolved source passages from all test questions.
                    source_text=review_store.source_view(store,store.exists('segments',segment['id']));uncertainties=[]
                    span=review_spans.get(segment['id'])
                    if span:uncertainties=[dict(before=e['before'],suggestedAfter=e.get('suggestedAfter'),reason=e['reason'],referenceStale=span['referenceStale']) for e in span['edits'] if e['state']=='flagged']
                    if action=='quiz' and (uncertainties or '待确认' in source_text):continue
                    evidence.append({'id': segment['id'], 'version': segment['version'], 'text': source_text, 'uncertainties':uncertainties,
                                     'location': material['name'] + ' / ' + segment['page'],
                                     'lesson': lesson['title'], 'lessonId': lesson['id'],
                                     'chapter': lesson['chapter'], 'kind': material['kind'],
                                     'materialId':material['id'],'role':purpose['role'],'roleVersion':purpose['scopeVersion'],'contentAuthority':purpose['contentAuthority'],
                                     'displayRole':purpose.get('displayRole'),'usage':purpose.get('use',{}),'scopeMode':(purpose.get('scope') or {}).get('mode','whole'),
                                     'audioId':linked['audio_id'] if linked else material['id'] if material['kind']=='audio' else None})
                    if action=='notes' and material['kind'] in {'text','audio'}:
                        section=store.db.execute('SELECT section_title,section_index FROM segment_sections WHERE segment_id=?',(segment['id'],)).fetchone()
                        if section:
                            evidence[-1]['sectionTitle']=section['section_title']
                            evidence[-1]['sectionIndex']=section['section_index']
                    if action=='notes' and material['kind'] in {'pdf','slides'}:
                        table='pdf_pages' if material['kind']=='pdf' else 'slide_pages'
                        native=store.db.execute(f'SELECT * FROM {table} WHERE segment_id=?',(segment['id'],)).fetchone()
                        if native:
                            evidence[-1]['nativeText']=native['native_text']
                            if material['kind']=='pdf':evidence[-1]['hasVisual']=bool(native['has_visual'])
                        match=re.search(r'\d+',segment.get('page') or '')
                        evidence[-1]['pageNumber']=int(match.group()) if match else segment['position']+1
                        first=next((line.strip() for line in str(evidence[-1].get('nativeText') or evidence[-1].get('text') or '').splitlines() if line.strip()),'')
                        evidence[-1]['pageTitle']=first[:120]
                        archived=store.evidence_store.page(store,material['id'],segment['position'])
                        if archived:evidence[-1]['pageEvidence']=archived['pageEvidence']
                    if markers:evidence[-1]['recordingMarkers']=review_store.recording_markers.hints(store,material,store.exists('segments',segment['id']),markers)
        for block in ([] if action in {'assignments','focus'} else data['blocks']):
            if block['sources'] and not block['source_stale'] and block['kind'] != '待确认':
                doc = block['content']
                if action in {'review_pack', 'quiz', 'summary', 'map'}:
                    # Supplemental OCR and conflict notices are not exam facts.
                    nodes=doc.get('content', [])
                    def review_node(i,n):
                        attrs=n.get('attrs') or {}
                        if attrs.get('field')=='doubts':return False
                        if n.get('type')=='heading' and i+1<len(nodes) and (nodes[i+1].get('attrs') or {}).get('field')=='doubts':
                            return False
                        return not (n.get('type')=='noteDetails' and attrs.get('title') in ('资料核对','资料分歧 · 不作考点'))
                    doc = {**doc, 'content': [n for i,n in enumerate(nodes) if review_node(i,n)]}
                from_text = store.document_text(doc)
                blocks.append({'id': block['id'], 'version': block['version'], 'title': block['title'], 'text': from_text,
                               'sourceIds': [x['segmentId'] for x in block['sources']], 'chapter': lesson['chapter']})
        if action=='focus':
            for block in data['blocks']:
                if len(focus_cards)>=FOCUS_CARD_LIMIT:break
                if not block['sources'] or block['source_stale'] or block['kind']=='待确认':continue
                raw=store.focus_store.strip_marks(block['content'])
                text=store.document_text(note_document.normalize_content(raw))[:FOCUS_CARD_TEXT]
                if sum(len(card['text']) for card in focus_cards)+len(text)>FOCUS_CARD_TOTAL:continue
                focus_cards.append({'id':block['id'],'version':block['version'],'title':block['title'],'text':text,
                                    'sourceIds':[x['segmentId'] for x in block['sources']]})
    if not evidence:
        if action=='focus':raise ValueError('请先转写本课录音，并保存和确认校对文字，再分析录音重点')
        if action=='assignments':raise ValueError('还没有已处理的课堂转写；教材习题不会直接当作老师布置的作业')
        raise ValueError('没有可用的已校对资料，请先保存并确认校对；含待确认文字的片段不用于出题')
    available = {x['id'] for x in evidence}
    blocks = [b for b in blocks if set(b['sourceIds']).issubset(available)]
    # Focus mapping prefers cards that cite the same confirmed lecture spans,
    # but still sees other cards so an off-syllabus note can be highlighted.
    evidence_ids = {x['id'] for x in evidence}
    focus_cards.sort(key=lambda card: 0 if set(card['sourceIds']) & evidence_ids else 1)
    result = {'action': action, 'target': target, 'course': course['name'], 'evidence': evidence, 'pendingCount': pending_count,
              'blocks': blocks, 'recordingTimeline':[mark for marks in timelines.values() for mark in marks], 'lessons': [{'id': x['id'], 'title': x['title'], 'chapter': x['chapter']} for x in lessons]}
    if action=='focus':result['focusCards']=focus_cards
    if action in {'notes','proofread'}:
        result['referencePending']=[item for lesson in lessons for item in reference_pending(store,store.lesson(lesson['id'])['materials'])]
    if action=='notes':
        result['referenceEvidence'] = note_references
        result['courseTermPairs'] = course_term_pairs(store,course['id'])
        result['cardReadabilityVersion']=1
        result['richCardVersion']=1
        result['cardLengthVersion']=1
        result['cardOrganizationVersion']=1
        result['classroomMaterialsVersion']=1
        result['notesPolicyVersion']=21
        result['cardTarget']=store.card_target(store.lesson_duration(target))
        result['reductionVersion']=6
        result['unitTransportVersion']=1
        result['visualObservationVersion']=1
        result['sourceSelectionVersion']=1
        result['reviewEvidenceVersion']=4
        result['reviewRecoveryVersion']=2
        result['reviewRevisionVersion']=2
        result['reviewVoteVersion']=1
        # Standard generation publishes useful cards with local notices. Deep
        # professional review is an explicit setting, never a hidden retry loop.
        result['notesUsabilityVersion']=0 if (store.setting('provider_config') or {}).get('deepNotesReview') is True else 1
        result['visualCatalogVersion']=1
        result['finalFieldsVersion']=1
        result['verificationBatchSize']=2
        result['incrementalRepairVersion']=1
        result['reviewReplyVersion']=1
        result['generatedViewVersion']=2
        result['targetQuoteVersion']=1
        result['publicCacheVersion']=1
        result['promptCompactVersion']=1
        result['groundingQuoteVersion']=1
        result['verificationEvidenceVersion']=1
        result['cacheDay']=datetime.now(timezone.utc).strftime('%Y-%m-%d')
        result['professionalVerificationEnabled']=(store.setting('provider_config') or {}).get('onlineVerification') is not False
        result['recordingWitnesses']=[]
        for audio_id in dict.fromkeys(e['audioId'] for e in evidence if e['role']=='lecture' and e.get('audioId')):
            # The newest completed ASR is a separate, immutable witness. It
            # never overwrites the Word text or pretends to be aligned to it.
            rows=store.rows("SELECT * FROM cloud_jobs WHERE action='audio' AND status='completed' AND result IS NOT NULL ORDER BY created DESC,rowid DESC")
            item=next((r for r in rows if json.loads(r['snapshot']).get('audioId')==audio_id and not json.loads(r['snapshot']).get('reviewClip')),None)
            if item:
                spans=json.loads(item['result']).get('segments',[])
                result['recordingWitnesses'].append(dict(audioId=audio_id,jobId=item['id'],segments=[{k:s[k] for k in ('text','start','end') if k in s} for s in spans],basis='同一关联录音的独立自动转写；不代表与Word逐句对齐'))
    mode=store.lesson_mode(target) if action=='notes' else 'classroom'
    courseware_only=mode=='courseware' and not any(e['role']=='lecture' for e in evidence)
    if courseware_only:
        courseware=[e for e in evidence if e.get('contentAuthority')=='courseware']
        if not courseware:
            raise ValueError('已选择仅课件模式，但没有已确认的正式课件；请确认课件文字或切回课堂模式')
        for e in courseware:
            e['role']='lecture';e['coursewareOnly']=True
        result['coursewareOnly']=True
    hybrid=mode=='hybrid' and not courseware_only and any(e.get('role')=='lecture' for e in evidence)
    if hybrid:
        skeleton=[e for e in evidence if e.get('contentAuthority')=='courseware']
        if skeleton:
            for e in skeleton:
                e['role']='lecture';e['skeleton']=True
            evidence.sort(key=lambda e: 0 if e.get('skeleton') else 1)
            result['hybrid']=True
        else:
            hybrid=False
    if action=='review_pack':
        # Spec §7.5: every item cites the lesson's adopted-notes classroom
        # evidence. After the courseware-only/hybrid reassignment, keep only
        # lecture-role evidence and cards fully cited by it.
        result['evidence'] = [e for e in evidence if e.get('role') == 'lecture']
        lecture_ids = {e['id'] for e in result['evidence']}
        result['blocks'] = [b for b in blocks if set(b.get('sourceIds') or []).issubset(lecture_ids)]
        # The pack describes the current adopted edition, not a stack of every
        # historical edition. User cards have no generated_blocks row and stay;
        # cards from older notes jobs are superseded. Evidence is narrowed to
        # what the kept cards actually cite so one full-lesson call stays inside
        # the input guard.
        current_ids = set()
        generated_lessons = {}
        for lesson in lessons:
            generated_ids = {row['block_id'] for row in store.db.execute(
                'SELECT block_id FROM generated_blocks WHERE lesson_id=?', (lesson['id'],))}
            latest = store.db.execute(
                "SELECT snapshot FROM cloud_jobs WHERE action='notes' AND target=? "
                "AND status='completed' AND adopted=1 ORDER BY created DESC, rowid DESC LIMIT 1",
                (lesson['id'],)).fetchone()
            if not latest:
                continue
            try:
                latest_snap = json.loads(latest['snapshot'])
            except (TypeError, ValueError):
                continue
            latest_ids = {block_id for block_id in (latest_snap.get('generatedBlockIds') or [])
                          if isinstance(block_id, str)}
            if not latest_ids:
                continue
            current_ids.update(latest_ids)
            generated_lessons.update({block_id: lesson['id'] for block_id in generated_ids})
        if current_ids:
            result['blocks'] = [b for b in result['blocks']
                                if generated_lessons.get(b['id']) is None or b['id'] in current_ids]
            cited = {sid for b in result['blocks'] for sid in (b.get('sourceIds') or []) if sid in lecture_ids}
            if cited:
                result['evidence'] = [e for e in result['evidence'] if e['id'] in cited]
        evidence, blocks = result['evidence'], result['blocks']
    if action=='notes' and p.get('automaticNotes'):result.update(automaticNotes=True,replaceJobId=p.get('replaceJobId'))
    if action=='notes' and (p.get('automaticNotes') or p.get('directNotes')) and not any(e['role']=='lecture' for e in evidence):
        raise ValueError('当前只有参考资料，尚未找到已处理的课堂转写。请导入转写，或在资料校对页将实际转写的用途设为“课堂转写”；教材和课件继续用于核对')
    if action=='notes' and p.get('directNotes'):
        result.update(automaticNotes=True,directNotes=True,notesFingerprint=store.pipeline_store.notes_fingerprint(store,target))
        previous=store.db.execute('SELECT state,job_id FROM lesson_notes_pipeline WHERE lesson_id=?',(target,)).fetchone()
        if previous and previous['state'] in {'running','finish_notes'}:raise ValueError('本课笔记正在生成，请查看底部进度')
        if previous and previous['job_id']:
            old=job(store,previous['job_id']);old_snap=json.loads(old['snapshot'])
            if old['adopted'] and old_snap.get('automaticNotes'):result['replaceJobId']=old['id']
            elif old_snap.get('replaceJobId'):result['replaceJobId']=old_snap['replaceJobId']
    if action=='notes' and p.get('automaticNotes') and p.get('refineJobId'):
        old=job(store,p['refineJobId']);old_snap=json.loads(old['snapshot'])
        if old['target']!=target or old['action']!='notes' or old['status']!='completed' or not old['adopted'] or not old_snap.get('automaticNotes'):raise ValueError('只能继续审校本课已完成的自动笔记')
        if {(e['id'],e['version']) for e in old_snap['evidence']}!={(e['id'],e['version']) for e in evidence}:raise ValueError('课堂资料已有变化，请重新生成完整笔记')
        check_snapshot(store,{'action':'notes','evidence':old_snap['evidence']})
        result['refinement']=note_diagnostics.expand(json.loads(old['result']))
        if p.get('verifiedDoubts'):
            packet=p['verifiedDoubts']
            if not isinstance(packet,dict) or packet.get('version')!=1 or len(json.dumps(packet,ensure_ascii=False))>100000:
                raise ValueError('专业疑点核验依据格式无效')
            result['verifiedDoubts']=packet
        reusable = reusable_source_review(old_snap, result, result['refinement'])
        if reusable:result['refinementSourceReview']={**reusable,'reusedFromJobId':old['id']}
        result['refineJobId']=old['id']
        result['refineSourceOnly']=bool(p.get('refineSourceOnly'))
        origin=old;seen=set()
        for _ in range(16):
            origin_snap=json.loads(origin['snapshot'])
            prior_quality=json.loads(origin['result'] or '{}').get('quality',{})
            for audit_field in ('audit','sourceAudit'):
                if not result['refinement'].get('quality',{}).get(audit_field) and (prior_quality.get(audit_field) or {}).get('available'):
                    result['refinement'].setdefault('quality',{})[audit_field]=prior_quality[audit_field]
            if not origin_snap.get('refinement') or not origin_snap.get('replaceJobId') or origin['id'] in seen:break
            seen.add(origin['id']);origin=job(store,origin_snap['replaceJobId'])
            if origin['target']!=target:raise ValueError('旧版本课次不匹配')
        result['refinementOrigin']=origin['model']
    if action == 'quiz':
        types = p.get('types', [])
        if not types or not set(types).issubset({'单选', '判断', '名词解释', '简答', '机制说明'}):
            raise ValueError('题型无效')
        count = int(p.get('count', 5))
        if not 1 <= count <= 20 or p.get('difficulty') not in {'基础', '理解', '综合'}:
            raise ValueError('题量或难度无效')
        result.update(types=types, count=count, difficulty=p['difficulty'])
    if action == 'review_pack':
        result['richCardVersion'] = 1
        result['reviewPackVersion'] = 1
        # A deterministic card-set digest (id + version) covers added, removed
        # or edited cards, which the materials fingerprint cannot see.
        result['cardFingerprint'] = review_pack_card_fingerprint(store, [x['id'] for x in lessons])
        # Note identity per lesson in scope. A missing adopted notes job is
        # represented by None; the desktop keeps a stable joined identity.
        result['notesEvidence'] = []
        for scoped_lesson in lessons:
            adopted = store.db.execute(
                "SELECT id FROM cloud_jobs WHERE action='notes' AND target=? AND adopted=1 ORDER BY created DESC LIMIT 1",
                (scoped_lesson['id'],)).fetchone()
            result['notesEvidence'].append({
                'lessonId': scoped_lesson['id'],
                'jobId': adopted['id'] if adopted else None,
                'fingerprint': store.pipeline_store.notes_fingerprint(store, scoped_lesson['id']),
            })
        if p.get('lessonId'):
            result['lessonId'] = target
    return result



def local_billing(store, month=None):
    """Per-lesson local cost estimate for allocating an actual monthly bill.

    The provider bill is product/API-key level. Lesson attribution is only a
    proportional allocation of tokens the app itself recorded.
    """
    month = month or month_key()
    compact = month.replace('-', '')
    rows = store.rows("SELECT * FROM cloud_jobs WHERE month IN (?,?) ORDER BY created", (month, compact))
    lessons = {}
    for row in rows:
        usage = json.loads(row['usage'] or '{}')
        prompt = usage.get('prompt_tokens', usage.get('input_tokens', 0)) or 0
        completion = usage.get('completion_tokens', usage.get('output_tokens', 0)) or 0
        if row['cost'] is not None:
            cost = row['cost']
        elif str(row['model'] or '').startswith('qwen-audio') or str(row['model'] or '').startswith('qwen3-asr'):
            cost = prompt * .8 / 1e6 + completion * 2.7 / 1e6
        else:
            cost = prompt * 2 / 1e6 + completion * 8 / 1e6
        target = row['target']
        try:
            lesson = store.exists('lessons', target)
            key = lesson['id']; title = lesson['title']
        except ValueError:
            key = target; title = target
        item = lessons.setdefault(key, dict(lessonId=key, title=title, estimate=0, jobs=0))
        item['estimate'] += cost; item['jobs'] += 1
    values = sorted(lessons.values(), key=lambda item: item['estimate'], reverse=True)
    return dict(month=month, total=sum(item['estimate'] for item in values), lessons=values)


def budget(store):
    month = month_key()
    rows = store.rows('SELECT * FROM cloud_jobs WHERE month=? ORDER BY created DESC', (month,))
    billed=store.db.execute('SELECT * FROM cloud_bill_snapshots WHERE month=?',(month,)).fetchone()
    covered=set(json.loads(billed['covered_ids'])) if billed else set()
    known=sum(r['cost'] for r in rows if r['status']!='quoted' and r['cost'] is not None)
    new_estimate=sum(r['cost'] for r in rows if r['status']!='quoted' and r['cost'] is not None and r['id'] not in covered)
    running=sum(r['reserved'] for r in rows if r['status']=='running' and r['cost'] is None)
    unreported=sum(r['reserved'] for r in rows if r['status'] in {'unknown','paused','completed','failed'} and r['cost'] is None)
    used=(float(billed['amount']) if billed else 0)+new_estimate+running+unreported
    uncertain = sum(r['cost'] is None and r['status'] in {'unknown', 'paused', 'completed', 'failed'} for r in rows)
    return {'month': month, 'used': round(used, 6), 'uncertain': uncertain, 'limitEnforced': False,
            'standardEstimate':round(known,6),'unreconciledEstimate':round(new_estimate,6),'runningReserve':round(running,6),'uncertainReserve':round(unreported,6),
            'billAmount':float(billed['amount']) if billed else None,'billRecorded':billed['recorded'] if billed else None}


def _exact_focus_span(text, needle):
    compact, positions = [], []
    for index, char in enumerate(str(text or '')):
        if char.isspace():
            continue
        compact.append(char)
        positions.append(index)
    at = ''.join(compact).find(needle)
    if at < 0:
        return None
    return str(text)[positions[at]:positions[at + len(needle) - 1] + 1]


def _clean_focus_highlights(snap, result, items):
    """Keep only exact spans of current card text; drop the rest with a warning."""
    cards = {card['id']: card for card in snap.get('focusCards') or []}
    highlights = result.get('highlights')
    if highlights is None:
        return [], []
    if not isinstance(highlights, list):
        return [], ['重点高亮格式无效，已跳过；卡片内容未改变。']
    titles = [item.get('title') for item in items]
    valid, seen, counts, warnings = [], set(), {}, []
    for item in highlights[:24]:
        if not isinstance(item, dict):
            continue
        block_id, quote = item.get('blockId'), item.get('quote')
        card = cards.get(block_id)
        if not card:
            warnings.append('一条重点高亮未找到对应卡片，已跳过；卡片内容未改变。')
            continue
        needle = ''.join(str(quote or '').split())
        body = ''.join(str(card.get('text') or '').split())
        span = _exact_focus_span(card.get('text'), needle)
        if not 2 <= len(needle) <= 300 or needle not in body or len(needle) >= len(body) or span is None or '\n' in span or '\t' in span:
            warnings.append('一条重点高亮未能在现有卡片中逐字找到，已跳过；卡片内容未改变。')
            continue
        index, title = item.get('focusIndex'), item.get('title')
        resolved = index - 1 if isinstance(index, int) and 1 <= index <= len(items) else titles.index(title) if title in titles else None
        if resolved is None:
            warnings.append('一条重点高亮未对应到本课重点，已跳过；卡片内容未改变。')
            continue
        key = (block_id, needle)
        if key in seen or counts.get(resolved, 0) >= 3:
            continue
        seen.add(key)
        counts[resolved] = counts.get(resolved, 0) + 1
        valid.append({'blockId': block_id, 'quote': quote.strip(),
                      'title': str(title or items[resolved].get('title') or '')[:200], 'focusIndex': resolved + 1})
    return valid, list(dict.fromkeys(warnings))


_REVIEW_PACK_KINDS = ('priority', 'termsEnZh', 'definitions', 'mcq', 'fill', 'judge', 'short', 'comparisons', 'cheatSheet')


def _review_pack_text(value, label, *, allow_empty=False, maximum=40000):
    if not isinstance(value, str) or len(value) > maximum or (not allow_empty and not value.strip()):
        raise ValueError('复习包' + label + '无效，结果未采用')
    return value


def _review_pack_strings(value, label, *, minimum=0, maximum=10000):
    if not isinstance(value, list) or len(value) < minimum or len(value) > maximum:
        raise ValueError('复习包' + label + '数量无效，结果未采用')
    for item in value:
        if not isinstance(item, str) or len(item) > 40000 or not item.strip():
            raise ValueError('复习包' + label + '含空白或无效文字，结果未采用')
    return value


def _validate_review_pack(result, ids):
    """Reject a review pack that does not match the shared nine-array shape.

    The desktop has already normalized the reply; this pass is the durable
    gate, so malformed items fail the whole result instead of being dropped.
    """
    for kind in _REVIEW_PACK_KINDS:
        items = result.get(kind)
        if not isinstance(items, list):
            raise ValueError('复习包缺少' + kind + '数组，结果未采用')
        for item in items:
            if not isinstance(item, dict):
                raise ValueError('复习包条目格式无效，结果未采用')
            sources = item.get('sourceIds')
            if (not isinstance(sources, list) or not sources
                    or not all(isinstance(source, str) for source in sources)
                    or not set(sources).issubset(ids)):
                raise ValueError('复习包引用了无效出处，结果未采用')
            if type(item.get('stars')) is not int or not 1 <= item['stars'] <= 3:
                raise ValueError('复习包星级无效，结果未采用')
    for item in result['priority']:
        _review_pack_text(item.get('topic'), '考点')
        _review_pack_text(item.get('lesson'), '课次', allow_empty=True, maximum=200)
        _review_pack_text(item.get('chapter'), '章节', allow_empty=True, maximum=200)
        _review_pack_strings(item.get('types'), '题型', minimum=1, maximum=6)
    for item in result['termsEnZh']:
        _review_pack_text(item.get('en'), '英文术语', maximum=200)
        _review_pack_text(item.get('zh'), '中文术语', maximum=200)
    for item in result['definitions']:
        _review_pack_text(item.get('term'), '名词', maximum=200)
        _review_pack_text(item.get('definition'), '定义')
        _review_pack_strings(item.get('points'), '关键词', maximum=20)
        _review_pack_text(item.get('function'), '功能', allow_empty=True)
    for item in result['mcq']:
        _review_pack_text(item.get('q'), '选择题题干')
        options = item.get('options')
        if not isinstance(options, list) or len(options) != 4:
            raise ValueError('复习包选择题选项无效，结果未采用')
        _review_pack_strings(options, '选择题选项', minimum=4, maximum=4)
        answer = item.get('answer')
        if type(answer) is not int or not 0 <= answer <= 3:
            raise ValueError('复习包选择题答案无效，结果未采用')
        _review_pack_text(item.get('explanation'), '选择题解析', allow_empty=True)
    for item in result['fill']:
        q = _review_pack_text(item.get('q'), '填空题题干')
        blanks = q.count('____')
        if not blanks:
            raise ValueError('复习包填空题缺少空格，结果未采用')
        answers = item.get('answers')
        if not isinstance(answers, list) or len(answers) != blanks:
            raise ValueError('复习包填空题答案数量不符，结果未采用')
        _review_pack_strings(answers, '填空题答案', minimum=blanks, maximum=blanks)
        _review_pack_text(item.get('explanation'), '填空题解析', allow_empty=True)
    for item in result['judge']:
        _review_pack_text(item.get('q'), '判断题题干')
        if not isinstance(item.get('answer'), bool):
            raise ValueError('复习包判断题答案无效，结果未采用')
        _review_pack_text(item.get('why'), '判断题原因')
    for item in result['short']:
        _review_pack_text(item.get('q'), '简答题题干')
        _review_pack_strings(item.get('points'), '简答题要点', minimum=1, maximum=6)
        _review_pack_text(item.get('answer'), '简答题答案')
    for item in result['comparisons']:
        _review_pack_text(item.get('title'), '对比标题', maximum=200)
        columns = _review_pack_strings(item.get('columns'), '对比列', minimum=2, maximum=4)
        rows = item.get('rows')
        if not isinstance(rows, list) or not 2 <= len(rows) <= 6:
            raise ValueError('复习包对比行数量无效，结果未采用')
        for row in rows:
            if not isinstance(row, list) or len(row) != len(columns):
                raise ValueError('复习包对比行列数不符，结果未采用')
            _review_pack_strings(row, '对比单元格', minimum=len(columns), maximum=len(columns))
    for item in result['cheatSheet']:
        _review_pack_text(item.get('label'), '速览标签', maximum=200)
        _review_pack_text(item.get('value'), '速览内容')
    return result


def validate_result(snap, result):
    action = snap['action']
    if action=='notes' and snap.get('automaticNotes'):
        try:from .note_diagnostics import compact
        except ImportError:from note_diagnostics import compact
        result=compact(result)
    if not isinstance(result, dict) or len(json.dumps(result, ensure_ascii=False)) > 1500000:
        raise ValueError('云端结果结构无效或内容过长')
    ids = {x['id'] for x in snap.get('evidence', [])}
    if action == 'review_pack':
        return _validate_review_pack(result, ids)
    def text(value, maximum=40000):
        if not isinstance(value, str) or not value.strip() or len(value) > maximum:
            raise ValueError('云端结果含空白、过长或无效文字')
    def refs(item):
        values = item.get('sourceIds')
        if not isinstance(values, list) or not values or not all(isinstance(x, str) for x in values) or not set(values).issubset(ids):
            raise ValueError('云端结果引用了无效出处，结果未采用')
    if action == 'proofread':
        if snap.get('assistVersion'):
            try:from . import review_assist
            except ImportError:import review_assist
            return review_assist.assess(snap,result)
        result=review_store.normalize_evidence(snap,result)
        review_store.validate(snap,result)
        return result
    if action == 'test':
        return result
    if action == 'organize':
        spans = result.get('segments')
        expected = {span['id']: span for span in snap['materialSegments'] if organizable(span)}
        if not isinstance(spans, list) or len(spans) != len(expected):
            raise ValueError('分点稿缺少原资料片段，结果未采用')
        seen = set()
        for span in spans:
            if not isinstance(span, dict) or not isinstance(span.get('segmentId'), str):
                raise ValueError('分点稿出处无效，结果未采用')
            key = span['segmentId']
            if key not in expected or key in seen or span.get('page') != expected[key]['page']:
                raise ValueError('分点稿出处重复或与原资料不符，结果未采用')
            seen.add(key)
            text(span.get('text'), 500000)
            if snap.get('automatic'):review_store.pipeline_store.validate_organization(snap,span)
        return result
    if action in {'image', 'audio'}:
        spans = result.get('segments')
        if snap.get('pdfPages') or snap.get('slidePages'):
            expected={p['id']:p for p in snap.get('pdfPages',snap.get('slidePages',[]))};seen=set()
            if not isinstance(spans,list) or len(spans)!=len(expected):raise ValueError('PDF识别遗漏页面，原资料保留')
            for span in spans:
                key=span.get('segmentId')
                if key not in expected or key in seen or span.get('page')!=expected[key]['page']:raise ValueError('PDF识别页码与资料不符')
                seen.add(key);text(span.get('text'))
            return result
        if not isinstance(spans, list) or not spans or len(spans) > 10000:
            raise ValueError('没有识别到有效文字，请检查原资料')
        for item in spans:
            text(item.get('text')); text(item.get('page'), 200)
            if 'start' in item or 'end' in item: review_store.timing(item.get('start'),item.get('end'))
        return result
    if action in {'notes', 'summary'}:
        fields = ['blocks', 'summary'] if action == 'notes' else ['summary']
        for field in fields:
            items = result.get(field)
            if not isinstance(items, list) or not 1 <= len(items) <= 80:
                raise ValueError('笔记结果缺少有效知识点')
            for item in items:
                text(item.get('title'), 200); text(item.get('text')); refs(item)
                if field == 'blocks' and item.get('kind') not in {'概念', '结构', '功能', '机制', '比较', '实验', '推导', '例题', '待确认'}:
                    raise ValueError('知识点分类无效')
                if field == 'blocks': item['priority']=card_store.normalize_priority(item.get('priority'))
        if action=='notes' and snap.get('automaticNotes'):
            check_pages = {e['id']:e for e in snap['evidence'] + snap.get('referenceEvidence', [])
                           if e.get('role') != 'lecture' and e.get('contentAuthority') in ('courseware','textbook')}
            # The writer saw a lossless clean of the same confirmed spans; accept
            # a verbatim quote from either the raw text or the cleaned copy.
            sources={e['id']:(str(e.get('text') or ''),str(e.get('cleanText') or e.get('text') or '')) for e in snap['evidence']};uncertain=set()
            for block in result['blocks']:
                checked = []
                for check in block.get('checks') or []:
                    if not isinstance(check,dict):continue
                    page = check_pages.get(check.get('pageId'))
                    sid = check.get('sourceId')
                    kind = check.get('kind')
                    if not page or sid not in block['sourceIds'] or sid not in sources:continue
                    if kind not in ('figure','term','table','conflict'):continue
                    use = {'figure':'figures','table':'tables','term':'terms'}.get(kind)
                    if use and not page.get('usage',{}).get(use):continue
                    a,b = check.get('lectureQuote'),check.get('pageQuote')
                    if not all(isinstance(t,str) and 4 <= len(t.strip()) and len(t) <= 160 for t in (a,b)):continue
                    if not any(a in t for t in sources[sid]) or b not in page['text']:continue
                    checked.append(dict(kind=kind, pageId=page['id'], location=page['location'], sourceId=sid,
                                        lectureQuote=a,pageQuote=b,reason=str(check.get('reason') or '')[:200]))
                    if len(checked) == 3:break
                if 'checks' in block:block['checks'] = checked
                quotes=block.get('evidenceQuotes')
                verified=[q for q in quotes if isinstance(q,dict) and q.get('sourceId') in block['sourceIds'] and isinstance(q.get('quote'),str) and q['quote'].strip() and len(q['quote'])<=160 and (q['quote'] in sources[q['sourceId']][0] or q['quote'] in sources[q['sourceId']][1])] if isinstance(quotes,list) else []
                block['evidenceQuotes']=verified
                # Source IDs are already checked against the immutable input.
                # An altered quotation is removed; it is not a content verdict.
                block['evidenceStatus']='verbatim' if verified else 'source_location'
                if block['kind']=='待确认':uncertain.update(block['sourceIds'])
            for point in result['summary']:
                if uncertain & set(point['sourceIds']) and not point['text'].startswith('含待确认内容：'):point['text']='含待确认内容：以下摘要涉及有疑点的资料，请以正文标注为准。\n'+point['text']
    elif action in {'assignments','focus'}:
        field='assignments' if action=='assignments' else 'focus'
        items=result.get(field)
        if not isinstance(items,list) or len(items)>(600 if action=='focus' else 60):raise ValueError('作业或重点结果格式无效')
        evidence={x['id']:x for x in snap['evidence']}
        for item in items:
            text(item.get('title'),200);text(item.get('text'));text(item.get('detail'),3000);text(item.get('quote'),3000);refs(item)
            normalized=lambda value:''.join(value.split())
            if not any(normalized(item['quote']) in normalized(evidence[key]['text']) for key in item['sourceIds']):raise ValueError('老师原话未在引用资料中找到，草稿未采用')
            if action=='focus' and any(evidence[key].get('role','lecture')!='lecture' or not (evidence[key].get('audioId') or evidence[key]['kind']=='audio') for key in item['sourceIds']):raise ValueError('录音重点必须引用已确认并关联录音的课堂转写')
        if action=='focus':
            result['highlights'], extra = _clean_focus_highlights(snap, result, items)
            warnings = result.get('warnings') if isinstance(result.get('warnings'), list) else []
            result['warnings'] = list(dict.fromkeys(warnings + extra))
    elif action == 'map':
        nodes = result.get('nodes')
        if not isinstance(nodes, list) or not 1 <= len(nodes) <= 120:
            raise ValueError('导图节点无效')
        names = [n.get('id') for n in nodes]
        if not all(isinstance(x, str) and x and len(x) <= 80 for x in names) or len(set(names)) != len(names):
            raise ValueError('导图节点标识重复或无效')
        lookup = {n['id']: n for n in nodes}
        for node in nodes:
            text(node.get('title'), 200); text(node.get('text')); refs(node)
            parent = node.get('parentId')
            visited = {node['id']}
            while parent is not None:
                if parent not in lookup or parent in visited:
                    raise ValueError('导图关系存在循环或无效父节点')
                visited.add(parent); parent = lookup[parent].get('parentId')
    elif action == 'quiz':
        questions = result.get('questions')
        if not isinstance(questions, list) or len(questions) != snap['count']:
            raise ValueError('题量与设置不符，请缩小范围后重新生成')
        for q in questions:
            if q.get('type') not in snap['types']:
                raise ValueError('题型与设置不符')
            text(q.get('prompt')); text(q.get('answer')); text(q.get('explanation')); refs(q)
            if '待确认' in q['prompt'] or '待确认' in q['answer']:
                raise ValueError('题目涉及待确认内容，结果未采用')
            if q['type'] == '单选':
                options = q.get('options')
                if not isinstance(options, list) or len(options) != 4 or q['answer'] not in {'A', 'B', 'C', 'D'}:
                    raise ValueError('单选题答案或选项无效')
                for option in options: text(option, 2000)
            elif q['type'] == '判断' and q['answer'] not in {'正确', '错误'}:
                raise ValueError('判断题答案无效')
            points = q.get('points')
            if not isinstance(points, list) or not 1 <= len(points) <= 10:
                raise ValueError('参考得分点无效')
            for point in points: text(point, 2000)
    elif action == 'grade':
        points = result.get('points')
        expected = len(snap['question']['points'])
        if not isinstance(points, list) or len(points) != expected:
            raise ValueError('评分缺少参考得分点')
        for point in points:
            if type(point.get('earned')) not in {int, float} or not math.isfinite(point['earned']) or not 0 <= point['earned'] <= 1:
                raise ValueError('评分超出得分点范围')
            text(point.get('reason'), 2000)
        text(result.get('feedback'))
    return result


def dispatch(store, method, p):
    from datetime import datetime, timezone
    stamp = datetime.now(timezone.utc).isoformat()
    if method == 'cloud.snapshot':
        return snapshot(store, p)
    if method == 'cloud.budget':
        return budget(store)
    if method=='cloud.bill_set':
        if p.get('scope')!='cn-beijing-all-models-month':raise ValueError('请先确认这是本月北京地域全部模型的累计账单')
        amount=p.get('amount')
        if type(amount) not in {float,int} or not math.isfinite(amount) or not 0<=amount<=1000000:raise ValueError('请输入有效的本月累计账单金额')
        # Reconcile only usage with known estimates. Unreported or running calls
        # retain their full allowance until they have a definitive receipt.
        ids=[r['id'] for r in store.rows('SELECT id FROM cloud_jobs WHERE month=? AND cost IS NOT NULL AND status NOT IN (\'quoted\',\'running\')',(month_key(),))]
        with store.db:store.db.execute('INSERT OR REPLACE INTO cloud_bill_snapshots VALUES(?,?,?,?)',(month_key(),amount,json.dumps(ids),stamp))
        return budget(store)
    if method=='cloud.bill_clear':
        with store.db:store.db.execute('DELETE FROM cloud_bill_snapshots WHERE month=?',(month_key(),))
        return budget(store)
    if method == 'billing.local':
        return local_billing(store, p.get('month'))
    if method == 'cloud.quote_cancel':
        item = job(store, p['id'])
        if item['status'] != 'quoted':
            raise ValueError('只有尚未开始的任务才能取消')
        snap=json.loads(item['snapshot'])
        with store.db:
            store.db.execute('DELETE FROM cloud_jobs WHERE id=?', (item['id'],))
            if snap.get('notesTaskId'):
                # A cancelled manual preview has no dispatched work. Do not
                # recover it on restart or reuse its obsolete source snapshot.
                store.db.execute("DELETE FROM lesson_notes_pipeline WHERE job_id=? AND state='preview'", (item['id'],))
                store.db.execute("DELETE FROM notes_tasks WHERE id=? AND state='quoted' AND automatic=0 AND job_id=? AND NOT EXISTS (SELECT 1 FROM notes_receipts WHERE task_id=notes_tasks.id)",
                                 (snap['notesTaskId'],item['id']))
                store.db.execute("UPDATE notes_tasks SET state='preparing',job_id=NULL WHERE id=? AND state='quoted' AND job_id=?",
                                 (snap['notesTaskId'],item['id']))
        return True
    if method == 'cloud.quote':
        snap = p['snapshot']
        value = float(p['reserved'])
        if not math.isfinite(value) or value < 0:
            raise ValueError('费用估算无效')
        job_id = uuid.uuid4().hex
        retained=note_receipts.source_prefix(store,snap,p['model']) if snap.get('notesTaskId') else []
        with store.db:
            store.db.execute('INSERT INTO cloud_jobs(id,action,target,status,month,reserved,model,snapshot,created,material_id,notes_task_id) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
                             (job_id, snap['action'], snap['target'], 'quoted', month_key(), value, p['model'], json.dumps(snap, ensure_ascii=False), stamp, snap.get('materialId'), snap.get('notesTaskId')))
            if snap.get('notesTaskId'):store.notes_store.attach(store,snap,job_id)
            for number,response in retained:
                store.db.execute("INSERT INTO notes_receipts VALUES(?,?,'received',?,?)",(snap['notesTaskId'],number,json.dumps(response,ensure_ascii=False),stamp))
        return {'id': job_id}
    if method == 'cloud.claim':
        item = job(store, p['id'])
        if item['status'] != 'quoted':
            raise ValueError('此任务已开始，请查看处理记录')
        snap=json.loads(item['snapshot']);check_snapshot(store,snap)
        with store.db:
            if snap.get('notesTaskId'):store.notes_store.claim(store,snap,item['id'])
            if snap.get('directNotes'):
                old=store.db.execute('SELECT state FROM lesson_notes_pipeline WHERE lesson_id=?',(item['target'],)).fetchone()
                if old and old['state'] in {'running','finish_notes'}:raise ValueError('本课笔记正在生成，请查看底部进度')
                store.db.execute("INSERT OR REPLACE INTO lesson_notes_pipeline VALUES(?,'running',?,?,NULL,?)",(item['target'],snap['notesFingerprint'],item['id'],stamp))
            store.db.execute('UPDATE cloud_jobs SET status=?,month=? WHERE id=?', ('running', month_key(), item['id']))
            progress(store,item['id'],'upload' if item['action']=='audio' else 'prepare','准备上传录音' if item['action']=='audio' else '正在准备 AI 任务',stamp,totalBatches=json.loads(item['snapshot']).get('requestBatches',1),completedBatches=0)
        return item
    if method == 'cloud.check':
        check_snapshot(store,json.loads(job(store,p['id'])['snapshot']))
        return True
    if method=='cloud.checkpoint':
        item=job(store,p['id'])
        if item['status']!='running':raise ValueError('此任务已停止')
        if not json.loads(item['snapshot']).get('notesTaskId'):check_snapshot(store,json.loads(item['snapshot']))
        data=p['data'];snap=json.loads(item['snapshot'])
        if snap.get('action')=='notes' and snap.get('automaticNotes') and isinstance(data,dict) and isinstance(data.get('candidateNotes'),dict):
            try:from .note_diagnostics import compact
            except ImportError:from note_diagnostics import compact
            data=dict(data,candidateNotes=compact(data['candidateNotes']))
        value=json.dumps(data,ensure_ascii=False)
        if len(value)>1500000:raise ValueError('阶段结果过长')
        with store.db:store.db.execute('INSERT OR REPLACE INTO cloud_partial VALUES(?,?,?)',(item['id'],value,stamp))
        return True
    if method=='cloud.partial':
        job(store,p['id']);row=store.db.execute('SELECT data FROM cloud_partial WHERE job_id=?',(p['id'],)).fetchone()
        data=json.loads(row['data']) if row else None
        if data and isinstance(data.get('candidateNotes'),dict):data['candidateNotes']=note_diagnostics.expand(data['candidateNotes'])
        return data
    if method=='cloud.reduce_hold':
        item=job(store,p['id']);ceiling=p['ceiling']
        if item['status']!='unknown' or item['cost'] is not None or type(ceiling) not in {int,float} or not math.isfinite(ceiling) or not 0<=ceiling<=item['reserved']:raise ValueError('费用上限调整无效')
        usage=json.loads(item['usage'] or '{}');usage['reservationNote']='仅估算已开始请求的费用上限；未开始的批次不计入预留，费用估算不会限制新任务，实际账单仍待核对'
        with store.db:store.db.execute('UPDATE cloud_jobs SET reserved=?,usage=? WHERE id=?',(ceiling,json.dumps(usage,ensure_ascii=False),item['id']))
        return True
    if method == 'cloud.progress':
        item = job(store, p['id'])
        if item['status'] != 'running': raise ValueError('AI 任务状态无效')
        if (p.get('taskId') or p.get('remoteStatus')) and item['action']!='audio': raise ValueError('此任务不能设置录音查询状态')
        with store.db:
            progress(store, p['id'], p.get('stage', 'transcribe' if p.get('taskId') else 'upload'), p.get('message'), stamp, p.get('remoteStatus'), **{key:p[key] for key in ('batchNumber','totalBatches','completedBatches') if key in p})
            if p.get('taskId'): store.db.execute('UPDATE cloud_jobs SET task_id=? WHERE id=?', (p['taskId'], p['id']))
        return True
    if method == 'cloud.finish':
        item = job(store, p['id'])
        if item['status'] not in {'running', 'paused'}:
            raise ValueError('任务状态无效')
        cost = p.get('cost')
        if cost is not None and (not math.isfinite(float(cost)) or cost < 0):
            raise ValueError('费用无效')
        result = p.get('result')
        error = p.get('error')
        status = p.get('status', 'completed')
        if status not in {'completed', 'failed', 'unknown', 'paused'}:
            raise ValueError('任务状态无效')
        if result is not None:
            try:
                result=validate_result(json.loads(item['snapshot']), result)
                if item['action']=='notes' and json.loads(item['snapshot']).get('automaticNotes'):
                    try:from .note_finalizer import finalize
                    except ImportError:from note_finalizer import finalize
                    result=note_diagnostics.compact(finalize(json.loads(item['snapshot']),note_diagnostics.expand(result)))
            except ValueError as invalid:
                error, status = str(invalid), 'failed'
                result = None
        with store.db:
            ceiling=p.get('costUpperBound')
            if cost is None and type(ceiling) in {int,float} and math.isfinite(ceiling) and 0<=ceiling<=item['reserved']:store.db.execute('UPDATE cloud_jobs SET reserved=? WHERE id=?',(ceiling,item['id']))
            store.db.execute('UPDATE cloud_jobs SET status=?,cost=?,result=?,error=?,usage=? WHERE id=?',
                             (status, cost, json.dumps(result, ensure_ascii=False) if result is not None else None,
                              error, json.dumps(p.get('usage', {})), item['id']))
            state=store.db.execute('SELECT state FROM cloud_progress WHERE job_id=?',(item['id'],)).fetchone()
            previous=json.loads(state['state']) if state else {}
            if status=='completed' and result is not None:
                progress(store,item['id'],'completed','转写草稿已保存，可采用并校对' if item['action']=='audio' else 'AI 草稿已保存，等待你确认',stamp,completedBatches=previous.get('totalBatches',1))
            else:
                progress(store,item['id'],previous.get('stage','upload' if item['action']=='audio' else 'prepare'),error or '处理尚未完成',stamp)
        return public_job(store, item['id'])
    if method == 'cloud.list':
        # Polling screens only need status; expanding every stored result makes
        # each poll cost seconds and blocks unrelated requests in the worker.
        conditions = ["status<>'quoted'"] if not p.get('running') else ["status='running'"]
        args = []
        if p.get('target'):
            conditions.append('target=?')
            args.append(p['target'])
        if p.get('action'):
            conditions.append('action=?')
            args.append(p['action'])
        if 'adopted' in p and p.get('adopted') is not None:
            conditions.append('adopted=?')
            args.append(1 if p['adopted'] else 0)
        if p.get('status'):
            conditions.append('status=?')
            args.append(p['status'])
        limit = p.get('limit') if p.get('limit') is not None else (40 if p.get('running') else 100)
        if type(limit) is not int or limit < 1:
            raise ValueError('任务列表数量无效')
        limit = min(limit, 500)
        if p.get('light') is True:
            # Keep the selected columns inside the covering light index. Reading
            # columns stored after snapshot/result would walk their overflow
            # pages even though the body itself is never returned.
            rows = store.rows('''SELECT id,action,target,status,month,reserved,cost,model,error,adopted,
                created,material_id,notes_task_id FROM cloud_jobs WHERE '''
                + ' AND '.join(conditions) + ' ORDER BY created DESC LIMIT ?', (*args, limit))
            states = {}
            if rows:
                marks = ','.join('?' * len(rows))
                states = {row['job_id']: row for row in store.rows(
                    'SELECT job_id,state FROM cloud_progress WHERE job_id IN (' + marks + ')',
                    tuple(row['id'] for row in rows))}
            return [light_public(row, states.get(row['id'])) for row in rows]
        rows = store.rows('SELECT id FROM cloud_jobs WHERE ' + ' AND '.join(conditions) + ' ORDER BY created DESC LIMIT ?', (*args, limit))
        return [public_job(store, row['id']) for row in rows]
    if method == 'cloud.job':
        return public_job(store, p['id'], light=p.get('light') is True)
    if method == 'cloud.internal':
        return job(store, p['id'])
    if method == 'cloud.recover':
        with store.db:
            # A preview that was closed without starting is not a task. Drop old
            # quoted rows and return their notes task to the preview state.
            cutoff=datetime.fromtimestamp(datetime.now(timezone.utc).timestamp()-86400,timezone.utc).isoformat()
            store.db.execute("DELETE FROM cloud_jobs WHERE status='quoted' AND created<?",(cutoff,))
            store.db.execute("UPDATE notes_tasks SET state='preparing',job_id=NULL WHERE state='quoted' AND (job_id IS NULL OR job_id NOT IN (SELECT id FROM cloud_jobs))")
            for running in store.rows("SELECT * FROM cloud_jobs WHERE status='running' AND task_id IS NULL"):
                partial=store.db.execute('SELECT data FROM cloud_partial WHERE job_id=?',(running['id'],)).fetchone();data=json.loads(partial['data']) if partial else {};ceiling=data.get('costUpperBound')
                if type(ceiling) in {int,float} and math.isfinite(ceiling) and 0<=ceiling<=running['reserved']:store.db.execute('UPDATE cloud_jobs SET reserved=?,usage=? WHERE id=?',(ceiling,json.dumps(data.get('usage',{})),running['id']))
                snap=json.loads(running['snapshot'])
                if snap.get('notesTaskId'):store.db.execute('UPDATE cloud_jobs SET usage=? WHERE id=?',(json.dumps(store.notes_store.receipt_usage(store,snap['notesTaskId'])),running['id']))
            store.db.execute("UPDATE cloud_jobs SET status=CASE WHEN task_id IS NULL THEN 'unknown' ELSE 'paused' END,error='上次处理被中断，请核对费用或继续查询录音任务' WHERE status='running'")
        return True
    if method == 'cloud.resume':
        item = job(store, p['id'])
        if item['action'] != 'audio' or item['status'] not in {'paused', 'unknown', 'failed'} or not item['task_id']:
            raise ValueError('此任务无法查询，请按控制台账单核对费用')
        with store.db: store.db.execute("UPDATE cloud_jobs SET status='running',error=NULL WHERE id=?", (p['id'],))
        return item
    if method == 'cloud.reconcile':
        item = job(store, p['id'])
        if item['cost'] is not None or item['status'] not in {'unknown', 'paused', 'completed', 'failed'}:
            raise ValueError('此任务无需核对或仍在进行')
        value = float(p['cost'])
        if not math.isfinite(value) or not 0 <= value <= 10000:
            raise ValueError('请输入控制台对应任务的费用金额')
        with store.db:
            store.db.execute("UPDATE cloud_jobs SET cost=?,status=CASE WHEN result IS NULL THEN 'failed' ELSE 'completed' END,error='费用已由用户按控制台核对' WHERE id=?", (value, item['id']))
        return public_job(store, item['id'])
    if method == 'cloud.adopt':
        return adopt(store, p['id'])
    if method == 'cloud.answer':
        item = job(store, p['id'])
        if item['action'] != 'quiz' or not item['adopted']:
            raise ValueError('请先采用试卷')
        check_snapshot(store, json.loads(item['snapshot']))
        index = int(p['index'])
        questions = json.loads(item['result'])['questions']
        if not 0 <= index < len(questions): raise ValueError('题号无效')
        q = questions[index]
        answer = str(p['answer'])[:15000]
        responses = json.loads(item['responses'])
        previous = responses.get(str(index), {})
        record = {'answer': answer}
        if answer == previous.get('answer'): record = previous
        if q['type'] in {'单选', '判断'}:
            record['score'] = 1 if answer == q['answer'] else 0
            record['maximum'] = 1
        if p.get('manualScore') is not None:
            maximum = 1 if q['type'] in {'单选', '判断'} else len(q['points'])
            value = float(p['manualScore'])
            if not math.isfinite(value) or not 0 <= value <= maximum: raise ValueError('人工评分超出范围')
            record.update(score=value, maximum=maximum, manual=True)
        responses[str(index)] = record
        with store.db: store.db.execute('UPDATE cloud_jobs SET responses=? WHERE id=?', (json.dumps(responses, ensure_ascii=False), item['id']))
        return public_job(store, item['id'])
    raise ValueError('不支持的云端记录操作')


def light_public(row, state):
    """Status-only job shape. Never reads the snapshot or result columns."""
    value = dict(row)
    value['canResume'] = value['action'] == 'audio' and bool(value.get('task_id')) and value['status'] in {'paused', 'unknown', 'failed'}
    value.pop('task_id', None)
    value['result'] = None
    value['usage'] = json.loads(value['usage']) if value.get('usage') else {}
    value['responses'] = {}
    value['sources'] = []
    value['stale'] = False
    value['materialId'] = value.pop('material_id', None)
    value['notesTaskId'] = value.pop('notes_task_id', None)
    value['progress'] = json.loads(state['state']) if state else None
    return value


def public_job(store, job_id, light=False):
    if light:
        row = store.db.execute('''SELECT id,action,target,status,month,reserved,cost,model,error,
            adopted,created,usage,task_id,material_id,notes_task_id FROM cloud_jobs WHERE id=?''', (job_id,)).fetchone()
        if not row:
            raise ValueError('云端任务不存在')
        state = store.db.execute('SELECT state FROM cloud_progress WHERE job_id=?', (job_id,)).fetchone()
        return light_public(row, state)
    row = job(store, job_id)
    row['canResume'] = row['action'] == 'audio' and bool(row['task_id']) and row['status'] in {'paused', 'unknown', 'failed'}
    snap = json.loads(row.pop('snapshot'))
    row.pop('task_id');row.pop('material_id', None);row.pop('notes_task_id', None)
    if snap.get('reviewClip'):row['reviewClip']=snap['reviewClip']
    if snap.get('assistVersion'):row['assistVersion']=snap['assistVersion']
    row['result'] = note_diagnostics.expand(json.loads(row['result'])) if row['result'] else None
    # A blocked candidate is readable, but never an adoptable completed result.
    if row['action']=='notes' and row['result'] is None:
        partial=store.db.execute('SELECT data FROM cloud_partial WHERE job_id=?',(job_id,)).fetchone()
        saved=json.loads(partial['data']) if partial else {}
        candidate=saved.get('candidateNotes')
        if (saved.get('reviewBlocked') is True or saved.get('candidateSavePending') is True) and isinstance(candidate,dict) and isinstance(candidate.get('blocks'),list) and isinstance(candidate.get('summary'),list):
            row['candidate']=note_diagnostics.expand(candidate)
    row['usage'] = json.loads(row['usage']) if row['usage'] else {}
    row['responses'] = json.loads(row['responses'])
    row['sources'] = [{k: x.get(k,'') for k in ('id', 'version', 'location', 'chapter', 'lesson', 'lessonId')} for x in snap.get('evidence', [])+snap.get('referenceEvidence',[])]
    row['stale'] = False
    if row['action'] == 'review_pack' and isinstance(row['result'], dict):
        meta = row['result'].get('meta')
        meta = meta if isinstance(meta, dict) else {}
        lesson_ids = meta.get('lessonIds')
        if not isinstance(lesson_ids, list):
            lesson_ids = [meta.get('lessonId') or row['target']]
        job_ids, fingerprints = [], []
        for lesson_id in lesson_ids:
            adopted = store.db.execute(
                "SELECT id FROM cloud_jobs WHERE action='notes' AND target=? AND adopted=1 ORDER BY created DESC LIMIT 1",
                (lesson_id,)).fetchone()
            job_ids.append(str(adopted['id']) if adopted else '')
            try:
                fingerprints.append(str(store.pipeline_store.notes_fingerprint(store, lesson_id) or ''))
            except Exception:
                fingerprints.append('')
        if ('|'.join(job_ids) != str(meta.get('notesJobId') or '')
                or '|'.join(fingerprints) != str(meta.get('notesFingerprint') or '')):
            row['stale'] = True
        try:
            current_cards = review_pack_card_fingerprint(store, lesson_ids)
        except Exception:
            current_cards = ''
        if current_cards != str(snap.get('cardFingerprint') or ''):
            row['stale'] = True
    row['materialId'] = snap.get('materialId')
    row['notesTaskId'] = snap.get('notesTaskId')
    state = store.db.execute('SELECT state FROM cloud_progress WHERE job_id=?', (job_id,)).fetchone()
    row['progress'] = json.loads(state['state']) if state else None
    if row['progress'] and row['status']=='completed' and row['action']=='notes' and snap.get('automaticNotes'):
        row['progress']['message']=('知识卡片与复习摘要已保存' if row['adopted'] else '正在自动保存知识卡片与复习摘要' if store.notes_store.automatic_save(store,snap) else '笔记草稿已保存，等待采用')
    try: check_snapshot(store, snap)
    except ValueError: row['stale'] = True
    if row['action'] == 'map':
        current = store.rows("SELECT s.id FROM segments s JOIN materials m ON m.id=s.material_id JOIN lessons l ON l.id=m.lesson_id WHERE l.course_id=? AND s.active=1 AND s.reviewed=1 AND m.id NOT IN (SELECT id FROM deleted_records WHERE table_name='materials') AND l.id NOT IN (SELECT id FROM deleted_records WHERE table_name='lessons')", (row['target'],))
        if {r['id'] for r in current} != {x['id'] for x in snap.get('evidence', [])}:
            row['stale'] = True
    if row['action'] in {'notes', 'summary'} and not (snap.get('directNotes') or snap.get('notesTaskId')):
        current = store.rows("SELECT s.id FROM segments s JOIN materials m ON m.id=s.material_id WHERE m.lesson_id=? AND s.active=1 AND s.reviewed=1 AND TRIM(s.text)<>'' AND m.id NOT IN (SELECT id FROM deleted_records WHERE table_name='materials')", (row['target'],))
        if {r['id'] for r in current} != {x['id'] for x in snap.get('evidence', [])}:
            row['stale'] = True
    return row


def adopt(store, job_id):
    from_text = store.text_document
    item = job(store, job_id)
    if item['status'] != 'completed' or not item['result']:
        raise ValueError('处理尚未完成')
    if item['adopted']:
        return public_job(store, job_id)
    snap, result = json.loads(item['snapshot']), json.loads(item['result'])
    check_snapshot(store, snap)
    if public_job(store, item['id'])['stale']:
        raise ValueError('资料或笔记已变化，请重新生成草稿')
    result=note_diagnostics.expand(validate_result(snap, result))
    action = item['action']
    with store.db:
        if action == 'proofread':
            if snap.get('assistVersion'):
                try:from . import review_assist
                except ImportError:import review_assist
                review_assist.apply(store,item,snap,result)
            else:review_store.adopt(store,item,snap,result)
        elif action == 'organize':
            changed = set()
            originals = {span['id']: span for span in snap['materialSegments']}
            for span in result['segments']:
                key = span['segmentId']
                differs = span['text'] != originals[key]['text']
                # Keep the immutable original, page/time location and citation ID.
                store.db.execute('UPDATE segments SET text=?,reviewed=0,version=version+? WHERE id=?', (span['text'], int(differs), key))
                changed.add(key)
            for block in store.rows('SELECT id,sources FROM blocks'):
                if changed & {ref['segmentId'] for ref in json.loads(block['sources'])}:
                    store.db.execute('UPDATE blocks SET source_stale=1 WHERE id=?', (block['id'],))
            store.db.execute("UPDATE materials SET status='review',error=NULL WHERE id=?", (snap['materialId'],))
        elif action=='image' and (snap.get('pdfPages') or snap.get('slidePages')):
            table='pdf_pages' if snap.get('pdfPages') else 'slide_pages'
            for span in result['segments']:
                raw=store.exists('segments',span['segmentId'])
                meta=store.db.execute(f'SELECT recognized FROM {table} WHERE segment_id=?',(raw['id'],)).fetchone()
                store.db.execute('UPDATE segments SET text=?,original=?,reviewed=0,version=version+1 WHERE id=?',(span['text'],raw['original'] if meta['recognized'] else span['text'],raw['id']))
                store.db.execute(f'UPDATE {table} SET recognized=1 WHERE segment_id=?',(raw['id'],))
                store.db.execute('DELETE FROM segment_review_mode WHERE segment_id=?',(raw['id'],))
                page_value=span.get('pageEvidence')
                if isinstance(page_value,dict):page_value={**page_value,'model':item['model']}
                store.evidence_store.save_page(store,snap['materialId'],raw['position'],span['text'],page_value,item['id'])
            review_store.invalidate(store,[span['segmentId'] for span in result['segments']])
            store.db.execute("UPDATE materials SET status='review',error=NULL WHERE id=?",(snap['materialId'],))
        elif action=='audio' and snap.get('reviewClip'):
            clip=snap['reviewClip']
            store.db.execute('INSERT INTO review_audio_evidence VALUES(?,?,?,?,?,?,?)',(item['id'],clip['segmentId'],clip['version'],snap['audioId'],clip['start'],clip['end'],' '.join(x['text'] for x in result['segments'])))
        elif action in {'image', 'audio'}:
            old_ids = [x['id'] for x in snap['materialSegments']]
            store.db.execute('UPDATE segments SET active=0,reviewed=0 WHERE material_id=?', (snap['materialId'],))
            for block in store.rows('SELECT id,sources FROM blocks'):
                if set(old_ids) & {x['segmentId'] for x in json.loads(block['sources'])}:
                    store.db.execute('UPDATE blocks SET source_stale=1 WHERE id=?', (block['id'],))
            for position, span in enumerate(result['segments']):
                segment_id=uuid.uuid4().hex
                store.db.execute('INSERT INTO segments(id,material_id,position,page,original,text) VALUES(?,?,?,?,?,?)',
                                 (segment_id, snap['materialId'], position, span['page'], span['text'], span['text']))
                if 'start' in span: store.db.execute('INSERT INTO segment_times VALUES(?,?,?,?)',(segment_id,span['start'],span['end'],'转写时间戳'))
            store.db.execute("UPDATE materials SET status='review',error=NULL WHERE id=?", (snap['materialId'],))
            if action=='image':
                # Recognizing a textbook chapter is the trigger to re-align
                # this lesson's lecture transcript to the textbook structure.
                try:
                    source=store.exists('materials',snap['materialId'])
                    if store.material_roles.purpose(store,source).get('role') in {'reference','textbook'}:
                        for lecture in store.rows('''SELECT * FROM materials WHERE lesson_id=?
                            AND id NOT IN (SELECT id FROM deleted_records WHERE table_name='materials')''',(source['lesson_id'],)):
                            if store.material_roles.purpose(store,lecture).get('role')=='lecture' and not store.transcript_sections.has_syllabus(store,lecture['id']):
                                store.transcript_sections.group_by_syllabus(store,lecture['id'])
                except Exception:
                    pass
            if action=='audio':
                # Segmentation follows the textbook whenever that chapter has
                # been recognized; the heuristic is only a temporary fallback.
                try:
                    result=store.transcript_sections.group_by_syllabus(store,snap['materialId'])
                    if result.get('source')!='syllabus': store.transcript_sections.group(store,snap['materialId'])
                except Exception: pass
        elif action == 'notes':
            stats=store.notes_store.save_cards(store,item,snap,result)
            if stats:
                stored=json.loads(item['result'])
                stored.setdefault('quality',{})['blockIncremental']=stats
                store.db.execute('UPDATE cloud_jobs SET result=? WHERE id=?',(json.dumps(stored,ensure_ascii=False),item['id']))
        elif action == 'grade':
            quiz = job(store, snap['quizId'])
            responses = json.loads(quiz['responses'])
            current = responses.get(str(snap['questionIndex']), {})
            if current.get('answer') != snap['response']:
                raise ValueError('作答已修改，请重新批改')
            current.update(score=sum(x['earned'] for x in result['points']), maximum=len(result['points']), grade=result, manual=False)
            responses[str(snap['questionIndex'])] = current
            store.db.execute('UPDATE cloud_jobs SET responses=? WHERE id=?', (json.dumps(responses, ensure_ascii=False), quiz['id']))
        elif action in {'assignments','focus'}:
            store.features_store.adopt_items(store,item,snap,result)
        store.db.execute('UPDATE cloud_jobs SET adopted=1 WHERE id=?', (item['id'],))
        if snap.get('notesTaskId'):store.notes_store.adopted(store,snap['notesTaskId'])
        if action=='notes' and snap.get('automaticNotes'):
            progress(store,item['id'],'completed','知识卡片与复习摘要已保存',datetime.now(timezone.utc).isoformat())
    if action=='notes' and hasattr(store,'review_cards'):
        # Atomic recall is a free local derivation. A failure here must not
        # discard an already adopted lesson; the user can regenerate it later.
        try:
            store.review_cards.generate(store,item['target'])
        except Exception:
            pass
    return public_job(store, item['id'])


def latest_map(store, course_id):
    rows = store.rows("SELECT id FROM cloud_jobs WHERE action='map' AND target=? AND adopted=1 ORDER BY created DESC LIMIT 1", (course_id,))
    return public_job(store, rows[0]['id']) if rows else None


def export_map(store, course_id):
    item = latest_map(store, course_id)
    if not item: return None
    course = store.exists('courses', course_id)
    root = ET.Element('map', version='1.0.1')
    main = ET.SubElement(root, 'node', ID='ID_' + course_id, TEXT=course['name'])
    nodes = item['result']['nodes']
    refs = {x['id']: x['location'] for x in item['sources']}
    elements = {}
    def add(node):
        if node['id'] in elements: return elements[node['id']]
        parent = main if node.get('parentId') is None else add(next(n for n in nodes if n['id'] == node['parentId']))
        element = ET.SubElement(parent, 'node', ID='ID_AI_' + item['id'] + '_' + str(nodes.index(node)), TEXT=node['title'])
        rich = ET.SubElement(element, 'richcontent', TYPE='NOTE')
        markup = ET.SubElement(rich, 'html'); ET.SubElement(markup, 'head'); body = ET.SubElement(markup, 'body')
        for text in [node['text'], '出处：' + '；'.join(refs[x] for x in node['sourceIds']), *(['出处已修改，请重新确认导图'] if item['stale'] else [])]:
            ET.SubElement(body, 'p').text = text
        elements[node['id']] = element
        return element
    for node in nodes: add(node)
    return {'title': course['name'], 'content': ET.tostring(root, encoding='unicode', xml_declaration=False)}
