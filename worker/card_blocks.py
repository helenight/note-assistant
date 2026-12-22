"""Stable block identities and the derived block index.

The Tiptap document remains the canonical card content. This module only adds
stable block metadata to it and maintains a rebuildable index for later
section views, coverage checks and incremental updates.
"""
import hashlib
import json
from datetime import datetime, timezone

def stamp():
    return datetime.now(timezone.utc).isoformat()

BLOCK_TYPES = {
    'heading', 'paragraph', 'bulletList', 'orderedList', 'listItem',
    'blockquote', 'codeBlock', 'table', 'tableRow', 'tableCell', 'tableHeader',
    'noteDetails', 'noteFigure', 'blockMath',
}


def initialize(store):
    store.db.execute('''CREATE TABLE IF NOT EXISTS card_blocks(
      id TEXT PRIMARY KEY,
      card_id TEXT NOT NULL REFERENCES blocks(id) ON DELETE CASCADE,
      parent_id TEXT,
      position INTEGER NOT NULL,
      type TEXT NOT NULL,
      text_hash TEXT NOT NULL,
      source_refs TEXT NOT NULL DEFAULT '[]',
      version INTEGER NOT NULL DEFAULT 1,
      manual INTEGER NOT NULL DEFAULT 0,
      generated_hash TEXT NOT NULL DEFAULT '',
      created TEXT NOT NULL,
      updated TEXT NOT NULL
    )''')
    columns = {row['name'] for row in store.db.execute('PRAGMA table_info(card_blocks)').fetchall()}
    if 'generated_hash' not in columns:
        store.db.execute("ALTER TABLE card_blocks ADD COLUMN generated_hash TEXT NOT NULL DEFAULT ''")
    store.db.execute('CREATE INDEX IF NOT EXISTS card_blocks_card_idx ON card_blocks(card_id,position)')


def plain_text(node):
    if not isinstance(node, dict):
        return ''
    if node.get('type') == 'noteFigure':
        return str((node.get('attrs') or {}).get('caption') or '')
    if node.get('type') in {'inlineMath', 'blockMath'}:
        return '$' + str((node.get('attrs') or {}).get('latex') or '') + '$'
    if node.get('type') == 'text':
        return str(node.get('text') or '')
    separator = '\n' if node.get('type') in {'doc', 'listItem', 'blockquote', 'table', 'tableRow'} else ''
    return separator.join(plain_text(child) for child in (node.get('content') or []))


def outline_text(node, depth=0):
    """Render stored block order with headings and list markers for exports.

    This is a view only: it never becomes the canonical note text.
    """
    if not isinstance(node, dict):
        return ''
    kind = node.get('type')
    if kind == 'text':
        return str(node.get('text') or '')
    if kind in {'inlineMath', 'blockMath'}:
        return '$' + str((node.get('attrs') or {}).get('latex') or '') + '$'
    if kind == 'noteFigure':
        return '[' + str((node.get('attrs') or {}).get('caption') or '配图') + ']'
    if kind == 'heading':
        level = max(2, min(4, int((node.get('attrs') or {}).get('level') or 2)))
        return '#' * level + ' ' + plain_text(node).strip()
    if kind == 'paragraph':
        return plain_text(node).strip()
    if kind == 'hardBreak':
        return '\n'
    if kind in {'bulletList', 'orderedList'}:
        lines = []
        items = [child for child in (node.get('content') or []) if child.get('type') == 'listItem']
        for index, item in enumerate(items, 1):
            body = '\n'.join(part for part in (outline_text(child, depth + 1) for child in (item.get('content') or [])) if part)
            prefix = '- ' if kind == 'bulletList' else str(index) + '. '
            lines.append(('  ' * depth) + prefix + body.replace('\n', '\n' + '  ' * (depth + 1)))
        return '\n'.join(lines)
    if kind == 'blockquote':
        return '\n'.join('> ' + line for line in plain_text(node).splitlines() if line.strip())
    if kind == 'codeBlock':
        return '```\n' + plain_text(node) + '\n```'
    if kind == 'table':
        lines = []
        for row in (node.get('content') or []):
            cells = [plain_text(cell).strip() for cell in (row.get('content') or [])]
            lines.append('| ' + ' | '.join(cells) + ' |')
        return '\n'.join(lines)
    if kind == 'noteDetails':
        title = str((node.get('attrs') or {}).get('title') or '').strip()
        body = '\n\n'.join(part for part in (outline_text(child, depth) for child in (node.get('content') or [])) if part.strip())
        return ((title and ('### ' + title + '\n\n')) or '') + body
    if kind == 'doc':
        return '\n\n'.join(part for part in (outline_text(child, depth) for child in (node.get('content') or [])) if part.strip())
    return plain_text(node).strip()


def _digest(value):
    return hashlib.sha1(value.encode('utf8')).hexdigest()[:24]


