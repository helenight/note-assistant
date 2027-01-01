"""Card-level links back to the lecture recording and the courseware pages.

Every card already cites lecture segments. This module turns those citations
into playable time ranges, widens them to the teaching block the card belongs
to, and ranks courseware pages by content (there is no per-slide timestamp).
All of it is local: no model calls.
"""
import json
import os
import re
import sys
from collections import Counter
from pathlib import Path
from datetime import datetime, timezone

try:
    from . import syllabus
except ImportError:
    import syllabus


def initialize(s):
    s.db.execute('''CREATE TABLE IF NOT EXISTS card_context(
      block_id TEXT PRIMARY KEY, lesson_id TEXT NOT NULL,
      ranges TEXT NOT NULL DEFAULT '[]', cited TEXT NOT NULL DEFAULT '[]',
      pages TEXT NOT NULL DEFAULT '[]', unit_label TEXT NOT NULL DEFAULT '',
      manual INTEGER NOT NULL DEFAULT 0, updated TEXT NOT NULL)''')
    s.db.execute('''CREATE TABLE IF NOT EXISTS page_feedback(
      block_id TEXT NOT NULL, segment_id TEXT NOT NULL, verdict TEXT NOT NULL,
      created TEXT NOT NULL, PRIMARY KEY(block_id,segment_id,verdict))''')
    s.db.execute('''CREATE TABLE IF NOT EXISTS page_vectors(
      segment_id TEXT NOT NULL, digest TEXT NOT NULL, vector BLOB NOT NULL,
      PRIMARY KEY(segment_id,digest))''')
    s.db.commit()


def _stamp():
    return datetime.now(timezone.utc).isoformat()


def merge_ranges(times, gap=5.0):
    """Join nearby segment spans so playback does not stutter on every sentence."""
    out = []
    for start, end in sorted((float(a), float(b)) for a, b in times if a is not None and b is not None):
        if out and start - out[-1][1] <= gap:
            out[-1][1] = max(out[-1][1], end)
        else:
            out.append([start, end])
    return [[round(a, 3), round(b, 3)] for a, b in out if b > a]


def _times(s, ids):
    ids = [value for value in dict.fromkeys(ids) if value]
    if not ids:
        return []
    marks = ','.join('?' * len(ids))
    rows = s.rows(f'''SELECT t.start,t.end FROM segment_times t JOIN segments g ON g.id=t.segment_id
        WHERE g.active=1 AND g.id IN ({marks})''', tuple(ids))
    return [(row['start'], row['end']) for row in rows]


def unit_segments(s, block):
    """The card's teaching block: all lines sharing the cited lines' labels."""
    try:
        cited = [item.get('segmentId') for item in json.loads(block.get('sources') or '[]')]
    except (TypeError, ValueError):
        cited = []
    cited = [value for value in cited if value]
    if not cited:
        return [], ''
    marks = ','.join('?' * len(cited))
    rows = s.rows(f'''SELECT g.id,g.material_id,ss.section_title FROM segments g
        LEFT JOIN segment_sections ss ON ss.segment_id=g.id WHERE g.id IN ({marks})''', tuple(cited))
    labels = sorted({row['section_title'] for row in rows if row['section_title']})
    materials = {row['material_id'] for row in rows if row['material_id']}
    found = set(cited)
    if labels and materials:
        label_marks = ','.join('?' * len(labels))
        material_marks = ','.join('?' * len(materials))
        extra = s.rows(f'''SELECT g.id FROM segments g JOIN segment_sections ss ON ss.segment_id=g.id
            WHERE g.material_id IN ({material_marks}) AND g.active=1
            AND ss.section_title IN ({label_marks})''', tuple(materials) + tuple(labels))
        found.update(row['id'] for row in extra)
    label = next((row['section_title'] for row in rows if row['section_title']), '')
    return list(found), label


