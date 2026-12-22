"""Ownership of machine-written cards, independent of which pipeline wrote them.

A generated block may be retired only while its body still equals what the
pipeline wrote. Any personal edit (body, annotation, flag, personal link) hands
the card to the user, and a local layout/图像 migration that rewrites an
untouched card follows the rewrite so the card stays retirable.
"""
import hashlib
import json
import re


def initialize(s):
    s.db.execute('''CREATE TABLE IF NOT EXISTS generated_blocks(
      block_id TEXT PRIMARY KEY,lesson_id TEXT NOT NULL,job_id TEXT NOT NULL,signature TEXT NOT NULL)''')


def _without_ai(node):
    """The blue focus overlay is a view, not part of the generated body."""
    if isinstance(node, list):
        return [_without_ai(child) for child in node]
    if not isinstance(node, dict):
        return node
    item = dict(node)
    if item.get('type') == 'text' and item.get('marks'):
        marks = [mark for mark in item['marks'] if mark.get('type') != 'aiHighlight']
        if marks: item['marks'] = marks
        else: item.pop('marks', None)
    if 'content' in item:
        item['content'] = [_without_ai(child) for child in item['content']]
    return item


def signature(row):
    content = row['content']
    if isinstance(content, str): content = json.loads(content)
    value = [row['title'], row['kind'], _without_ai(content)]
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def record(s, lesson_id, job_id, block_id, row):
    s.db.execute('INSERT OR REPLACE INTO generated_blocks VALUES(?,?,?,?)', (block_id, lesson_id, job_id, signature(row)))


def refresh(s, block_id, row):
    """A local migration rewrote a still-machine-owned card; follow the rewrite."""
    s.db.execute('UPDATE generated_blocks SET signature=? WHERE block_id=?', (signature(row), block_id))


def owned(s, block_id, row=None):
    """True while the stored body still matches what the pipeline produced."""
    if row is None:
        rows = s.rows('SELECT * FROM blocks WHERE id=?', (block_id,))
        row = rows[0] if rows else None
    if not row or s.features_store.is_deleted(s, 'blocks', block_id) or s.card_store.has_personal_content(s, block_id):
        return False
    known_rows = s.rows('SELECT signature FROM generated_blocks WHERE block_id=?', (block_id,))
    known = known_rows[0] if known_rows else None
    if known: return signature(row) == known['signature']
    # Cards adopted before generated_blocks existed carry the same signature in
    # the v4 unit map; older ones fall back to the untreated-body marker.
    unit_rows = s.rows('SELECT generated_signature FROM generated_units WHERE block_id=?', (block_id,))
    unit = unit_rows[0] if unit_rows else None
    if unit: return signature(row) == unit['generated_signature']
    return row['version'] == 1


def _plain(content):
    """Extract text from a stored card document without changing the document."""
    if isinstance(content, str):
        try:
            content = json.loads(content)
        except (TypeError, ValueError):
            return content
    pieces = []

    def walk(node):
        if isinstance(node, dict):
            if node.get('type') == 'text':
                pieces.append(str(node.get('text') or ''))
            for child in node.get('content') or []:
                walk(child)
        elif isinstance(node, list):
            for child in node:
                walk(child)

    walk(content)
    return ''.join(pieces)


def _normal_text(value):
    value = _plain(value)
    # The old route wrote list numbers into the text; the editor stores them as
    # list nodes. Ignore only those markers so a formatting migration does not
    # look like a human rewrite.
    value = re.sub(r'(?m)^\s*(?:#{1,6}\s*|(?:\d+[.)、]|[-*])\s*)', '', value or '')
    value = re.sub(r'[（(]\s*\d{1,2}\s*[）)]', '', value)
    return re.sub(r'\s+', '', value)


def _title_from_migration(current, generated):
    current = str(current or '').strip()
    generated = str(generated or '').strip()
    return bool(current) and (
        current == generated
        or generated.endswith(' · ' + current)
        or generated.split(' · ')[-1].strip() == current
    )


def reconcile(s, lesson_id, job, saved):
    """Refresh signatures for cards rewritten by an earlier local migration.

    A stale signature must not hand a machine card to the user. This repairs
    only cards that still have no personal content and whose body is exactly
    the old job result after list/heading normalization; a title change is
    accepted only when it is the known textbook-prefix removal.
    """
    try:
        result = json.loads(job.get('result') or '{}')
    except (TypeError, ValueError):
        return []
    generated = result.get('blocks') if isinstance(result, dict) else None
    ids = list(dict.fromkeys(saved.get('generatedBlockIds') or []))
    if not isinstance(generated, list) or len(generated) != len(ids):
        return []
    refreshed = []
    for block_id, item in zip(ids, generated):
        row = s.db.execute('SELECT * FROM blocks WHERE id=?', (block_id,)).fetchone()
        if not row or s.card_store.has_personal_content(s, block_id):
            continue
        if owned(s, block_id, row):
            continue
        if not _title_from_migration(row['title'], item.get('title')):
            continue
        if _normal_text(row['content']) != _normal_text(item.get('text')):
            continue
        refresh(s, block_id, row)
        refreshed.append(block_id)
    return refreshed


def retire(s, lesson_id, snap, exclude=()):
    """Move the replaced automatic edition to the recycle bin, walking the chain.

    `exclude` names blocks the caller is updating in place (a stable-identity
    workflow keeps its own unit map); everything else it still owns goes.
    """
    retired = []
    previous = snap.get('replaceJobId')
    visited = set()
    while previous and previous not in visited:
        visited.add(previous)
        job = s.cloud_store.job(s, previous)
        saved = json.loads(job['snapshot'])
        if job['target'] != lesson_id or not saved.get('automaticNotes'):
            raise ValueError('旧自动笔记版本无效')
        reconcile(s, lesson_id, job, saved)
        for key in dict.fromkeys(saved.get('generatedBlockIds') or []):
            if key in exclude or not owned(s, key): continue
            target = dict(kind='block', blockId=key)
            target['signature'] = s.features_store.target(s, target)['signature']
            s.features_store.delete(s, target, commit=False)
            retired.append(key)
        previous = saved.get('replaceJobId')
    return retired
