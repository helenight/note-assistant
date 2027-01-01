"""One durable lifecycle for a lesson's notes, independent of its launch screen."""
import json
import re
import hashlib
import uuid
from collections import Counter
from datetime import datetime, timezone
from urllib.parse import urlsplit


ACTIVE = {'waiting', 'waiting_key', 'preparing', 'quoted', 'running', 'saving', 'draft'}


def receipt_usage(store, task_id):
    """Recover returned counters, without inventing a bill for an open request."""
    totals=dict(prompt_tokens=0,completion_tokens=0,cached_tokens=0,reasoning_tokens=0,batchesCompleted=0,unreportedBatches=0,reusedSourceBatches=0)
    for row in store.rows('SELECT state,response FROM notes_receipts WHERE task_id=?',(task_id,)):
        if row['state']=='dispatching':totals['unreportedBatches']+=1;continue
        response=json.loads(row['response'] or '{}')
        if response.get('_reusedFromJobId'):totals['reusedSourceBatches']+=1;continue
        if response.get('localStage') or response.get('_publicSources') or response.get('notSubmitted'):continue
        usage=response.get('usage') or {};totals['batchesCompleted']+=1
        if not all(type(usage.get(k)) in {int,float} and usage[k]>=0 for k in ('prompt_tokens','completion_tokens')):
            totals['unreportedBatches']+=1;continue
        for key in ('prompt_tokens','completion_tokens'):totals[key]+=usage[key]
        totals['cached_tokens']+=usage.get('prompt_tokens_details',{}).get('cached_tokens',0) or 0
        totals['reasoning_tokens']+=usage.get('completion_tokens_details',{}).get('reasoning_tokens',0) or 0
    return totals


def stamp():
    return datetime.now(timezone.utc).isoformat()


def initialize(store):
    try:from . import unit_cards,generated_blocks
    except ImportError:import unit_cards,generated_blocks
    store.unit_cards=unit_cards
    store.generated_blocks=generated_blocks
    unit_cards.initialize(store)
    generated_blocks.initialize(store)
    store.db.executescript('''
    CREATE TABLE IF NOT EXISTS notes_tasks(
      id TEXT PRIMARY KEY,lesson_id TEXT NOT NULL REFERENCES lessons(id),
      trigger TEXT NOT NULL,state TEXT NOT NULL,automatic INTEGER NOT NULL,
      snapshot TEXT,fingerprint TEXT NOT NULL,job_id TEXT,error TEXT,
      created TEXT NOT NULL,updated TEXT NOT NULL);
    CREATE UNIQUE INDEX IF NOT EXISTS notes_one_active_lesson ON notes_tasks(lesson_id)
      WHERE state IN ('waiting','waiting_key','preparing','quoted','running','saving','draft');
    CREATE TABLE IF NOT EXISTS notes_receipts(
      task_id TEXT NOT NULL REFERENCES notes_tasks(id),stage INTEGER NOT NULL,
      state TEXT NOT NULL,response TEXT,created TEXT NOT NULL,
      PRIMARY KEY(task_id,stage));
    CREATE TABLE IF NOT EXISTS notes_stage_cache(
      fingerprint TEXT NOT NULL,lesson_id TEXT NOT NULL,task_id TEXT NOT NULL,
      stage INTEGER NOT NULL,created TEXT NOT NULL,PRIMARY KEY(fingerprint,lesson_id));
    ''')
    store.db.commit()


def task(store, key):
    row = store.db.execute('SELECT * FROM notes_tasks WHERE id=?', (key,)).fetchone()
    if not row:
        raise ValueError('本课生成任务不存在')
    store.exists('lessons', row['lesson_id'])
    return dict(row)


def public(row):
    return {k: row[k] for k in ('id', 'lesson_id', 'trigger', 'state', 'automatic', 'fingerprint', 'job_id', 'error', 'created', 'updated')}


def all_ready(store, lesson_id):
    rows = store.pipeline_store.listing(store, lesson_id)
    if any(row['state'] != 'ready' for row in rows):
        return False
    materials = store.rows("SELECT * FROM materials WHERE lesson_id=? AND id NOT IN (SELECT id FROM deleted_records WHERE table_name='materials')", (lesson_id,))
    sources = [m for m in materials if m['status'] != 'failed' and (m['kind'] != 'audio' or not store.db.execute('SELECT 1 FROM material_audio WHERE audio_id=?', (m['id'],)).fetchone())]
    return bool(sources) and all(
        store.db.execute("SELECT 1 FROM segments WHERE material_id=? AND active=1 AND reviewed=1 AND TRIM(text)<>''", (m['id'],)).fetchone()
        and not store.db.execute('SELECT 1 FROM segments WHERE material_id=? AND active=1 AND reviewed=0', (m['id'],)).fetchone()
        for m in sources)


def pending_proofread_segments(store, material_id):
    """Lines with an unresolved suggestion in the latest adopted proofread."""
    job = None
    for row in store.rows("SELECT id,snapshot FROM cloud_jobs WHERE action='proofread' AND adopted=1 ORDER BY created DESC"):
        try: snap = json.loads(row['snapshot'])
        except (TypeError, ValueError): continue
        if snap.get('materialId') == material_id and not snap.get('assistVersion'):
            job = row['id']; break
    if not job: return set()
    return {row['segment_id'] for row in store.rows('''SELECT DISTINCT e.segment_id FROM proofread_edits e
        JOIN proofread_reviews r ON r.job_id=e.job_id AND r.segment_id=e.segment_id
        JOIN segments g ON g.id=r.segment_id
        WHERE e.job_id=? AND e.state='pending' AND g.material_id=? AND g.active=1
        AND r.version=g.version''', (job, material_id))}


