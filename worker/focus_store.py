"""Recording focus as a display-only highlighter layer.

Focus used to create extra cards and write block_flags important=2. Those rows
looked like personal content to generated_blocks.owned(), so regeneration could
never retire them. Highlights now live in their own table: adopting a focus job
only records card/quote pairs; rendering injects aiHighlight marks into a copy.
"""
import copy
import hashlib
import json
import uuid
from datetime import datetime, timezone

try:
    from . import note_document
except ImportError:
    import note_document

MAX_QUOTE = 300
MAX_HIGHLIGHTS = 24
MAX_PER_ITEM = 3
FOCUS_REWORK_MARKER = 'focus_rework_v1'
LEGACY_FOCUS_LESSON = 'e3ef60377df045d3acd48d01ab68db58'


def stamp(): return datetime.now(timezone.utc).isoformat()
def uid(): return uuid.uuid4().hex
def normalize(value): return ''.join(str(value or '').split())


def initialize(s):
    s.db.executescript('''
    CREATE TABLE IF NOT EXISTS card_highlights(
      id TEXT PRIMARY KEY,
      block_id TEXT NOT NULL REFERENCES blocks(id),
      lesson_id TEXT NOT NULL REFERENCES lessons(id),
      item_key TEXT NOT NULL,
      item_title TEXT NOT NULL,
      quote TEXT NOT NULL,
      job_id TEXT NOT NULL,
      created TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS card_highlights_block ON card_highlights(block_id);
    CREATE INDEX IF NOT EXISTS card_highlights_lesson ON card_highlights(lesson_id);
    ''')
    migrate(s)
    purge_automatic_focus_flags(s)
    s.db.commit()


def _tables(s):
    return {row[0] for row in s.db.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}


def _one(s, sql, args=()):
    rows = s.rows(sql, args)
    return rows[0] if rows else None


def _has_ai_marks(node):
    if not isinstance(node, dict):
        return False
    if node.get('type') == 'text' and any(mark.get('type') == 'aiHighlight' for mark in node.get('marks', [])):
        return True
    return any(_has_ai_marks(child) for child in node.get('content', []))


def _personal_link(s, block_id):
    return bool(_one(s,
        "SELECT 1 FROM card_links l LEFT JOIN card_link_origins o ON o.link_id=l.id "
        "WHERE (l.source_id=? OR l.target_id=?) AND COALESCE(o.origin,'personal')<>'automatic'",
        (block_id, block_id)))


def _setting(s, key):
    if 'settings' not in _tables(s):
        return None
    row = _one(s, 'SELECT value FROM settings WHERE key=?', (key,))
    return row['value'] if row else None


def _save_setting(s, key, value):
    s.db.execute('INSERT OR REPLACE INTO settings VALUES(?,?)', (key, value))