def _norm(value):
    value = re.sub(r'^\s*(?:[（(][一二三四五六七八九十]+[）)]|[一二三四五六七八九十]+[、.]|\d+[、.])\s*', '', value or '')
    value = re.sub(r'^第[一二三四五六七八九十]+[章节]\s*', '', value)
    return re.sub(r'[\s，。；：、（）()【】\[\]“”"\'`\-－—]', '', value)


def _lcs(left, right):
    best = 0
    for start in range(len(left)):
        for end in range(start + best + 1, len(left) + 1):
            if left[start:end] in right:
                best = end - start
            else:
                break
    return best


def _titles(text):
    lines = [line.strip() for line in (text or '').split('\n') if line.strip() and not line.strip().startswith('【')]
    found = lines[:2] + [item.replace('标题：', '', 1) for item in re.findall(r'标题[：:]\s*[^\n]{2,80}', text or '')]
    return list(dict.fromkeys(found))


def _pages(s, lesson_id):
    pages = []
    for material in s.rows('''SELECT * FROM materials WHERE lesson_id=?
        AND kind IN ('pdf','slides','image')
        AND id NOT IN (SELECT id FROM deleted_records WHERE table_name='materials')''', (lesson_id,)):
        purpose = s.material_roles.purpose(s, material)
        if purpose.get('contentAuthority') != 'courseware' or not any(
                purpose['use'].get(k) for k in ('figures', 'tables')):
            continue
        for row in s.rows('''SELECT id,page,text FROM segments WHERE material_id=? AND active=1
            AND TRIM(COALESCE(text,''))<>'' ORDER BY position''', (material['id'],)):
            if not s.cloud_store.segment_in_scope(row, purpose):
                continue
            titles = _titles(row['text'])
            title = (titles or [row['page']])[0]
            # Course overview pages list every topic; they match almost any
            # card but are not the page that teaches it.
            overview = len(title) >= 30 and title.count('；') >= 2
            pages.append(dict(segmentId=row['id'], materialId=material['id'], page=row['page'],
                              titles=titles, title=title, overview=overview, text=(row['text'] or '')[:1200]))
    return pages


def _strength(subject, page):
    best, matched = 0.0, None
    for title in page['titles']:
        value = _norm(title)
        if not value:
            continue
        if subject == value:
            score = 1.2
        elif len(value) >= 2 and value in subject:
            score = .8
        elif len(subject) >= 2 and subject in value:
            score = 1.0
        else:
            length = _lcs(subject, value)
            score = .5 if length >= 4 else .25 if length == 3 else 0
        if score > best:
            best, matched = score, title
    return best, matched


_embedder = None
_embedder_failed = False
_page_vectors = {}


def _bundled_model_path():
    """Model files shipped with the worker; no network is needed."""
    roots = []
    if getattr(sys, '_MEIPASS', None):
        roots.append(Path(sys._MEIPASS) / 'assets' / 'models' / 'bge-small-zh-v1.5')
    roots.append(Path(__file__).resolve().parent / 'assets' / 'models' / 'bge-small-zh-v1.5')
    for root in roots:
        if (root / 'model_optimized.onnx').exists() and (root / 'tokenizer.json').exists():
            return root
    return None


def _embedding_model():
    global _embedder, _embedder_failed
    if _embedder is not None or _embedder_failed:
        return _embedder
    try:
        from fastembed import TextEmbedding
        local = _bundled_model_path()
        if local:
            _embedder = TextEmbedding('BAAI/bge-small-zh-v1.5', specific_model_path=str(local), local_files_only=True)
        else:
            _embedder = TextEmbedding('BAAI/bge-small-zh-v1.5')
    except Exception:
        _embedder_failed = True
        _embedder = None
    return _embedder


def _vector(value):
    return [float(item) for item in value]


def _overlap(query, page):
    latin = re.compile(r'[A-Za-z][A-Za-z0-9-]{2,}')
    body = (page.get('title') or '') + ' ' + (page.get('text') or '')
    left = syllabus._terms(query) | {item.lower() for item in latin.findall(query)}
    right = syllabus._terms(body) | {item.lower() for item in latin.findall(body)}
    return len(left & right)