def unreviewed_lecture(store, lesson_id):
    """How many lecture-transcript lines still wait for a person."""
    total = 0
    waiting = set()
    rows = store.rows("SELECT * FROM materials WHERE lesson_id=? AND id NOT IN (SELECT id FROM deleted_records WHERE table_name='materials') AND status<>'failed'", (lesson_id,))
    for material in rows:
        role = (store.material_roles.purpose(store, material).get('role') if hasattr(store, 'material_roles') else None)
        if role != 'lecture': continue
        spans = store.rows("SELECT id,reviewed FROM segments WHERE material_id=? AND active=1 AND TRIM(COALESCE(text,''))<>''", (material['id'],))
        total += len(spans)
        waiting.update(span['id'] for span in spans if not span['reviewed'])
        waiting.update(pending_proofread_segments(store, material['id']))
    return total, len(waiting)


def ensure_textbook_structure(store, lesson_id):
    """Notes are always organised by the taught textbook chapter.

    If the transcript is still in heuristic units, try the textbook alignment
    once. Without a recognized textbook chapter the user is told what to do;
    the app never silently falls back to pause-based units for note writing.
    """
    lectures = []
    for material in store.rows("SELECT * FROM materials WHERE lesson_id=? AND id NOT IN (SELECT id FROM deleted_records WHERE table_name='materials')", (lesson_id,)):
        if store.material_roles.purpose(store, material).get('role') != 'lecture':
            continue
        count = store.db.execute("SELECT COUNT(*) FROM segments WHERE material_id=? AND active=1 AND TRIM(COALESCE(text,''))<>''", (material['id'],)).fetchone()[0]
        if count:
            lectures.append(material)
    if not lectures:
        return
    if all(store.transcript_sections.has_syllabus(store, material['id']) for material in lectures):
        return
    textbooks=[]; fallback=[]
    for material in store.rows("SELECT * FROM materials WHERE lesson_id=? AND kind='pdf' AND id NOT IN (SELECT id FROM deleted_records WHERE table_name='materials')",(lesson_id,)):
        purpose=store.material_roles.purpose(store,material)
        if purpose.get('role')=='lecture':continue
        count=store.db.execute("SELECT COUNT(*) FROM segments WHERE material_id=? AND active=1 AND TRIM(COALESCE(text,''))<>''",(material['id'],)).fetchone()[0]
        if not count:continue
        if purpose.get('role')=='textbook' or purpose.get('contentAuthority')=='textbook':textbooks.append(material)
        else:fallback.append(material)
    if not textbooks:textbooks=fallback
    if not textbooks:
        raise ValueError('本课还没有可用的教材章节；请先导入并识别本讲对应教材，再生成笔记')
    for material in lectures:
        store.transcript_sections.group_by_syllabus(store, material['id'])
    if not all(store.transcript_sections.has_syllabus(store, material['id']) for material in lectures):
        raise ValueError('本课课堂转写还没有按教材结构划分；请先导入并识别本讲对应的教材章节，再生成笔记')


def request_task(store, p):
    lesson_id = p['lessonId']
    store.exists('lessons', lesson_id)
    trigger = p.get('trigger', 'user')
    if trigger not in {'user', 'automatic'}:
        raise ValueError('生成方式无效')
    row = store.db.execute("SELECT * FROM notes_tasks WHERE lesson_id=? AND state IN ('waiting','waiting_key','preparing','quoted','running','saving','draft')", (lesson_id,)).fetchone()
    if row and (row['state'] != 'waiting' or trigger == 'automatic' and not all_ready(store, lesson_id)):
        return public(dict(row))
    config = store.setting('provider_config') or {}
    # There is no background automation any more: a task started from the
    # button after the cost preview is the only way a lesson is generated.
    automatic = not p.get('preview')
    state = 'waiting' if trigger == 'automatic' and not all_ready(store, lesson_id) else 'preparing'
    snap = None
    fingerprint = store.pipeline_store.notes_fingerprint(store, lesson_id)
    key = row['id'] if row else uuid.uuid4().hex
    if state == 'preparing':
        if p.get('requireTextbook'):
            ensure_textbook_structure(store, lesson_id)
        total, waiting = unreviewed_lecture(store, lesson_id)
        if waiting:
            raise ValueError('还有 %d 段课堂转写未确认，或仍有未处理的校对建议（共 %d 段）；处理完才能生成笔记' % (waiting, total))
        snap = store.cloud_store.snapshot(store, dict(action='notes', lessonId=lesson_id, automaticNotes=True, **({k:p[k] for k in ('refineJobId','verifiedDoubts') if p.get(k)})))
        previous = store.db.execute("SELECT job_id FROM notes_tasks WHERE lesson_id=? AND state='ready' AND job_id IS NOT NULL ORDER BY updated DESC,rowid DESC LIMIT 1", (lesson_id,)).fetchone()
        legacy = store.db.execute('SELECT * FROM lesson_notes_pipeline WHERE lesson_id=?', (lesson_id,)).fetchone()
        if not row and legacy and legacy['state'] in {'running', 'finish_notes'}:
            raise ValueError('本课上次任务正在恢复，请稍后查看进度')
        previous_id = previous['job_id'] if previous else legacy['job_id'] if legacy and legacy['job_id'] else None
        if previous_id:
            old = store.cloud_store.job(store, previous_id)
            old_snap = json.loads(old['snapshot'])
            snap['replaceJobId'] = old['id'] if old['adopted'] and old_snap.get('automaticNotes') else old_snap.get('replaceJobId')
        snap['notesTaskId'] = key
    now = stamp()
    with store.db:
        if row:
            store.db.execute('UPDATE notes_tasks SET trigger=?,state=?,snapshot=?,fingerprint=?,automatic=?,error=NULL,updated=? WHERE id=?', (trigger, state, json.dumps(snap, ensure_ascii=False) if snap else None, fingerprint, int(automatic), now, key))
        else:
            store.db.execute('INSERT INTO notes_tasks VALUES(?,?,?,?,?,?,?,?,?,?,?)', (key, lesson_id, trigger, state, int(automatic), json.dumps(snap, ensure_ascii=False) if snap else None, fingerprint, None, None, now, now))
    return public(task(store, key))