def migrate(s, lesson_id=LEGACY_FOCUS_LESSON):
    """Retire the old focus-created cards once, keeping normal generated notes.

    Only version 1 cards with no revision, no generated signature, no personal
    annotation/link and an old focus note qualify. A card that the old focus path
    matched and updated has version >= 2 and is left alone. All important=2 flags
    are cleared separately so old automatic focus never blocks retirement again.
    """
    tables = _tables(s)
    if not {'blocks', 'block_flags', 'deleted_records', 'trash_items', 'lessons'}.issubset(tables):
        return
    if _setting(s, FOCUS_REWORK_MARKER) is not None:
        return
    def exists(name): return name in tables
    candidates = []
    if _one(s, 'SELECT 1 FROM lessons WHERE id=?', (lesson_id,)):
        rows = s.rows(
            "SELECT b.id,b.version,b.content FROM blocks b JOIN block_flags f ON f.block_id=b.id "
            "WHERE b.lesson_id=? AND f.important=2 AND TRIM(f.note) LIKE '老师原话：%' "
            "AND b.id NOT IN (SELECT id FROM deleted_records WHERE table_name='blocks') "
            "ORDER BY b.position,b.id", (lesson_id,))
        for row in rows:
            try:
                content = json.loads(row['content'])
            except (TypeError, ValueError):
                continue
            if row['version'] != 1 or not _has_ai_marks(content):
                continue
            if exists('revisions') and _one(s, 'SELECT 1 FROM revisions WHERE block_id=?', (row['id'],)):
                continue
            if exists('generated_blocks') and _one(s, 'SELECT 1 FROM generated_blocks WHERE block_id=?', (row['id'],)):
                continue
            if exists('generated_units') and _one(s, 'SELECT 1 FROM generated_units WHERE block_id=?', (row['id'],)):
                continue
            if exists('card_annotations') and _one(s, 'SELECT 1 FROM card_annotations WHERE block_id=?', (row['id'],)):
                continue
            if exists('card_links') and _personal_link(s, row['id']):
                continue
            candidates.append(row['id'])
    if candidates:
        batch = uid()
        records = [['blocks', block_id] for block_id in candidates]
        s.db.execute('INSERT INTO trash_items(id,kind,title,payload,created) VALUES(?,?,?,?,?)',
                     (batch, 'notes', '旧版自动重点卡片（%d 张）' % len(candidates),
                      json.dumps(records, ensure_ascii=False), stamp()))
        for block_id in candidates:
            s.db.execute("INSERT OR IGNORE INTO deleted_records VALUES('blocks',?,?)", (block_id, batch))
    _save_setting(s, FOCUS_REWORK_MARKER, json.dumps(dict(
        version=1, completed=stamp(), deletedCards=len(candidates)), ensure_ascii=False))
    purge_automatic_focus_flags(s)


def purge_automatic_focus_flags(s):
    if 'block_flags' in _tables(s):
        s.db.execute('DELETE FROM block_flags WHERE important=2')


def _rendered(content):
    return note_document.normalize_content(content)


def _plain(node):
    if not isinstance(node, dict):
        return ''
    if node.get('type') == 'text':
        return node.get('text', '')
    return ''.join(_plain(child) for child in node.get('content', []))


def normalized_block_text(content):
    return normalize(_plain(_rendered(content)))


def _within_paragraph(content, needle):
    """A quote must live inside one paragraph/heading; render() marks one container."""
    def walk(node):
        if not isinstance(node, dict):
            return False
        if node.get('type') in {'paragraph', 'heading'} and needle in normalize(_plain(node)):
            return True
        return any(walk(child) for child in node.get('content', []))
    return walk(_rendered(content))


def strip_marks(node):
    if not isinstance(node, dict):
        return node
    if node.get('type') == 'text':
        marks = [mark for mark in node.get('marks', []) if mark.get('type') != 'aiHighlight']
        if len(marks) == len(node.get('marks', [])):
            return node
        result = {key: value for key, value in node.items() if key != 'marks'}
        if marks:
            result['marks'] = marks
        return result
    if 'content' in node:
        children = [strip_marks(child) for child in node.get('content', [])]
        if all(left is right for left, right in zip(children, node.get('content', []))):
            return node
        return {**node, 'content': children}
    return node


def _has_yellow(node):
    return any(mark.get('type') == 'highlight' for mark in node.get('marks', []))


def _has_blue(node):
    return any(mark.get('type') == 'aiHighlight' for mark in node.get('marks', []))


def _with_ai(node):
    marks = [mark for mark in node.get('marks', []) if mark.get('type') != 'aiHighlight']
    marks.append({'type': 'aiHighlight'})
    return {**node, 'marks': marks}