def _topic_hits(subject, page):
    # Exact mixed-script labels can disappear from the Chinese bigram index.
    anchors = [t for t in re.split(r'[与及、的和]', subject) if len(t) >= 3]
    return max((page['text'].count(t) for t in anchors), default=0)


def _different_subject(text, page, hits=0):
    """Reject a dominant slide subject absent from the card, even when the
    two subjects share a process or property. A paired quotation still wins."""
    title = page['title']
    body = page['text']
    terms = syllabus._terms(title)
    shared = max((body.count(t) for t in terms if t in text), default=0)
    absent = max((body.count(t) for t in terms if t not in text), default=0)
    return absent >= 4 and absent > 2 * max(shared, hits)


def _card_query(s, block):
    doc = json.loads(block['content'])
    # Exclude quotations, recall prompts and related cards from the query.
    nodes = [n for n in doc.get('content', []) if n.get('type') not in ('noteDetails', 'noteFigure')]
    terms = set()
    for node in nodes:
        if node.get('attrs', {}).get('field') == 'terms':
            for entry in re.split('[|｜]', s.document_text(node)):
                term = re.split('[（(]', entry)[0].strip()
                if len(term) >= 3:
                    terms.add(term)
    headings = [_norm(s.document_text(n)) for n in nodes if n.get('type') == 'heading']
    return '\n'.join(s.document_text(n) for n in nodes).strip(), terms, headings


def _passes(score, strength, overlap, page):
    if page.get('overview') and strength < 1.2:
        return False
    if score < .48 and strength < .8:
        return False
    return strength >= .8 or overlap >= 2


def _tier(score, strength, overlap):
    return 'primary' if (strength >= 1.0 or overlap >= 3) and score >= .55 else 'secondary'


def _semantic_rank(s, pages, query, subject, limit=8):
    """Local BGE cosine ranking, with the textbook/picture title as a small bonus."""
    model = _embedding_model()
    if model is None or not pages:
        return None
    import hashlib
    from array import array
    vectors = []
    missing = []
    stored = {}
    for page in pages:
        digest = hashlib.sha1((page.get('text') or '').encode('utf-8')).hexdigest()[:16]
        key = (page['segmentId'], digest)
        if key not in _page_vectors:
            row = s.db.execute('SELECT vector FROM page_vectors WHERE segment_id=? AND digest=?', key).fetchone()
            if row:
                _page_vectors[key] = list(array('f', row[0]))
        if key not in _page_vectors:
            missing.append((key, page['text']))
    if missing:
        for (key, _), vector in zip(missing, model.embed([text for _, text in missing])):
            _page_vectors[key] = _vector(vector)
            s.db.execute('INSERT OR REPLACE INTO page_vectors VALUES(?,?,?)',
                         (key[0], key[1], array('f', _page_vectors[key]).tobytes()))
    query_vector = _vector(next(model.embed([query])))
    scores = []
    for page in pages:
        digest = hashlib.sha1((page.get('text') or '').encode('utf-8')).hexdigest()[:16]
        vector = _page_vectors.get((page['segmentId'], digest))
        if vector is None:
            continue
        dot = sum(a * b for a, b in zip(query_vector, vector))
        norm = (sum(a * a for a in query_vector) ** .5) * (sum(b * b for b in vector) ** .5)
        score = dot / (norm or 1)
        strength, title = _strength(subject, page)
        overlap = _overlap(query, page)
        if not _passes(score, strength, overlap, page):
            continue
        scores.append((score + .10 * strength, page, title, strength, overlap))
    scores.sort(key=lambda item: -item[0])
    chosen = []
    for score, page, title, strength, overlap in scores[:limit]:
        chosen.append({'segmentId': page['segmentId'], 'materialId': page['materialId'],
                       'page': page['page'], 'title': (title or page['title'])[:80],
                       'score': round(score, 3), 'strength': round(strength, 2),
                       'overlap': overlap, 'tier': _tier(score, strength, overlap), 'method': 'semantic'})
    return chosen