def frozen_snapshot(store, key):
    row = task(store, key)
    if not row['snapshot']:
        raise ValueError('本课资料仍在处理中')
    return json.loads(row['snapshot'])


def visible_state(row):
    if row['state'] == 'quoted' and not row['automatic']:
        return 'preview'
    if row['state'] == 'preparing' and row['error']:
        return 'blocked'
    return {'preparing':'running','quoted':'running','saving':'finish_notes','draft':'ready','waiting':'queued','waiting_key':'blocked','outdated':'failed'}.get(row['state'], row['state'])


def update(store, row, state, error=None):
    store.db.execute('UPDATE notes_tasks SET state=?,error=?,updated=? WHERE id=?', (state, error, stamp(), row['id']))
    visible = visible_state(dict(row, state=state, error=error))
    store.db.execute('INSERT OR REPLACE INTO lesson_notes_pipeline VALUES(?,?,?,?,?,?)',
                     (row['lesson_id'], visible, row['fingerprint'], row['job_id'], error, stamp()))


def attach(store, snap, job_id):
    row = task(store, snap['notesTaskId'])
    if row['state'] not in {'preparing', 'quoted'}:
        raise ValueError('本课生成任务状态已变化')
    store.db.execute('UPDATE notes_tasks SET job_id=? WHERE id=?', (job_id, row['id']))
    row['job_id'] = job_id
    update(store, row, 'quoted')


def claim(store, snap, job_id):
    row = task(store, snap['notesTaskId'])
    if row['state'] != 'quoted' or row['job_id'] != job_id:
        raise ValueError('本课任务已开始或预览已更新，请查看当前进度')
    update(store, row, 'running')


def adopted(store, key):
    update(store, task(store, key), 'ready')


def automatic_save(store, snap):
    if not snap.get('notesTaskId'):
        return bool(snap.get('automaticNotes'))
    row = store.db.execute('SELECT automatic FROM notes_tasks WHERE id=?', (snap['notesTaskId'],)).fetchone()
    return bool(row and row['automatic'])


def settle(store, key):
    row = task(store, key)
    if row['state'] == 'ready':
        return public(row)
    if not row['job_id']:
        return public(row)
    item = store.cloud_store.job(store, row['job_id'])
    if row['state'] == 'waiting_key' and item['status'] != 'completed':
        return public(row)
    if item['status'] == 'running':
        return public(row)
    if item['status'] == 'completed' and item['result']:
        if row['automatic'] or item['adopted']:
            try:
                store.cloud_store.adopt(store, item['id'])
                if item['adopted']:
                    with store.db:
                        adopted(store, key)
                    # Audio/page links are local side data; a missing or broken
                    # courseware page must not fail the note adoption.
                    try:
                        store.card_context.build(store, item['target'])
                    except Exception:
                        pass
            except Exception as error:
                with store.db:
                    update(store, row, 'outdated' if isinstance(error, ValueError) else 'saving', str(error))
                raise
        else:
            with store.db:
                update(store, row, 'draft')
    else:
        with store.db:
            update(store, row, 'interrupted' if item['status'] == 'unknown' else 'failed', item['error'])
    return public(task(store, key))


def block_incremental(store, lesson_id, records):
    """Compare the new edition with existing card blocks before retirement.

    Reuse is reported only when the top-level block hashes match. A card the
    person edited is never replaced; its manual blocks are counted as protected
    and a conflict record tells us new generated content exists for that topic.
    """
    existing = {}
    for row in store.rows('''SELECT b.*,m.topic_key FROM blocks b
        JOIN card_metadata m ON m.block_id=b.id WHERE b.lesson_id=?
        ORDER BY b.position,b.id''', (lesson_id,)):
        existing.setdefault(row['topic_key'], row)
    stats = dict(reusedBlocks=0, regeneratedBlocks=0, protectedManualCards=0,
                 protectedManualBlocks=0, manualBlockConflicts=[])
    for block, _key, _sources, content, _version, _reused in records:
        topic = block.get('key') if isinstance(block.get('key'), str) else ''
        new_hashes = store.card_blocks.content_top_hashes(content)
        old = existing.get(topic)
        if not old:
            stats['regeneratedBlocks'] += len(new_hashes)
            continue
        old_status = store.card_blocks.status(store, old['id'])
        owned = store.generated_blocks.owned(store, old['id'], old)
        if not owned:
            if old_status['manual']:
                stats['protectedManualCards'] += 1
                stats['protectedManualBlocks'] += old_status['manual']
                if len(stats['manualBlockConflicts']) < 20:
                    stats['manualBlockConflicts'].append(dict(
                        topicKey=topic, oldTitle=old['title'], newTitle=block.get('title', '')))
            stats['regeneratedBlocks'] += len(new_hashes)
            continue
        old_hashes = store.card_blocks.top_hashes(store, old['id'])
        reused = sum((Counter(old_hashes) & Counter(new_hashes)).values())
        stats['reusedBlocks'] += reused
        stats['regeneratedBlocks'] += len(new_hashes) - reused
    return stats


