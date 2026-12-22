#!/usr/bin/env python3
"""Build a fair comparison packet from archived production cards.

The live library now contains only the new route, so the last production
edition is read from soft-deleted blocks. No model is called and nothing is
written except a local packet under the requested output directory.
"""
import argparse
import json
import random
import sqlite3
from pathlib import Path


def inline(node):
    if not isinstance(node, dict):
        return ''
    if node.get('type') == 'text':
        return str(node.get('text') or '')
    if node.get('type') in {'inlineMath', 'blockMath'}:
        return '$' + str((node.get('attrs') or {}).get('latex') or '') + '$'
    if node.get('type') == 'noteFigure':
        return ''
    return ''.join(inline(child) for child in (node.get('content') or []))


def list_items(node):
    return [child for child in (node.get('content') or []) if child.get('type') == 'listItem']


def render(node):
    kind = node.get('type')
    if kind == 'text':
        return str(node.get('text') or '')
    if kind in {'inlineMath', 'blockMath'}:
        return '$' + str((node.get('attrs') or {}).get('latex') or '') + '$'
    if kind == 'noteFigure':
        return ''
    if kind == 'heading':
        level = int((node.get('attrs') or {}).get('level') or 2)
        return '#' * max(1, min(4, level)) + ' ' + inline(node).strip()
    if kind == 'paragraph':
        return inline(node).strip()
    if kind == 'orderedList':
        return '\n'.join(f'{index}. {inline(item).strip()}' for index, item in enumerate(list_items(node), 1))
    if kind == 'bulletList':
        return '\n'.join(f'- {inline(item).strip()}' for item in list_items(node))
    if kind == 'blockquote':
        return '\n'.join('> ' + line for line in inline(node).splitlines() if line.strip())
    if kind == 'codeBlock':
        return '```\n' + inline(node) + '\n```'
    if kind == 'table':
        rows = []
        for row in (node.get('content') or []):
            cells = [inline(cell).strip() for cell in (row.get('content') or [])]
            rows.append('| ' + ' | '.join(cells) + ' |')
        return '\n'.join(rows)
    if kind == 'noteDetails':
        title = str((node.get('attrs') or {}).get('title') or '').strip()
        body = '\n\n'.join(render(child) for child in (node.get('content') or []) if render(child))
        return ('## ' + title + '\n\n' + body).strip()
    if kind == 'doc':
        return '\n\n'.join(part for part in (render(child) for child in (node.get('content') or [])) if part.strip())
    return inline(node).strip()


def archived_blocks(db, lesson_id):
    rows = list(db.execute('''SELECT b.id,b.title,b.kind,b.content,b.updated
        FROM deleted_records d JOIN blocks b ON b.id=d.id
        WHERE d.table_name='blocks' AND b.lesson_id=? ORDER BY b.updated,b.position,b.id''', (lesson_id,)))
    if not rows:
        return []
    # Keep the newest archived edition. Cards in one edition share a day but
    # may carry microsecond-different update stamps.
    newest = max(row['updated'][:10] for row in rows)
    return [row for row in rows if row['updated'][:10] == newest]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--packet', required=True)
    parser.add_argument('--db', required=True)
    parser.add_argument('--out', required=True)
    args = parser.parse_args()
    packet = json.loads(Path(args.packet).read_text(encoding='utf8'))
    key_rows = json.loads((Path(args.packet).parent / 'key.json').read_text(encoding='utf8'))['key']
    origin = {row['id']: row['origin'] for row in key_rows}
    db = sqlite3.connect('file:' + str(Path(args.db).resolve()) + '?mode=ro', uri=True)
    db.row_factory = sqlite3.Row
    lessons = {row['title']: row['id'] for row in db.execute('SELECT id,title FROM lessons')}
    items = []
    for card in packet['items']:
        if origin.get(card['id']) != 'shadow':
            continue
        items.append(dict(lesson=card['lesson'], origin='shadow', title=card['title'], kind=card['kind'], text=card['text']))
    missing = []
    for title in packet.get('lectures', {}):
        lesson_id = lessons.get(title)
        if not lesson_id:
            missing.append(title)
            continue
        for row in archived_blocks(db, lesson_id):
            try:
                doc = json.loads(row['content'])
            except (TypeError, ValueError):
                continue
            text = render(doc).strip()
            if text:
                items.append(dict(lesson=title, origin='production', title=row['title'], kind=row['kind'], text=text))
    random.Random(20261106).shuffle(items)
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    public, secret = [], []
    for index, item in enumerate(items, 1):
        card_id = 'C' + str(index).zfill(3)
        public.append(dict(id=card_id, lesson=item['lesson'], title=item['title'], kind=item['kind'], text=item['text']))
        secret.append(dict(id=card_id, lesson=item['lesson'], origin=item['origin'], archivedTitle=item['title']))
    (out / 'packet.json').write_text(json.dumps(dict(stamp='2026-11-06', lectures=packet.get('lectures', {}), items=public), ensure_ascii=False, indent=1), encoding='utf8')
    (out / 'key.json').write_text(json.dumps(dict(sampledFrom=args.packet, key=secret), ensure_ascii=False, indent=1), encoding='utf8')
    counts = {}
    for item in items:
        counts[(item['lesson'], item['origin'])] = counts.get((item['lesson'], item['origin']), 0) + 1
    print(json.dumps(dict(items=len(items), counts={f'{k[0]} / {k[1]}': v for k, v in counts.items()}, missing=missing), ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