def _rank(pages, query, subject, limit=8):
    if not pages:
        return []
    scored = []
    for similarity, index in syllabus.rank(query, pages):
        page = pages[index]
        strength, title = _strength(subject, page)
        overlap = _overlap(query, page)
        if not page.get('overview') and overlap >= 4 and _topic_hits(subject, page) >= 2:
            similarity = max(.65, similarity)
        if not _passes(similarity, strength, overlap, page):
            continue
        scored.append((similarity + 4 * strength, similarity, strength, index, title, overlap))
    scored.sort(key=lambda row: -row[0])
    chosen = []
    for total, similarity, strength, index, title, overlap in scored:
        if len(chosen) >= limit:
            break
        page = pages[index]
        chosen.append({'segmentId': page['segmentId'], 'materialId': page['materialId'],
                       'page': page['page'], 'title': (title or page['title'])[:80],
                       'score': round(total, 3), 'strength': round(strength, 2),
                       'overlap': overlap, 'tier': _tier(total, strength, overlap), 'method': 'text'})
    return chosen


def _unit_text(s, ids):
    ids = [value for value in dict.fromkeys(ids) if value]
    if not ids:
        return ''
    marks = ','.join('?' * len(ids))
    return ''.join((row['text'] or '') for row in s.rows(
        f'SELECT text FROM segments WHERE id IN ({marks}) ORDER BY position', tuple(ids)))


def checked_pages(s, lesson_id):
    """Look up paired quotations from the edition that owns each card."""
    result = {}
    jobs = {}
    for row in s.rows('SELECT block_id,job_id FROM generated_blocks WHERE lesson_id=?', (lesson_id,)):
        job_id = row['job_id']
        if job_id not in jobs:
            job = s.db.execute("SELECT snapshot,result FROM cloud_jobs WHERE id=? AND target=? AND action='notes'",
                               (job_id,lesson_id)).fetchone()
            if not job:
                jobs[job_id] = {}
                continue
            keys = json.loads(job['snapshot']).get('generatedBlockIds', [])
            blocks = json.loads(job['result'] or '{}').get('blocks', [])
            jobs[job_id] = dict(zip(keys,blocks)) if len(keys) == len(blocks) else {}
        block = jobs[job_id].get(row['block_id'], {})
        result[row['block_id']] = block.get('checks') or []
    return result