def save_cards(store, item, snap, result):
    """Part of the caller's transaction: no helper may commit the edition early."""
    if snap.get('automaticNotes') and snap.get('reductionVersion',0)>=1 and result.get('quality',{}).get('workflow')=='evidence_cards_v4':
        return store.unit_cards.save(store,item,snap,result)
    refs = {x['id']: x['version'] for x in snap['evidence']}
    existing = {}
    if snap.get('automaticNotes'):
        for row in store.rows('''SELECT b.*,m.topic_key FROM blocks b
            JOIN card_metadata m ON m.block_id=b.id WHERE b.lesson_id=?
            ORDER BY b.position,b.id''', (item['target'],)):
            existing.setdefault(row['topic_key'], row)
    records = []
    reused_ids = set()
    unchanged_ids = set()
    for block in result['blocks']:
        topic = block.get('key') if isinstance(block.get('key'), str) else ''
        old = existing.get(topic)
        reuse = bool(old and store.generated_blocks.owned(store, old['id'], old))
        key = old['id'] if reuse else uuid.uuid4().hex
        if reuse:
            reused_ids.add(key)
        sources = [{'segmentId': x, 'version': refs[x]} for x in dict.fromkeys(block['sourceIds'])]
        content = store.card_presentation.document(store,block,item['target'],enabled=snap.get('cardReadabilityVersion',0)>=1,rich=bool(snap.get('richCardVersion')))
        content, _ = store.card_blocks.prepare(content, key, sources, old['version'] if reuse else 1)
        unchanged = False
        if reuse:
            try:
                unchanged = (old['title'] == block['title'] and old['kind'] == block['kind']
                             and json.loads(old['content']) == content
                             and json.loads(old['sources'] or '[]') == sources)
            except (TypeError,ValueError):
                unchanged = False
        version = old['version'] if reuse and unchanged else old['version'] + 1 if reuse else 1
        if unchanged:
            unchanged_ids.add(key)
        records.append((block, key, sources, content, version, reuse))
    stats = block_incremental(store, item['target'], records) if snap.get('automaticNotes') else None
    if stats:
        stats['reusedCards'] = len(reused_ids)
    retired = []
    if snap.get('automaticNotes'):
        if store.db.execute("SELECT 1 FROM blocks WHERE lesson_id=? AND id NOT IN (SELECT id FROM deleted_records WHERE table_name='blocks') LIMIT 1",(item['target'],)).fetchone():
            store.features_store.create_version(store, item['target'], '自动生成新笔记前', commit=False)
        # Retirement must work across workflows: the cards being replaced may
        # have been written by the other route, so ownership comes from the
        # stored signature rather than the snapshot's own conventions.
        retired = store.generated_blocks.retire(store, item['target'], snap, exclude=reused_ids)
    position = store.db.execute('SELECT COALESCE(MAX(position),-1)+1 FROM blocks WHERE lesson_id=?', (item['target'],)).fetchone()[0]
    blocks = []
    appended = 0
    for index, (block, key, sources, content, version, reuse) in enumerate(records):
        if key in unchanged_ids:
            blocks.append(dict(id=key, version=version))
            continue
        if reuse:
            store.db.execute('UPDATE blocks SET title=?,kind=?,content=?,sources=?,version=?,source_stale=0,updated=? WHERE id=?',
                             (block['title'], block['kind'], json.dumps(content, ensure_ascii=False), json.dumps(sources), version, stamp(), key))
        else:
            store.db.execute('INSERT INTO blocks VALUES(?,?,?,?,?,?,?,1,0,?)',
                             (key, item['target'], block['title'], block['kind'], json.dumps(content, ensure_ascii=False), json.dumps(sources), position + appended, stamp()))
            appended += 1
        store.card_blocks.rebuild(store, key, content, version, sources, generated=True)
        store.generated_blocks.record(store, item['target'], item['id'], key, dict(title=block['title'], kind=block['kind'], content=content))
        if block.get('important'):
            store.db.execute('INSERT OR REPLACE INTO generated_flags VALUES(?,?,?,?)',
                             (key, int(block.get('important') or 0), str(block.get('importance_note') or '')[:3000], stamp()))
        store.note_times.generated(store, key, item)
        blocks.append(dict(id=key, version=version))
    store.card_store.generated(store, result['blocks'], blocks, retired, same_topics=bool(snap.get('refinement')))
    known = {b.get('id') for b in snap.get('blocks', [])}
    snap['blocks'] += [b for b in blocks if b['id'] not in known]
    if snap.get('automaticNotes'):
        snap['generatedBlockIds'] = [b['id'] for b in blocks]
        # Reused IDs can otherwise retain the previous edition's thumbnails
        # forever. The normal local prepare path rebuilds missing contexts.
        if any(b.get('checks') for b in result['blocks']):
            store.db.executemany('DELETE FROM card_context WHERE block_id=? AND manual=0',
                                 [(b['id'],) for b in blocks])
    store.db.execute('UPDATE cloud_jobs SET snapshot=? WHERE id=?', (json.dumps(snap, ensure_ascii=False), item['id']))
    return stats


