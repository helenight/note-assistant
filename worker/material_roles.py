"""Material purpose is independent of the file's extraction format."""
import hashlib
import json
import re
import sqlite3
import uuid
from contextlib import closing
from pathlib import Path


REFERENCE_NAME = re.compile(r'教材|教科书|课本|课件|讲义|参考|笔记|textbook|handout|slides?|ppt|lecture[\s_-]*notes', re.I)
LECTURE_NAME = re.compile(r'转写|转录|课堂|讲课|录音|分享原文|分享文本|语音|transcri(?:pt|ption)|\blecture\b|\basr\b', re.I)
SPOKEN = ('同学们', '今天我们', '这节课', '上节课', '上一节课', '大家看', '我们来看', '接下来我们', '对不对', '你们看')
COURSEWARE_NAME = re.compile(r'课件|幻灯|slides?|ppt', re.I)
TEXTBOOK_NAME = re.compile(r'^(?:第[一二三四五六七八九十百\d]+章|教材|教科书|课本)|textbook', re.I)
REFERENCE_ONLY_NAME = re.compile(r'教材|教科书|课本|参考|补充|论文|文献|笔记|textbook|article|paper|notes', re.I)
CHOICES = {'auto', 'lecture', 'courseware', 'textbook', 'reference', 'ignore'}
USE_KEYS = ('scope', 'order', 'terms', 'figures', 'tables', 'examples', 'exercises', 'enrichment')
DEFAULT_USE = {
    'lecture': dict(scope=True, order=True, terms=False, figures=False, tables=False, examples=False, exercises=False, enrichment=False),
    'textbook': dict(scope=False, order=True, terms=True, figures=False, tables=False, examples=False, exercises=False, enrichment=False),
    'courseware': dict(scope=False, order=False, terms=True, figures=True, tables=True, examples=False, exercises=False, enrichment=False),
    'reference': dict(scope=False, order=False, terms=True, figures=False, tables=False, examples=False, exercises=False, enrichment=False),
    'ignore': dict(scope=False, order=False, terms=False, figures=False, tables=False, examples=False, exercises=False, enrichment=False),
}
DEFAULT_SCOPE = {
    'lecture': dict(mode='whole', pages=[], chapters=[], topicKeys=[], excludedPages=[]),
    'textbook': dict(mode='whole', pages=[], chapters=[], topicKeys=[], excludedPages=[]),
    'courseware': dict(mode='topic-linked', pages=[], chapters=[], topicKeys=[], excludedPages=[]),
    'reference': dict(mode='whole', pages=[], chapters=[], topicKeys=[], excludedPages=[]),
    'ignore': dict(mode='whole', pages=[], chapters=[], topicKeys=[], excludedPages=[]),
}


def display_role(role, authority, choice):
    if choice == 'ignore' or role == 'ignore': return 'ignore'
    if authority == 'textbook': return 'textbook'
    if authority == 'courseware': return 'courseware'
    if role == 'lecture': return 'lecture'
    return 'reference'


def parse_pages(values):
    result = []
    for value in values if isinstance(values, (list, tuple)) else []:
        if isinstance(value, bool): raise ValueError('页码范围应为正整数')
        if isinstance(value, int):
            number = value
        else:
            text = str(value).strip()
            if not text: continue
            if '-' in text:
                left, right = text.split('-', 1)
                if not left.strip().isdigit() or not right.strip().isdigit():
                    raise ValueError('页码范围应为“1-5,8”这样的正整数')
                start, end = int(left), int(right)
                if start < 1 or end < start or end - start > 2000: raise ValueError('页码范围无效')
                result.extend(range(start, end + 1))
                continue
            if not text.isdigit(): raise ValueError('页码范围应为正整数')
            number = int(text)
        if number < 1: raise ValueError('页码应从 1 开始')
        result.append(number)
    return sorted(set(result))[:2000]


def usage_defaults(role):
    return dict(DEFAULT_USE.get(role, DEFAULT_USE['reference'])), dict(DEFAULT_SCOPE.get(role, DEFAULT_SCOPE['reference']))