def build(s, lesson_id, overwrite=False):
    """Create or refresh links for every card in the lesson. Local only."""
    pages = _pages(s, lesson_id)
    by_page = {p['segmentId']:p for p in pages}
    checks = checked_pages(s, lesson_id)
    blocks = s.rows('''SELECT * FROM blocks WHERE lesson_id=?
        AND id NOT IN (SELECT id FROM deleted_records WHERE table_name='blocks')''', (lesson_id,))
    built = 0
    live = {block['id'] for block in blocks}
    with s.db:
        for row in s.rows('SELECT block_id FROM card_context WHERE lesson_id=?', (lesson_id,)):
            if row['block_id'] not in live:
                s.db.execute('DELETE FROM card_context WHERE block_id=?', (row['block_id'],))
        for block in blocks:
            old = s.db.execute('SELECT * FROM card_context WHERE block_id=?', (block['id'],)).fetchone()
            if old and old['manual'] and not overwrite:
                continue
            ids, label = unit_segments(s, block)
            cited_ids = [item.get('segmentId') for item in json.loads(block.get('sources') or '[]')]
            cited = merge_ranges(_times(s, cited_ids))
            ranges = merge_ranges(_times(s, ids)) or cited
            # Section labels can span unrelated topics. They widen playback
            # ranges, but must not supply keywords for the illustration.
            card, terms, headings = _card_query(s, block)
            text = card or _unit_text(s, cited_ids)
            subject = _norm(block['title'].split(' / ')[-1])
            query = block['title'] + '\n' + text[:3000]
            text_rank = _rank(pages, query, subject, limit=16)
            semantic = _semantic_rank(s, pages, query, subject) or []
            candidates = []
            seen_ids = set()
            for item in semantic + text_rank:
                page = by_page[item['segmentId']]
                hits = _topic_hits(subject, page)
                if item['segmentId'] in seen_ids or _different_subject(query, page, hits):
                    continue
                if terms and not hits and item['strength'] < .8 and not any(t in page['text'] for t in terms):
                    continue
                seen_ids.add(item['segmentId'])
                candidates.append(item)
            # Prefer exact phrases from a multi-part card title to generic
            # shared vocabulary (e.g. assembly, structure or polarity).
            def relevance(item):
                page = by_page[item['segmentId']]
                hits = _topic_hits(subject, page)
                named = sum(min(3, page['text'].count(t)) for t in terms)
                heading = _norm(page['title'])
                exact_heading = 3 <= len(heading) <= 24 and any(heading in h for h in headings)
                score = (item['strength'] + min(4, hits) * .22 + min(50, item['overlap']) / 45
                         + min(6, named) * .1 + (.6 if exact_heading else 0))
                return score, item['overlap'], item['score']
            candidates.sort(key=relevance, reverse=True)
            # Prefer the most relevant occurrence of a repeated slide heading.
            unique = {}
            for item in candidates:
                unique.setdefault(_norm(item.get('title')) or item['segmentId'], item)
            candidates = list(unique.values())
            primary = next((item for item in candidates if (item.get('strength') or 0) >= 1.0 or (item.get('overlap') or 0) >= 3), None)
            if primary:
                secondary = [item for item in candidates if item is not primary and (item.get('overlap') or 0) >= 2 and (item.get('score') or 0) >= .55][:2]
                # One primary + at most two secondary pages. Anything weaker is
                # noise for this card, even if the UI could fold it away.
                chosen = [primary] + secondary
            else:
                chosen = []
            # A verified page quotation outranks a guess from the card title.
            # Manual links were skipped above. Never link a deleted, excluded
            # or changed excerpt, or a page from a different lesson.
            paired = {}
            for check in checks.get(block['id'], []):
                page = by_page.get(check.get('pageId'))
                if not page or check.get('sourceId') not in ids or not check.get('pageQuote'):
                    continue
                if check['pageQuote'] not in s.exists('segments',page['segmentId'])['text']:
                    continue
                paired[page['segmentId']] = dict(segmentId=page['segmentId'], materialId=page['materialId'],
                    page=page['page'], title=page['title'][:80], score=1, strength=1,
                    tier='primary', method='quote')
            chosen = (list(paired.values()) + [p for p in chosen if p['segmentId'] not in paired])[:3]
            s.db.execute('''INSERT INTO card_context(block_id,lesson_id,ranges,cited,pages,unit_label,manual,updated)
                VALUES(?,?,?,?,?,?,0,?)
                ON CONFLICT(block_id) DO UPDATE SET ranges=excluded.ranges,cited=excluded.cited,
                pages=excluded.pages,unit_label=excluded.unit_label,manual=excluded.manual,updated=excluded.updated''',
                (block['id'], lesson_id, json.dumps(ranges), json.dumps(cited),
                 json.dumps(chosen, ensure_ascii=False), label, _stamp()))
            built += 1
    # A page that appears on almost every card is usually an overview or a
    # transition slide, not evidence for that specific topic. Keep it only
    # when the title/term match is strong.
    rows = s.rows('SELECT block_id,pages,manual FROM card_context WHERE lesson_id=?', (lesson_id,))
    parsed = {row['block_id']: json.loads(row['pages'] or '[]') for row in rows}
    counts = Counter(item['segmentId'] for pages_list in parsed.values() for item in pages_list)
    cutoff = max(3, int(len(rows) * .25))
    with s.db:
        for row in rows:
            if row['manual']:
                continue
            kept = [item for item in parsed[row['block_id']]
                    if counts[item['segmentId']] <= cutoff
                    or (item.get('strength') or 0) >= 1.0
                    or (item.get('overlap') or 0) >= 6]
            if kept != parsed[row['block_id']]:
                s.db.execute('UPDATE card_context SET pages=? WHERE block_id=?',
                             (json.dumps(kept, ensure_ascii=False), row['block_id']))
    return dict(built=built, cards=len(blocks), pages=len(pages))