def stage(store, key, number):
    task(store, key)
    if type(number) is not int or not 1 <= number <= 500:
        raise ValueError('生成阶段无效')
    row = store.db.execute('SELECT * FROM notes_receipts WHERE task_id=? AND stage=?', (key, number)).fetchone()
    return dict(state=row['state'], response=json.loads(row['response']) if row['response'] else None) if row else None


def public_cache_fingerprint(descriptor):
    """Bind public evidence to the exact request and one UTC calendar day."""
    if not isinstance(descriptor,dict) or type(descriptor.get('version')) is not int or descriptor['version'] not in {1,2,3}:return None
    query,urls,day=descriptor.get('query'),descriptor.get('urls'),descriptor.get('day')
    if not isinstance(query,str) or not isinstance(urls,list) or not all(isinstance(url,str) for url in urls):return None
    if urls!=sorted(set(urls)) or day!=datetime.now(timezone.utc).date().isoformat():return None
    payload=dict(version=descriptor['version'],kind='public-source',query=query,urls=urls,day=day)
    return hashlib.sha256(json.dumps(payload,ensure_ascii=False,separators=(',',':')).encode('utf8')).hexdigest()


def evidence_url(value):
    try:
        url=urlsplit(value)
        return url.scheme in {'https','http'} and bool(url.hostname) and not url.username and not url.password
    except (ValueError,TypeError,AttributeError):return False


def complete_fact_array(raw):
    """Only reuse an existing complete units array before an unused tail."""
    if not isinstance(raw,str):return False
    match=re.match(r'^\s*\{\s*"units"\s*:\s*',raw)
    if not match:return False
    try:units,_=json.JSONDecoder().raw_decode(raw[match.end():])
    except (ValueError,TypeError):return False
    return isinstance(units,list) and bool(units) and len({u.get('key') for u in units if isinstance(u,dict)})==len(units) and all(isinstance(u,dict) and isinstance(u.get('key'),str) and isinstance(u.get('facts'),list) and isinstance(u.get('visualSourceIds'),list) for u in units)


def reusable_response(response):
    """Reuse only a completed answer, never an uncertain or failed request.

    Public reads have their own request identity. Native search returns prose,
    so its actual search metadata replaces the ordinary JSON-object check.
    The original receipt, including its billed counters, stays untouched.
    """
    if not isinstance(response,dict) or response.get('_optionalFailure') or response.get('outputIncomplete') or response.get('notSubmitted'):return False
    try:
        choice=response['choices'][0]
        raw=choice['message']['content']
        if not isinstance(raw,str) or not raw.strip():return False
        if choice.get('finish_reason')!='stop':
            usage=response.get('usage') or {}
            return choice.get('finish_reason')=='length' and all(type(usage.get(k)) is int and usage[k]>=0 for k in ('prompt_tokens','completion_tokens')) and complete_fact_array(raw)
        try:content=json.loads(raw)
        except ValueError:content=None
        if isinstance(content,dict) and content.get('outputIncomplete'):return False
        if response.get('localStage'):
            fingerprint=public_cache_fingerprint(response.get('_publicCache'))
            pages=content.get('pages') if isinstance(content,dict) else None
            return bool(fingerprint and fingerprint==response.get('_requestFingerprint') and isinstance(pages,list) and pages
                and all(isinstance(page,dict) and evidence_url(page.get('url')) and isinstance(page.get('text'),str) and page['text'].strip() for page in pages))
        if response.get('_nativeSearchCacheVersion'):
            sources=response.get('verificationSources')
            return response['_nativeSearchCacheVersion']==1 and response.get('searchPerformed') is True and isinstance(sources,list) and all(isinstance(source,dict) and evidence_url(source.get('url')) for source in sources)
        return isinstance(content,dict) and bool(content)
    except (KeyError,TypeError,IndexError,AttributeError):return False


def cache_stage(store, row, number, response):
    fingerprint=response.get('_requestFingerprint')
    if isinstance(fingerprint,str) and len(fingerprint)==64 and reusable_response(response):
        store.db.execute('INSERT OR REPLACE INTO notes_stage_cache VALUES(?,?,?,?,?)',(fingerprint,row['lesson_id'],row['id'],number,stamp()))


def settle_optional_receipts(store, key):
    """An interrupted optional verification is never automatically resubmitted.

    Keep its unknown charge and continue the saved lesson with a local doubt.
    Ordinary generation requests retain their existing interruption guard.
    """
    for row in store.rows("SELECT stage,response FROM notes_receipts WHERE task_id=? AND state='dispatching'",(key,)):
        marker=json.loads(row['response'] or '{}')
        if marker.get('optionalVerification') is not True:continue
        response=dict(_optionalFailure='previous_optional_response_unknown',choices=[dict(finish_reason='stop',message=dict(content='{}'))])
        # Keep the request identity so the caller can replay this explicit
        # unknown outcome, without mistaking it for a changed request or a hit.
        if isinstance(marker.get('fingerprint'),str) and len(marker['fingerprint'])==64:
            response['_requestFingerprint']=marker['fingerprint']
        with store.db:store.db.execute("UPDATE notes_receipts SET state='received',response=? WHERE task_id=? AND stage=?",(json.dumps(response),key,row['stage']))