def usage_record(store, material_id, role):
    use, scope = usage_defaults(role)
    row = store.db.execute('SELECT * FROM material_usage WHERE material_id=?', (material_id,)).fetchone()
    if not row:
        return use, scope, False, None, ''
    try:
        stored = json.loads(row['use_json'] or '{}')
        if isinstance(stored, dict):
            for key in USE_KEYS:
                if isinstance(stored.get(key), bool): use[key] = stored[key]
    except (TypeError, ValueError):
        pass
    try:
        stored_scope = json.loads(row['scope_json'] or '{}')
        if isinstance(stored_scope, dict):
            if stored_scope.get('mode') in {'whole', 'pages', 'chapters', 'topic-linked'}:
                scope['mode'] = stored_scope['mode']
            for key in ('pages', 'chapters', 'topicKeys', 'excludedPages'):
                if isinstance(stored_scope.get(key), list):
                    scope[key] = stored_scope[key]
    except (TypeError, ValueError):
        pass
    return use, scope, bool(row['primary_flag']), row['duplicate_of'], row['note'] or ''


def slide_pdf(store, material):
    """Recognize common exported slide layouts locally, independent of names."""
    if material['kind']!='pdf' or REFERENCE_ONLY_NAME.search(Path(material['name']).stem):return False
    cache=getattr(store,'_slide_pdf_layout',None)
    if cache is None:cache={};store._slide_pdf_layout=cache
    key=(material['id'],material.get('hash'),material.get('path'))
    if key in cache:return cache[key]
    result=False
    try:
        import pypdfium2 as pdfium
        with pdfium.PdfDocument(store.asset(material['id'])['path']) as doc:
            if len(doc)>=3:
                sizes=[];counts=[]
                for i in sorted({0,1,2,len(doc)//2,len(doc)-1}):
                    page=doc[i];layer=page.get_textpage()
                    try:sizes.append(page.get_size());counts.append(len(layer.get_text_bounded().strip()))
                    finally:layer.close();page.close()
                result=all(h>0 and (abs(w/h-16/9)<.06 or abs(w/h-4/3)<.04) for w,h in sizes) and max(counts)<=1200
    except Exception:pass
    cache[key]=result;return result


def content_authority(material, choice, role):
    if choice == 'ignore' or role == 'ignore':return 'ignore'
    if choice == 'textbook' or role == 'textbook':return 'textbook'
    if choice == 'courseware':return 'courseware'
    if role == 'lecture':return 'lecture'
    if choice == 'reference':return 'reference'
    # Auto never promotes a document to textbook or courseware. The user
    # chooses those two roles explicitly; anything else stays reference.
    return 'reference'


def initialize(store):
    existing = store.db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='material_roles'").fetchone()
    if not existing and store.db.execute('SELECT 1 FROM materials LIMIT 1').fetchone():
        directory = store.root / 'backups'
        directory.mkdir(exist_ok=True)
        with closing(sqlite3.connect(directory / ('before-material-roles-' + uuid.uuid4().hex + '.sqlite3'))) as backup:
            store.db.backup(backup)
    store.db.execute('''CREATE TABLE IF NOT EXISTS material_roles(
      material_id TEXT PRIMARY KEY REFERENCES materials(id),choice TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,scope_version INTEGER NOT NULL DEFAULT 0)''')
    if 'scope_version' not in {row[1] for row in store.db.execute('PRAGMA table_info(material_roles)')}:
        store.db.execute('ALTER TABLE material_roles ADD COLUMN scope_version INTEGER NOT NULL DEFAULT 0')
    store.db.execute('''CREATE TABLE IF NOT EXISTS material_usage(
      material_id TEXT PRIMARY KEY REFERENCES materials(id),
      use_json TEXT NOT NULL DEFAULT '{}',scope_json TEXT NOT NULL DEFAULT '{}',
      primary_flag INTEGER NOT NULL DEFAULT 0,duplicate_of TEXT,note TEXT NOT NULL DEFAULT '')''')
    store.db.execute('PRAGMA user_version=4')
    store.db.commit()


def purpose(store, material):
    row = store.db.execute('SELECT * FROM material_roles WHERE material_id=?', (material['id'],)).fetchone()
    choice, version = (row['choice'], row['version']) if row else ('auto', 0)
    scope_version = row['scope_version'] if row else 0
    def found(role, basis, reason):
        authority=content_authority(material,choice,role)
        shown=display_role(role,authority,choice)
        use,scope,primary,duplicate,note=usage_record(store,material['id'],shown)
        return dict(role=role, contentAuthority=authority, displayRole=shown, choice=choice, version=version, scopeVersion=scope_version, basis=basis, reason=reason,
                    use=use, scope=scope, primary=primary, duplicateOf=duplicate, note=note)
    if choice == 'ignore':
        return found('ignore', 'manual', '按你的设置，这份资料不参与生成')
    if choice != 'auto':
        return found('reference' if choice=='courseware' else choice, 'manual', '按你设置的资料用途使用')
    if material['kind'] == 'audio':
        return found('lecture', 'recording', '本课录音及其转写')
    name = Path(material['name']).stem
    # Textbook and courseware are explicit choices. Auto must not guess either
    # from a chapter number or a slide filename; otherwise the user loses
    # control over which document supplies structure or page details.
    # Explicit reference clues take priority over an old, possibly guessed audio link.
    if REFERENCE_NAME.search(name):
        authority=content_authority(material,choice,'reference')
        return found('reference', 'name', '本课正式课件：对应主题的文字和图表可进入笔记，无须逐字口播' if authority=='courseware' else '名称包含教材或参考资料线索')
    if LECTURE_NAME.search(name):
        return found('lecture', 'name', '名称包含课堂讲授或录音转写线索')
    if store.db.execute("SELECT 1 FROM material_audio a JOIN materials m ON m.id=a.audio_id WHERE a.material_id=? AND m.id NOT IN (SELECT id FROM deleted_records WHERE table_name='materials')", (material['id'],)).fetchone():
        return found('lecture', 'recording', '已与本课录音关联')
    if 'segments' in material:
        spans=material['segments']
        sample_spans=spans[:3]+spans[len(spans)//2:len(spans)//2+2]+spans[-2:]
    else:
        params=(material['id'],)
        count=store.db.execute('SELECT COUNT(*) FROM segments WHERE material_id=? AND active=1',params).fetchone()[0]
        sample_spans=store.rows('SELECT SUBSTR(original,1,1500) AS original FROM segments WHERE material_id=? AND active=1 ORDER BY position,id LIMIT 3',params)
        sample_spans+=store.rows('SELECT SUBSTR(original,1,1500) AS original FROM segments WHERE material_id=? AND active=1 ORDER BY position,id LIMIT 2 OFFSET ?',params+(count//2,))
        sample_spans+=store.rows('SELECT SUBSTR(original,1,1500) AS original FROM segments WHERE material_id=? AND active=1 ORDER BY position DESC,id DESC LIMIT 2',params)
    # Read immutable extraction, not AI-normalized text whose spoken cues may be removed.
    sample = '\n'.join(s['original'][:1500] for s in sample_spans)[:12000]
    if sum(cue in sample for cue in SPOKEN) >= 2:
        return found('lecture', 'content', '原文包含多处课堂讲授和师生交流线索')
    if store.db.execute("SELECT 1 FROM segment_times t JOIN segments s ON s.id=t.segment_id WHERE s.material_id=? AND s.active=1 AND t.origin='字幕时间戳'", (material['id'],)).fetchone():
        return found('lecture', 'content', '原文包含分段转写时间戳')
    if material['kind'] in {'pdf', 'slides', 'image'}:
        return found('reference', 'document', '文档、课件或照片默认用于核对课堂内容，可按实际用途调整')
    if re.search(r'本章小结|本节小结|学习目标|思考题|习题|参考文献|目录', sample):
        return found('reference', 'content', '原文包含教材或学习参考资料结构')
    return found('reference', 'uncertain', '没有明确课堂转写线索，暂作参考，避免扩大讲授范围；若实际是转写，可在此调整用途')


def snapshot_valid(store, snapshot):
    if snapshot.get('action') not in {'notes','assignments','focus'}:
        return
    purposes={}
    for evidence in snapshot.get('evidence', []) + snapshot.get('referenceEvidence', []):
        if evidence.get('coursewareOnly') or evidence.get('skeleton'): continue
        span = store.exists('segments', evidence['id'])
        if span['material_id'] not in purposes:
            material = store.exists('materials', span['material_id'])
            purposes[material['id']]=purpose(store, material)
        current=purposes[span['material_id']]
        inferred_upgrade=(evidence.get('contentAuthority')=='reference' and current['contentAuthority']=='courseware' and current['choice']=='auto' and current['basis']=='slide-layout')
        if ((evidence.get('role') and evidence['role'] != current['role'])
                or ('contentAuthority' in evidence and evidence['contentAuthority'] != current['contentAuthority'] and not inferred_upgrade)
                or ('roleVersion' in evidence and evidence['roleVersion'] != current['scopeVersion'])):
            raise ValueError('本轮资料用途已变化，旧结果与用量保留；请按当前课堂来源重新生成')


def fingerprint(store, lesson_id, segments):
    roles = []
    for material in store.rows("SELECT * FROM materials WHERE lesson_id=? AND id NOT IN (SELECT id FROM deleted_records WHERE table_name='materials') ORDER BY id", (lesson_id,)):
        current=purpose(store,material)
        # scopeVersion changes when an explicit authority choice changes. Keep
        # the existing encoding so an app upgrade alone cannot queue paid work.
        roles.append((material['id'],current['role'],current['scopeVersion']))
    return hashlib.sha256(json.dumps(dict(segments=segments, roles=roles), ensure_ascii=False, sort_keys=True).encode()).hexdigest()


def migrate_fingerprints(store):
    if store.db.execute("SELECT 1 FROM settings WHERE key='material_roles_v0312'").fetchone():
        return
    # Updating fingerprint representation must not itself schedule paid generation.
    with store.db:
        for lesson in store.rows("SELECT id FROM lessons WHERE id NOT IN (SELECT id FROM deleted_records WHERE table_name='lessons')"):
            key = lesson['id']
            segments = store.pipeline_store.notes_segments(store, key)
            old = hashlib.sha256(json.dumps(segments, ensure_ascii=False, sort_keys=True).encode()).hexdigest()
            current = fingerprint(store, key, segments)
            store.db.execute('UPDATE lesson_notes_pipeline SET fingerprint=? WHERE lesson_id=? AND fingerprint=?', (current, key, old))
            store.db.execute('UPDATE notes_tasks SET fingerprint=? WHERE lesson_id=? AND fingerprint=?', (current, key, old))
        for job in store.rows("SELECT target,snapshot FROM cloud_jobs WHERE action='notes' AND adopted=1"):
            snap=json.loads(job['snapshot'])
            mismatched=False
            for evidence in snap.get('evidence', []):
                span=store.db.execute('SELECT material_id FROM segments WHERE id=?', (evidence['id'],)).fetchone()
                material=store.db.execute('SELECT * FROM materials WHERE id=?', (span['material_id'],)).fetchone() if span else None
                if material and evidence.get('role') and evidence['role']!=purpose(store,dict(material))['role']:
                    mismatched=True
                    break
            if mismatched:
                for block_id in snap.get('generatedBlockIds', []):
                    store.db.execute('UPDATE blocks SET source_stale=1 WHERE id=? AND lesson_id=?', (block_id,job['target']))
        store.db.execute("INSERT OR REPLACE INTO settings VALUES('material_roles_v0312','true')")


def assign(store, p):
    material = store.exists('materials', p['materialId'])
    current = purpose(store, material)
    choice = p.get('role', current['choice'])
    if choice not in CHOICES:
        raise ValueError('资料用途应为自动判断、课堂转写、教材、正式课件、参考资料或不使用')
    if p.get('expectedVersion') != current['version']:
        raise ValueError('资料用途已变化，请刷新后再调整')
    base_role = current['role'] if choice == 'auto' else 'reference' if choice == 'courseware' else choice
    authority = content_authority(material, choice, base_role)
    shown = display_role(base_role, authority, choice)
    default_use, default_scope = usage_defaults(shown)
    use = dict(default_use if choice != current['choice'] else current['use'])
    scope = dict(default_scope if choice != current['choice'] else current['scope'])
    if 'use' in p:
        raw = p.get('use')
        if not isinstance(raw, dict): raise ValueError('资料使用方式格式不正确')
        unknown = set(raw) - set(USE_KEYS)
        if unknown: raise ValueError('未知的资料使用方式：' + '、'.join(sorted(unknown)))
        for key in USE_KEYS:
            if key in raw:
                if not isinstance(raw[key], bool): raise ValueError('资料使用方式应为是/否')
                use[key] = raw[key]
    if 'scope' in p:
        raw = p.get('scope')
        if not isinstance(raw, dict): raise ValueError('资料使用范围格式不正确')
        mode = raw.get('mode', scope.get('mode', 'whole'))
        if mode not in {'whole', 'pages', 'chapters', 'topic-linked'}:
            raise ValueError('资料使用范围应为整份、页码、章节或仅关联主题')
        scope['mode'] = mode
        pages = raw.get('pages', scope.get('pages', []))
        if isinstance(pages, str): pages = parse_pages(pages.replace('，', ',').split(','))
        elif isinstance(pages, list): pages = parse_pages(pages)
        else: raise ValueError('页码范围格式不正确')
        scope['pages'] = pages
        for key in ('chapters', 'topicKeys'):
            if key in raw:
                value = raw[key]
                if not isinstance(value, list) or any(not isinstance(item, str) for item in value):
                    raise ValueError('资料使用范围列表格式不正确')
                scope[key] = [item.strip()[:120] for item in value if item.strip()]
        if 'excludedPages' in raw:
            value = raw['excludedPages']
            if isinstance(value, str): value = value.replace('，', ',').split(',')
            if not isinstance(value, list): raise ValueError('排除页码格式不正确')
            scope['excludedPages'] = parse_pages(value)
    primary = bool(p.get('primary', current.get('primary', False)))
    note = str(p.get('note', current.get('note', '')))[:500]
    duplicate = p.get('duplicateOf', current.get('duplicateOf'))
    if duplicate is not None:
        duplicate = str(duplicate)
        other = store.db.execute('SELECT lesson_id FROM materials WHERE id=?', (duplicate,)).fetchone()
        if not other or other['lesson_id'] != material['lesson_id']:
            raise ValueError('重复资料必须属于本课')
    changed = choice != current['choice'] or use != current['use'] or scope != current['scope'] or primary != current.get('primary', False) or duplicate != current.get('duplicateOf')
    if changed:
        with store.db:
            store.db.execute('INSERT INTO material_roles VALUES(?,?,?,?) ON CONFLICT(material_id) DO UPDATE SET choice=excluded.choice,version=excluded.version', (material['id'], choice, current['version'] + 1, current['scopeVersion']))
            store.db.execute('''INSERT INTO material_usage(material_id,use_json,scope_json,primary_flag,duplicate_of,note) VALUES(?,?,?,?,?,?)
              ON CONFLICT(material_id) DO UPDATE SET use_json=excluded.use_json,scope_json=excluded.scope_json,primary_flag=excluded.primary_flag,duplicate_of=excluded.duplicate_of,note=excluded.note''',
              (material['id'], json.dumps(use, ensure_ascii=False), json.dumps(scope, ensure_ascii=False), int(primary), duplicate, note))
            updated = purpose(store, material)
            if ((updated['role'], updated['contentAuthority'], updated['displayRole']) != (current['role'], current['contentAuthority'], current['displayRole'])
                    or use != current['use'] or scope != current['scope'] or primary != current.get('primary', False) or duplicate != current.get('duplicateOf')):
                store.db.execute('UPDATE material_roles SET scope_version=scope_version+1 WHERE material_id=?', (material['id'],))
                segment_ids = {s['id'] for s in store.rows('SELECT id FROM segments WHERE material_id=?', (material['id'],))}
                for block in store.rows('SELECT id,sources FROM blocks WHERE lesson_id=?', (material['lesson_id'],)):
                    if segment_ids & {ref['segmentId'] for ref in json.loads(block['sources'])}:
                        store.db.execute('UPDATE blocks SET source_stale=1 WHERE id=?', (block['id'],))
    elif note != current.get('note', ''):
        with store.db:
            store.db.execute('''INSERT INTO material_usage(material_id,use_json,scope_json,primary_flag,duplicate_of,note) VALUES(?,?,?,?,?,?)
              ON CONFLICT(material_id) DO UPDATE SET note=excluded.note''',
              (material['id'], json.dumps(use, ensure_ascii=False), json.dumps(scope, ensure_ascii=False), int(primary), duplicate, note))
    return store.lesson(material['lesson_id'])