def get(s, lesson_id):
    result = {}
    for row in s.rows('SELECT * FROM card_context WHERE lesson_id=?', (lesson_id,)):
        result[row['block_id']] = dict(ranges=json.loads(row['ranges']), cited=json.loads(row['cited']),
                                       pages=json.loads(row['pages']), unitLabel=row['unit_label'],
                                       manual=bool(row['manual']), updated=row['updated'])
    return result


def save(s, params):
    block = s.exists('blocks', params['blockId'])
    lesson_id = block['lesson_id']
    clean = []
    for pair in params.get('ranges') or []:
        if (not isinstance(pair, list) or len(pair) != 2
                or any(not isinstance(value, (int, float)) for value in pair)
                or not 0 <= pair[0] < pair[1]):
            raise ValueError('回听时间段无效')
        clean.append([float(pair[0]), float(pair[1])])
    allowed = {row['id'] for row in s.rows('''SELECT id FROM segments WHERE active=1
        AND material_id IN (SELECT id FROM materials WHERE lesson_id=?)''', (lesson_id,))}
    pages = []
    for page in params.get('pages') or []:
        segment_id = page.get('segmentId') if isinstance(page, dict) else page
        if segment_id not in allowed:
            raise ValueError('课件页不属于本课')
        pages.append({'segmentId': segment_id,
                      'materialId': page.get('materialId', '') if isinstance(page, dict) else '',
                      'page': page.get('page', '') if isinstance(page, dict) else '',
                      'title': (page.get('title') or '')[:80] if isinstance(page, dict) else '',
                      'score': page.get('score', 0) if isinstance(page, dict) else 0})
    old = s.db.execute('SELECT * FROM card_context WHERE block_id=?', (params['blockId'],)).fetchone()
    cited = params.get('cited')
    if cited is None:
        cited = json.loads(old['cited']) if old else []
    with s.db:
        s.db.execute('''INSERT INTO card_context(block_id,lesson_id,ranges,cited,pages,unit_label,manual,updated)
            VALUES(?,?,?,?,?,?,1,?)
            ON CONFLICT(block_id) DO UPDATE SET ranges=excluded.ranges,cited=excluded.cited,
            pages=excluded.pages,manual=1,updated=excluded.updated''',
            (params['blockId'], lesson_id, json.dumps(clean), json.dumps(cited),
             json.dumps(pages[:3], ensure_ascii=False), old['unit_label'] if old else '', _stamp()))
    return get(s, lesson_id).get(params['blockId'])


def feedback(s, params):
    block = s.exists('blocks', params['blockId'])
    rejected = [item for item in dict.fromkeys(params.get('rejected') or []) if isinstance(item, str)]
    allowed = {row['id'] for row in s.rows('''SELECT id FROM segments WHERE material_id IN
        (SELECT id FROM materials WHERE lesson_id=?)''', (block['lesson_id'],))}
    with s.db:
        for segment_id in rejected:
            if segment_id not in allowed:
                continue
            s.db.execute('INSERT OR IGNORE INTO page_feedback VALUES(?,?,?,?)',
                         (params['blockId'], segment_id, 'rejected', _stamp()))
    return dict(recorded=len([item for item in rejected if item in allowed]))


def dispatch(s, method, params):
    if method == 'cardctx.get':
        return get(s, params['lessonId'])
    if method == 'cardctx.build':
        return build(s, params['lessonId'], bool(params.get('overwrite')))
    if method == 'cardctx.save':
        return save(s, params)
    if method == 'cardctx.feedback':
        return feedback(s, params)
    raise ValueError('不支持的卡片关联操作')