def resume(store, key):
    row = task(store, key)
    settle_optional_receipts(store, key)
    if frozen_snapshot(store, key).get('legacyNotesRecovery'):
        raise ValueError('旧版请求没有逐阶段回执，结果尚未确定，不会自动重发')
    if store.db.execute("SELECT 1 FROM notes_receipts WHERE task_id=? AND state='dispatching'", (key,)).fetchone():
        raise ValueError('上次已发送请求的结果尚未确定；已保留成果，不会自动重发')
    if not row['job_id']:
        raise ValueError('此任务尚未准备好模型请求')
    item = store.cloud_store.job(store, row['job_id'])
    if item['status'] not in {'quoted', 'unknown', 'failed', 'paused'}:
        raise ValueError('本课任务不需要恢复执行')
    with store.db:
        store.db.execute("UPDATE cloud_jobs SET status='running',error=NULL WHERE id=?", (item['id'],))
        update(store, row, 'running')
    return dict(store.cloud_store.job(store, item['id']))


def migrate_unfinished(store, excluded_lessons, excluded_jobs):
    """Carry old unfinished pointers forward; never infer that an old send was safe."""
    for old in store.rows("SELECT * FROM lesson_notes_pipeline WHERE state IN ('running','finish_notes','interrupted') AND lesson_id NOT IN (SELECT id FROM deleted_records WHERE table_name='lessons')"):
        if old['lesson_id'] in excluded_lessons or old['job_id'] in excluded_jobs:
            continue
        if store.db.execute('SELECT 1 FROM notes_tasks WHERE lesson_id=?', (old['lesson_id'],)).fetchone():
            continue
        if not old['job_id']:
            continue
        item = store.cloud_store.job(store, old['job_id'])
        if item['action'] != 'notes' or item['target'] != old['lesson_id']:
            continue
        snap = json.loads(item['snapshot'])
        if not snap.get('automaticNotes'):
            continue
        key, now = uuid.uuid4().hex, stamp()
        snap.update(notesTaskId=key, legacyNotesRecovery=True)
        received = item['status'] == 'completed' and bool(item['result'])
        state = 'saving' if received else 'interrupted'
        error = None if received else '旧版请求结果尚未确定，已有成果保留；点击继续生成会发起新任务，可能产生费用'
        with store.db:
            store.db.execute('INSERT INTO notes_tasks VALUES(?,?,?,?,?,?,?,?,?,?,?)',
                             (key, old['lesson_id'], 'automatic', state, 1, json.dumps(snap, ensure_ascii=False), old['fingerprint'], item['id'], error, now, now))
            store.db.execute('UPDATE cloud_jobs SET snapshot=? WHERE id=?', (json.dumps(snap, ensure_ascii=False), item['id']))
            update(store, task(store, key), state, error)


def recover(store, p):
    excluded_lessons, excluded_jobs = set(p.get('skipLessonIds', [])), set(p.get('skipJobIds', []))
    migrate_unfinished(store, excluded_lessons, excluded_jobs)
    resumable = []
    for row in store.rows("SELECT * FROM notes_tasks WHERE state IN ('preparing','quoted','running','saving','waiting_key') ORDER BY created"):
        if row['lesson_id'] in excluded_lessons or row['job_id'] in excluded_jobs or row['id'] in p.get('skipTaskIds', []):
            continue
        try:
            store.exists('lessons', row['lesson_id'])
            settle_optional_receipts(store, row['id'])
            if not row['job_id']:
                resumable.append(public(row))
                continue
            item = store.cloud_store.job(store, row['job_id'])
            if item['status'] == 'completed' and item['result']:
                settle(store, row['id'])
            elif store.db.execute("SELECT 1 FROM notes_receipts WHERE task_id=? AND state='dispatching'", (row['id'],)).fetchone():
                with store.db:
                    update(store, row, 'interrupted', '上次已发送请求的结果尚未确定，已保留已有成果；再次生成可能产生费用')
            elif row['state'] == 'quoted' and not row['automatic']:
                continue
            else:
                resumable.append(public(row))
        except Exception as error:
            # The complete cloud result remains recoverable even if local saving fails.
            with store.db:
                update(store, row, 'outdated' if isinstance(error, ValueError) else 'saving', str(error))
    for row in store.rows("SELECT * FROM notes_tasks WHERE state IN ('interrupted','failed') ORDER BY created DESC,rowid DESC"):
        if row['lesson_id'] in excluded_lessons or row['job_id'] in excluded_jobs or row['id'] in p.get('skipTaskIds',[]):continue
        try:
            retry=auto_retry(store,row['id'])
            if retry:resumable.append(retry)
        except ValueError:pass
    return resumable


def next_task(store, lesson_id=None):
    lessons = store.rows("SELECT id FROM lessons WHERE id NOT IN (SELECT id FROM deleted_records WHERE table_name='lessons') ORDER BY created,id")
    for lesson in lessons:
        key = lesson['id']
        if lesson_id and lesson_id != key:
            continue
        active = store.db.execute("SELECT * FROM notes_tasks WHERE lesson_id=? ORDER BY created DESC,rowid DESC LIMIT 1", (key,)).fetchone()
        if active and active['state'] in ACTIVE:
            if active['state'] == 'waiting' and all_ready(store, key):
                return request_task(store, dict(lessonId=key, trigger='automatic'))
            continue
        if not store.pipeline_store.listing(store, key) or not all_ready(store, key):
            continue
        materials=store.lesson(key)['materials']
        has_lecture=any(m['materialRole']['role']=='lecture' and any(s['reviewed'] and s['text'].strip() for s in m['segments']) for m in materials)
        has_courseware=any(m['materialRole'].get('contentAuthority')=='courseware' and any(s['reviewed'] and s['text'].strip() for s in m['segments']) for m in materials)
        if not has_lecture and not (store.lesson_mode(key)=='courseware' and has_courseware):
            continue
        fingerprint = store.pipeline_store.notes_fingerprint(store, key)
        if active:
            if active['state'] in {'failed','interrupted','outdated'} or active['fingerprint'] == fingerprint:
                continue
        else:
            legacy = store.db.execute('SELECT * FROM lesson_notes_pipeline WHERE lesson_id=?', (key,)).fetchone()
            if legacy and (legacy['state'] in {'running','failed','interrupted','blocked','finish_notes'} or legacy['fingerprint'] == fingerprint):
                continue
            if not legacy and store.lesson(key)['blocks']:
                continue
        return request_task(store, dict(lessonId=key, trigger='automatic'))
    return None