def prepare(doc, card_id, sources=None, version=1):
    """Assign missing IDs/hashes/source refs without changing prose."""
    source_refs = []
    for source in sources or []:
        if not isinstance(source, dict):
            continue
        segment_id = source.get('segmentId')
        if not segment_id:
            continue
        source_refs.append(dict(segmentId=str(segment_id), version=int(source.get('version') or 1), level='card'))
    rows = []

    def walk(node, path, parent):
        if not isinstance(node, dict):
            return
        node_type = node.get('type')
        block_id = parent
        if node_type in BLOCK_TYPES:
            attrs = dict(node.get('attrs') or {})
            text_hash = _digest(plain_text(node))
            if not attrs.get('blockId'):
                attrs['blockId'] = _digest(str(card_id) + '|' + path + '|' + str(node_type) + '|' + text_hash)
            attrs['contentHash'] = text_hash
            if source_refs and 'sourceRefs' not in attrs:
                attrs['sourceRefs'] = source_refs
            node['attrs'] = attrs
            block_id = attrs['blockId']
            rows.append(dict(id=block_id, parent_id=parent, position=len(rows), type=str(node_type),
                             text_hash=text_hash, source_refs=json.dumps(attrs.get('sourceRefs') or [], ensure_ascii=False), version=version))
        for index, child in enumerate(node.get('content') or []):
            walk(child, path + '.' + str(index), block_id)

    walk(doc, '0', None)
    return doc, rows


def rebuild(store, card_id, content, version=1, sources=None, mark_changed_manual=False, generated=False):
    """Rebuild the derived index without losing who wrote each block.

    Stable block IDs normally survive an edit. `mark_changed_manual` marks new
    or textually changed blocks as personal. `generated` records the last
    generated hash for machine-written content; it is set only when a model or
    automatic pipeline writes the card, never for a human save.
    """
    previous = {row['id']: row for row in store.rows('SELECT * FROM card_blocks WHERE card_id=?', (card_id,))}
    doc, rows = prepare(content, card_id, sources, version)
    store.db.execute('DELETE FROM card_blocks WHERE card_id=?', (card_id,))
    created = stamp()
    for row in rows:
        old = previous.get(row['id'])
        manual = int(old['manual'] or 0) if old else 0
        if generated:
            manual = 0
            generated_hash = row['text_hash']
        else:
            if mark_changed_manual and (not old or old['text_hash'] != row['text_hash']):
                manual = 1
            generated_hash = old['generated_hash'] if old else ''
        store.db.execute('''INSERT OR REPLACE INTO card_blocks
          (id,card_id,parent_id,position,type,text_hash,source_refs,version,manual,generated_hash,created,updated)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?)''',
          (row['id'], card_id, row['parent_id'], row['position'], row['type'], row['text_hash'],
           row['source_refs'], row['version'], manual, generated_hash, created, created))
    return doc


def manual_rows(store, card_id):
    """The blocks a person edited, in reading order; empty for an untouched card."""
    return store.rows('SELECT * FROM card_blocks WHERE card_id=? AND manual=1 ORDER BY position', (card_id,))


def status(store, card_id):
    rows = store.rows('SELECT * FROM card_blocks WHERE card_id=?', (card_id,))
    return dict(
        total=len(rows),
        manual=sum(1 for row in rows if row['manual']),
        generated=sum(1 for row in rows if row['generated_hash']),
        topLevel=sum(1 for row in rows if not row['parent_id']),
    )


def content_top_hashes(doc):
    """Top-level block hashes without touching stored content."""
    import copy
    _, rows = prepare(copy.deepcopy(doc), 'measure', [], 1)
    return [row['text_hash'] for row in rows if row['parent_id'] is None]


def top_hashes(store, card_id):
    """Hashes of top-level blocks, the unit a generated merge can safely replace."""
    return [row['text_hash'] for row in store.rows(
        'SELECT text_hash FROM card_blocks WHERE card_id=? AND parent_id IS NULL ORDER BY position',
        (card_id,))]


def rows_for(content, card_id, sources=None, version=1):
    return prepare(content, card_id, sources, version)[1]


def migrate(store):
    """One-time migration: add block metadata to stored documents and rebuild."""
    backup_dir = store.root / 'backups'
    backup_dir.mkdir(exist_ok=True)
    backup = backup_dir / ('before-card-blocks-' + stamp().replace(':', '-') + '.sqlite3')
    try:
        import sqlite3
        from contextlib import closing
        with closing(sqlite3.connect(backup)) as target:
            store.db.backup(target)
    except Exception:
        backup = None
    changed = 0
    inserted = 0
    previous = {row['id']: row for row in store.rows('SELECT * FROM card_blocks')}
    with store.db:
        for row in store.rows('SELECT * FROM blocks'):
            try:
                content = json.loads(row['content'])
            except (TypeError, ValueError):
                continue
            sources = json.loads(row['sources'] or '[]')
            before = json.dumps(content, ensure_ascii=False, sort_keys=True, separators=(',', ':'))
            doc, rows = prepare(content, row['id'], sources, row['version'])
            after = json.dumps(doc, ensure_ascii=False, sort_keys=True, separators=(',', ':'))
            if after != before:
                store.db.execute('UPDATE blocks SET content=? WHERE id=?', (json.dumps(doc, ensure_ascii=False), row['id']))
                changed += 1
            store.db.execute('DELETE FROM card_blocks WHERE card_id=?', (row['id'],))
            for item in rows:
                old = previous.get(item['id'])
                manual = int(old['manual'] or 0) if old else 0
                generated_hash = old['generated_hash'] if old else ''
                store.db.execute('''INSERT OR REPLACE INTO card_blocks
                  (id,card_id,parent_id,position,type,text_hash,source_refs,version,manual,generated_hash,created,updated)
                  VALUES(?,?,?,?,?,?,?,?,?,?,?,?)''',
                  (item['id'], row['id'], item['parent_id'], item['position'], item['type'], item['text_hash'],
                   item['source_refs'], item['version'], manual, generated_hash, stamp(), stamp()))
                inserted += 1
    return dict(backup=str(backup) if backup else '', documentsChanged=changed, blocksIndexed=inserted)
