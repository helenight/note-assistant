"""Local full-text search over transcripts, courseware pages and cards.

SQLite FTS5 with the trigram tokenizer handles Chinese substring search
without an external service. Queries shorter than three characters fall back
to LIKE because trigram indexes cannot serve them.
"""
import hashlib
import json
import re
import sqlite3
from datetime import datetime, timezone
try:
    from . import title_text
except ImportError:
    import title_text


def initialize(s):
    s.db.execute('''CREATE TABLE IF NOT EXISTS search_state(lesson_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, updated TEXT NOT NULL)''')
    s.db.execute('''CREATE VIRTUAL TABLE IF NOT EXISTS search_index USING fts5(
      kind, ref_id UNINDEXED, lesson_id UNINDEXED, material_id UNINDEXED,
      page UNINDEXED, title, text, tokenize='trigram')''')


def _plain(node):
    if not isinstance(node, dict):
        return ''
    if node.get('type') == 'text':
        return str(node.get('text') or '')
    if node.get('type') == 'noteFigure':
        return ''
    return ''.join(_plain(child) for child in node.get('content') or [])


def _fingerprint(s, lesson_id):
    seg = s.db.execute('''SELECT COUNT(*), COALESCE(SUM(version),0), COALESCE(MAX(version),0)
        FROM segments WHERE material_id IN (SELECT id FROM materials WHERE lesson_id=?)
        AND active=1 AND TRIM(COALESCE(text,''))<>'' ''', (lesson_id,)).fetchone()
    block = s.db.execute('''SELECT COUNT(*), COALESCE(SUM(version),0), COALESCE(MAX(version),0)
        FROM blocks WHERE lesson_id=? AND id NOT IN (SELECT id FROM deleted_records WHERE table_name='blocks')''', (lesson_id,)).fetchone()
    return hashlib.sha256(('%s|%s' % (tuple(seg), tuple(block))).encode()).hexdigest()


def _ensure(s, lesson_id):
    current = s.db.execute('SELECT fingerprint FROM search_state WHERE lesson_id=?', (lesson_id,)).fetchone()
    if current and current['fingerprint'] == _fingerprint(s, lesson_id):
        return
    rebuild(s, lesson_id)


def rebuild(s, lesson_id=''):
    lessons = [lesson_id] if lesson_id else [row['id'] for row in s.rows('SELECT id FROM lessons')]
    with s.db:
        for key in lessons:
            s.db.execute('DELETE FROM search_index WHERE lesson_id=?', (key,))
            for row in s.rows('''SELECT g.id,g.material_id,g.page,g.text,g.original,
                ss.section_title FROM segments g
                LEFT JOIN segment_sections ss ON ss.segment_id=g.id
                WHERE g.material_id IN (SELECT id FROM materials WHERE lesson_id=?)
                AND g.active=1 AND TRIM(COALESCE(g.text,''))<>'' ''', (key,)):
                text = '\n'.join(filter(None, [row['section_title'], row['text'], row['original']]))
                s.db.execute('INSERT INTO search_index VALUES(?,?,?,?,?,?,?)',
                             ('segment', row['id'], key, row['material_id'], row['page'],
                              row['section_title'] or row['page'], text))
            for row in s.rows('''SELECT id,title,content FROM blocks WHERE lesson_id=?
                AND id NOT IN (SELECT id FROM deleted_records WHERE table_name='blocks')''', (key,)):
                try:
                    content = json.loads(row['content']) if isinstance(row['content'], str) else row['content']
                except (TypeError, ValueError):
                    content = {}
                text = _plain(content)
                if text.strip():
                    s.db.execute('INSERT INTO search_index VALUES(?,?,?,?,?,?,?)',
                                 ('block', row['id'], key, '', '', row['title'], text))
    with s.db:
        for key in lessons:
            s.db.execute('INSERT OR REPLACE INTO search_state VALUES(?,?,?)',
                         (key, _fingerprint(s, key), datetime.now(timezone.utc).isoformat()))
    return dict(lessons=len(lessons))


def _snippet(text, query, size=90):
    text = re.sub(r'\s+', ' ', text or '')
    index = text.lower().find(query.lower())
    if index < 0:
        return text[:size]
    start = max(0, index - size // 3)
    end = min(len(text), index + len(query) + size)
    value = text[start:end]
    marked = value.replace(query, '<mark>' + query + '</mark>') if query else value
    return ('…' if start else '') + marked + ('…' if end < len(text) else '')


def query(s, text, lesson_id='', limit=30):
    text = str(text or '').strip()
    if len(text) < 2:
        return []
    limit = max(1, min(80, int(limit or 30)))
    # Rebuild only when this lesson's segment/block versions changed.
    if lesson_id:
        _ensure(s, lesson_id)
    else:
        for row in s.rows('SELECT id FROM lessons'):
            _ensure(s, row['id'])
    if len(text) >= 3:
        phrase = '"' + text.replace('"', '""') + '"'
        try:
            rows = s.rows('''SELECT kind,ref_id,lesson_id,material_id,page,title,text,
                snippet(search_index,6,'<mark>','</mark>','…',12) AS hit
                FROM search_index WHERE search_index MATCH ? AND (?='' OR lesson_id=?)
                ORDER BY rank LIMIT ?''', (phrase, lesson_id, lesson_id, limit))
        except sqlite3.OperationalError:
            rows = []
    else:
        like = '%' + text + '%'
        rows = s.rows('''SELECT kind,ref_id,lesson_id,material_id,page,title,text
            FROM search_index WHERE (title LIKE ? OR text LIKE ?) AND (?='' OR lesson_id=?)
            ORDER BY rowid LIMIT ?''', (like, like, lesson_id, lesson_id, limit))
        for row in rows:
            row['hit'] = _snippet(row['text'], text)
    lessons = {row['id']: row['title'] for row in s.rows('SELECT id,title FROM lessons')}
    for row in rows:
        if row.get('kind') == 'block':
            row['title'] = title_text.short_title(row.get('title', '')) or row.get('title', '')
        row['lessonTitle'] = lessons.get(row['lesson_id'], '')
        row['snippet'] = row.pop('hit', '') or _snippet(row.get('text', ''), text)
        row.pop('text', None)
    return rows


def dispatch(s, method, params):
    if method == 'search.query':
        return query(s, params.get('text'), params.get('lessonId', ''), params.get('limit', 30))
    if method == 'search.rebuild':
        return rebuild(s, params.get('lessonId', ''))
    raise ValueError('不支持的搜索操作')