def lesson_state(store, lesson_id):
    row = store.db.execute('SELECT * FROM notes_tasks WHERE lesson_id=? ORDER BY created DESC,rowid DESC LIMIT 1', (lesson_id,)).fetchone()
    if not row:
        legacy = store.db.execute('SELECT * FROM lesson_notes_pipeline WHERE lesson_id=?', (lesson_id,)).fetchone()
        return dict(legacy) if legacy else None
    result = public(dict(row))
    result['state'] = visible_state(row)
    if row['job_id'] and result['state']=='ready':
        saved=store.db.execute('SELECT result,snapshot FROM cloud_jobs WHERE id=?',(row['job_id'],)).fetchone()
        content=json.loads(saved['result'] or '{}') if saved else {}
        quality=content.get('quality',{});verification=content.get('professionalVerification') or quality.get('evidenceReport') or {}
        if quality.get('workflow') == 'study_notes_v1':
            result['qualityWarnings'] = [w for w in content.get('warnings') or [] if isinstance(w, str) and w.strip()]
        result['qualityPending']=bool(result.get('qualityWarnings') or quality.get('outputIncomplete') or verification.get('partial') or verification.get('remaining'))
        result['unresolvedDoubts']=verification.get('remaining',0)
        usability=quality.get('usability') or {}
        if usability.get('version')==1:
            result['notesMode']='standard'
            result['sourceBackup']=bool(usability.get('sourceBackup'))
            snap=json.loads(saved['snapshot'] or '{}')
            mapping={b.get('key'):key for b,key in zip(content.get('blocks',[]),snap.get('generatedBlockIds',[]))}
            result['reviewNotices']=[dict(item,blockId=mapping.get(item.get('cardKey'))) for item in usability.get('issues',[])]
    return result


def auto_retry(store,key):
    """A bounded new attempt; never relabel an uncertain old charge as zero."""
    row=task(store,key);config=store.setting('provider_config') or {}
    latest=store.db.execute('SELECT id FROM notes_tasks WHERE lesson_id=? ORDER BY created DESC,rowid DESC LIMIT 1',(row['lesson_id'],)).fetchone()
    if not latest or latest['id']!=key:return None
    if not row['automatic'] or row['state'] not in {'interrupted','failed'} or not row['job_id'] or config.get('automaticNotes') is False or config.get('automaticText') is False:return None
    old=store.cloud_store.job(store,row['job_id']);usage=json.loads(old['usage'] or '{}')
    if not usage.get('transientFailure') or old['status'] not in {'unknown','failed'}:return None
    snap=json.loads(row['snapshot']);attempt=snap.get('automaticRetry',{}).get('attempt',0)+1
    if attempt>2 or row['fingerprint']!=store.pipeline_store.notes_fingerprint(store,row['lesson_id']):return None
    if store.db.execute("SELECT 1 FROM notes_tasks WHERE lesson_id=? AND state IN ('waiting','waiting_key','preparing','quoted','running','saving','draft')",(row['lesson_id'],)).fetchone():return None
    if store.db.execute("SELECT 1 FROM notes_tasks WHERE json_extract(snapshot,'$.automaticRetry.previousTaskId')=?",(key,)).fetchone():return None
    params=dict(lessonId=row['lesson_id'],trigger='automatic')
    base=snap.get('refineJobId') or (snap.get('replaceJobId') if snap.get('refinement') else None)
    if base:params['refineJobId']=base
    if snap.get('verifiedDoubts'):params['verifiedDoubts']=snap['verifiedDoubts']
    new=request_task(store,params)
    next_snap=frozen_snapshot(store,new['id']);next_snap['automaticRetry']=dict(attempt=attempt,maximum=2,previousTaskId=key,previousJobId=old['id'],previousChargeUnknown=old['cost'] is None)
    with store.db:store.db.execute('UPDATE notes_tasks SET snapshot=? WHERE id=?',(json.dumps(next_snap,ensure_ascii=False),new['id']))
    return public(task(store,new['id']))