def _mark_container(container, needle):
    """Mark the first whitespace-insensitive occurrence inside one paragraph/heading."""
    children = container.get('content', [])
    norm_chars, positions = [], []
    for index, child in enumerate(children):
        if not isinstance(child, dict) or child.get('type') != 'text':
            continue
        for offset, char in enumerate(child.get('text', '')):
            if char.isspace():
                continue
            norm_chars.append(char)
            positions.append((index, offset))
    norm = ''.join(norm_chars)
    start = norm.find(needle)
    while start >= 0:
        end = start + len(needle) - 1
        covered = positions[start:end + 1]
        touched = {index for index, _ in covered}
        if any(_has_yellow(children[index]) for index in touched):
            start = norm.find(needle, start + 1)
            continue
        if all(_has_blue(children[index]) for index in touched):
            start = norm.find(needle, start + 1)
            continue
        first_index, first_offset = covered[0]
        last_index, last_offset = covered[-1]
        updated = []
        for index, child in enumerate(children):
            if index < first_index or index > last_index or child.get('type') != 'text':
                updated.append(child)
                continue
            text = child.get('text', '')
            left = first_offset if index == first_index else 0
            right = last_offset + 1 if index == last_index else len(text)
            if text[:left]:
                updated.append({**child, 'text': text[:left]})
            if text[left:right]:
                updated.append(_with_ai({**child, 'text': text[left:right]}))
            if text[right:]:
                updated.append({**child, 'text': text[right:]})
        container['content'] = updated
        return True
    return False


def mark_quote(content, quote):
    """Return a copy with the first occurrence of quote marked aiHighlight."""
    needle = normalize(quote)
    if not 2 <= len(needle) <= MAX_QUOTE:
        return content
    doc = copy.deepcopy(content)

    def walk(node):
        if not isinstance(node, dict):
            return
        if node.get('type') in {'paragraph', 'heading'} and _mark_container(node, needle):
            return
        for child in node.get('content', []):
            walk(child)

    walk(doc)
    return doc


def render(content, quotes):
    if not quotes and not _has_ai_marks(content):
        return content
    result = strip_marks(content)
    for quote in quotes:
        result = mark_quote(result, quote)
    return result


def decorate(s, block_id, content):
    rows = s.rows('SELECT quote FROM card_highlights WHERE block_id=? ORDER BY created,rowid', (block_id,))
    return render(content, [row['quote'] for row in rows])


def for_lesson(s, lesson_id):
    result = {}
    for row in s.rows('SELECT block_id,quote FROM card_highlights WHERE lesson_id=? ORDER BY created,rowid', (lesson_id,)):
        result.setdefault(row['block_id'], []).append(row['quote'])
    return result


def replace_for_lesson(s, lesson_id, highlights, job_id):
    """Replace this lesson's highlighter rows; never touches card content.

    Caller owns the transaction. Stale or whole-card quotes are skipped because
    cards can be edited while a focus job waits for adoption.
    """
    s.db.execute('DELETE FROM card_highlights WHERE lesson_id=?', (lesson_id,))
    seen = set()
    counts = {}
    inserted = 0
    for item in highlights or []:
        if not isinstance(item, dict) or inserted >= MAX_HIGHLIGHTS:
            continue
        block_id = item.get('blockId') or item.get('cardId')
        if not block_id or (block_id, normalize(item.get('quote'))) in seen:
            continue
        row = _one(s, 'SELECT lesson_id,content FROM blocks WHERE id=?', (block_id,))
        if not row or row['lesson_id'] != lesson_id:
            continue
        quote = str(item.get('quote') or '').strip()
        needle = normalize(quote)
        content = json.loads(row['content'])
        text = normalized_block_text(content)
        if not 2 <= len(needle) <= MAX_QUOTE or needle not in text or len(needle) >= len(text) or not _within_paragraph(content, needle):
            continue
        item_key = item.get('focusIndex', item.get('index', item.get('title', '')))
        if counts.get(item_key, 0) >= MAX_PER_ITEM:
            continue
        counts[item_key] = counts.get(item_key, 0) + 1
        seen.add((block_id, needle))
        title = str(item.get('title') or item.get('itemTitle') or '')[:200]
        key = hashlib.sha256(json.dumps([lesson_id, block_id, needle], ensure_ascii=False).encode()).hexdigest()[:32]
        s.db.execute('INSERT INTO card_highlights VALUES(?,?,?,?,?,?,?,?)',
                     (uid(), block_id, lesson_id, key, title, quote, job_id, stamp()))
        inserted += 1


def prune(s, block_id, content):
    for row in s.rows('SELECT id,quote FROM card_highlights WHERE block_id=?', (block_id,)):
        needle = normalize(row['quote'])
        if not _within_paragraph(content, needle):
            s.db.execute('DELETE FROM card_highlights WHERE id=?', (row['id'],))