def dispatch(store, method, p):
    if method == 'notes.auto_retry':
        return auto_retry(store,p['taskId'])
    if method == 'notes.request':
        return request_task(store, p)
    if method == 'notes.confirm':
        row = task(store, p['taskId'])
        if row['state'] in {'preparing', 'quoted'}:
            with store.db: store.db.execute('UPDATE notes_tasks SET automatic=1,updated=? WHERE id=?',(stamp(),row['id']))
        return public(task(store, row['id']))
    if method == 'notes.task':
        return public(task(store, p['taskId']))
    if method == 'notes.settle':
        return settle(store, p['taskId'])
    if method == 'notes.next':
        return next_task(store, p.get('lessonId'))
    if method == 'notes.state':
        return lesson_state(store, p['lessonId'])
    if method == 'notes.recover':
        return recover(store, p)
    if method == 'notes.resume':
        return resume(store, p['taskId'])
    if method == 'notes.await_key':
        row = task(store, p['taskId'])
        with store.db:
            update(store, row, 'waiting_key', '请在设置中保存百炼密钥，已有结果已保留；保存后继续本轮生成')
        return public(task(store, row['id']))
    if method == 'notes.fail':
        row = task(store, p['taskId'])
        with store.db:
            if row['state'] != 'ready':
                update(store, row, 'preparing' if p.get('retryable') and not row['job_id'] else 'failed', str(p.get('error') or '本课生成未完成，已有资料保留'))
        return public(task(store, row['id']))
    if method == 'notes.stage_read':
        return stage(store, p['taskId'], p['stage'])
    if method == 'notes.stage_list':
        task(store,p['taskId'])
        return [dict(stage=r['stage'],state=r['state'],response=json.loads(r['response']) if r['response'] else None)
                for r in store.rows('SELECT stage,state,response FROM notes_receipts WHERE task_id=? ORDER BY stage',(p['taskId'],))]
    if method == 'notes.stage_find':
        row=task(store,p['taskId']);fingerprint=p.get('fingerprint','')
        if len(fingerprint)!=64:return None
        cached=store.db.execute('SELECT c.task_id,c.stage,t.job_id FROM notes_stage_cache c JOIN notes_tasks t ON t.id=c.task_id WHERE c.fingerprint=? AND c.lesson_id=?',(fingerprint,row['lesson_id'])).fetchone()
        if not cached:
            # Older versions did not index complete required arrays when an
            # unrelated echoed tail hit the output limit. Retain the original
            # length marker and usage; only reuse an exactly matching request.
            candidates=store.rows("SELECT r.task_id,r.stage,t.job_id FROM notes_receipts r JOIN notes_tasks t ON t.id=r.task_id WHERE t.lesson_id=? AND r.state='received' AND json_extract(r.response,'$._requestFingerprint')=? ORDER BY r.created DESC",(row['lesson_id'],fingerprint))
            cached=next((c for c in candidates if reusable_response(stage(store,c['task_id'],c['stage'])['response'])),None)
        if not cached:return None
        receipt=stage(store,cached['task_id'],cached['stage'])
        if not receipt or receipt['state']!='received':return None
        response=receipt['response']
        if response.get('_requestFingerprint')!=fingerprint or not reusable_response(response):return None
        response['_reusedFromJobId']=cached['job_id'];return dict(state='received',response=response)
    if method == 'notes.stage_cached':
        row=task(store,p['taskId']);cached=dispatch(store,'notes.stage_find',p)
        if row['state']!='running' or not cached or stage(store,row['id'],p['stage']):raise ValueError('无法复用本课阶段结果')
        with store.db:store.db.execute("INSERT INTO notes_receipts VALUES(?,?,'received',?,?)",(row['id'],p['stage'],json.dumps(cached['response'],ensure_ascii=False),stamp()))
        return True
    if method == 'notes.stage_local':
        row = task(store, p['taskId'])
        previous = stage(store, row['id'], p['stage'])
        if previous:
            if previous['state']=='received':return True
            raise ValueError('该阶段已有收费请求，不能写入网页读取结果')
        if row['state'] != 'running' or p.get('response',{}).get('localStage') is not True:
            raise ValueError('本课任务没有本地证据读取权限')
        value=json.dumps(p['response'],ensure_ascii=False)
        if len(value)>300000:raise ValueError('网页证据过大')
        with store.db:
            store.db.execute("INSERT INTO notes_receipts VALUES(?,?,'received',?,?)",(row['id'],p['stage'],value,stamp()))
            cache_stage(store,row,p['stage'],p['response'])
        return True
    if method == 'notes.stage_start':
        row = task(store, p['taskId'])
        previous = stage(store, row['id'], p['stage'])
        if previous:
            raise ValueError('该阶段已有请求记录，不能重复发送')
        if row['state'] != 'running':
            raise ValueError('本课任务没有执行权限')
        with store.db:
            metadata=dict(optionalVerification=True) if p.get('optionalVerification') is True else {}
            if len(p.get('fingerprint',''))==64:metadata['fingerprint']=p['fingerprint']
            details=p.get('metadata')
            if isinstance(details,dict) and len(json.dumps(details))<=10000:metadata['_stage']=details
            marker=json.dumps(metadata) if metadata else None
            store.db.execute("INSERT INTO notes_receipts VALUES(?,?,'dispatching',?,?)", (row['id'], p['stage'], marker, stamp()))
        return True
    if method == 'notes.stage_received':
        row = task(store, p['taskId'])
        previous = stage(store, row['id'], p['stage'])
        if not previous:
            raise ValueError('该阶段尚未发送')
        if previous['state'] == 'received':
            return True
        response=p['response'];fingerprint=(previous.get('response') or {}).get('fingerprint')
        if fingerprint:response={**response,'_requestFingerprint':fingerprint}
        metadata=(previous.get('response') or {}).get('_stage')
        if metadata:response={**response,'_stage':metadata}
        value = json.dumps(response, ensure_ascii=False)
        if len(value) > 8000000:
            raise ValueError('阶段回复过大')
        # Receipts must survive a changed/deleted source; validity is checked at adoption.
        with store.db:
            store.db.execute("UPDATE notes_receipts SET state='received',response=? WHERE task_id=? AND stage=?", (value, row['id'], p['stage']))
            if fingerprint:cache_stage(store,row,p['stage'],response)
        return True
    raise ValueError('不支持的本课生成操作')
