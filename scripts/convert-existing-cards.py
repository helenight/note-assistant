"""One-time conversion of already generated cards.

- card titles use the textbook part name, without 第X节 / 第 N 段
- cards from the same textbook part are merged (only untouched generated cards)
- bullet lists become numbered lists
- teaching-status phrases are removed from the body; a card that mentioned
  "重点/掌握/必考" gets the existing whole-card importance flag
A database backup is written before any change. Personally edited cards are
left untouched.
"""
import argparse
import copy
import json
import os
import re
import sqlite3
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from worker.main import Store  # noqa: E402


def clean_title(value):
    raw = str(value or '').strip()
    if not raw:
        return ''
    if not re.search(r'第[一二三四五六七八九十]+[节章]|\s/\s|·\s*第\s*\d+\s*段', raw):
        return raw[:60]
    parts = [part.strip() for part in raw.split('/') if part.strip()]
    last = parts[-1] if parts else raw
    last = re.sub(r'[（(][一二三四五六七八九十]+[）)]\s*', '', last)
    last = re.sub(r'^[一二三四五六七八九十]+[、.]\s*', '', last)
    last = re.sub(r'^第[一二三四五六七八九十]+[节章]\s*', '', last)
    last = re.sub(r'[·\s]*第\s*\d+\s*段\s*$', '', last).strip()
    return (last or raw)[:60]


def part_key(value):
    return re.sub(r'[·\s]*第\s*\d+\s*段\s*$', '', str(value or '')).strip()


def card_part(store, block):
    try:
        raw = block.get('sources') or []
        ids = [item.get('segmentId') for item in (raw if isinstance(raw, list) else json.loads(raw))]
    except (TypeError, ValueError):
        return ''
    ids = [value for value in ids if value]
    if not ids:
        return ''
    marks = ','.join('?' * len(ids))
    rows = store.rows(f'''SELECT ss.section_title FROM segments g
        LEFT JOIN segment_sections ss ON ss.segment_id=g.id
        WHERE g.id IN ({marks}) AND ss.section_title IS NOT NULL''', tuple(ids))
    label = part_key(rows[0]['section_title']) if rows else ''
    # A bare 第X节 label covers many different points; only a deeper path is a
    # safe merge key.
    return label if ' / ' in label else ''


def first_heading(doc):
    for node in (doc or {}).get('content') or []:
        if node.get('type') == 'heading':
            value = text_of(node).strip()
            if value:
                return value
    return ''


def text_of(node):
    if not isinstance(node, dict):
        return ''
    if node.get('type') == 'text':
        return str(node.get('text') or '')
    return ''.join(text_of(child) for child in node.get('content') or [])


META = re.compile(r'本节重点|本课重点|重点(?:关注|掌握|内容)|了解即可|需要了解|掌握|熟悉|考点|难点|必考')


def clean_text(value):
    value = str(value or '')
    if not META.search(value):
        return value
    clauses = re.split(r'([，,；;。])', value)
    kept = []
    for index in range(0, len(clauses), 2):
        body = clauses[index]
        end = clauses[index + 1] if index + 1 < len(clauses) else ''
        if body and not META.search(body):
            kept.append(body + end)
    return ''.join(kept).strip('，,；;')


def clean_node(node):
    """Remove teaching-status clauses and convert bullets to numbered lists."""
    if not isinstance(node, dict):
        return node
    if node.get('type') == 'text':
        node['text'] = clean_text(node.get('text'))
        return node
    if node.get('type') == 'heading':
        node['content'] = [child for child in (node.get('content') or []) if child.get('type') != 'text' or clean_text(child.get('text'))]
        for child in node.get('content') or []:
            if child.get('type') == 'text':
                child['text'] = re.sub(r'[（(]\s*(?:重点|掌握|熟悉|了解)\s*[）)]', '', child['text'])
        return node
    if node.get('type') == 'bulletList':
        node['type'] = 'orderedList'
    node['content'] = [child for child in (clean_node(child) for child in node.get('content') or []) if child is not None]
    if node.get('type') in {'paragraph', 'listItem'} and not text_of(node).strip():
        return None
    return node


def merge_docs(first, second):
    doc = copy.deepcopy(first)
    seen = set()
    for node in doc.get('content') or []:
        if node.get('type') == 'heading':
            seen.add(text_of(node).strip())
    for node in copy.deepcopy(second.get('content') or []):
        if node.get('type') == 'heading' and text_of(node).strip() in seen:
            continue
        doc.setdefault('content', []).append(node)
    return doc


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--lesson', default='', help='lesson id; empty means every lesson with cards')
    parser.add_argument('--apply', action='store_true', help='write changes; otherwise only report')
    args = parser.parse_args()
    library = Path(os.path.expandvars(r'%APPDATA%\学习笔记助手\library'))
    store = Store(library)
    if args.apply:
        stamp = time.strftime('%Y%m%d-%H%M%S')
        backup = library / 'backups' / f'before-card-convert-{stamp}.sqlite3'
        with sqlite3.connect(backup) as out:
            store.db.backup(out)
        print('backup', backup)
    lessons = [args.lesson] if args.lesson else [row['id'] for row in store.rows('SELECT id FROM lessons')]
    report = []
    with store.db:
        for lesson_id in lessons:
            try:
                blocks = store.lesson(lesson_id)['blocks']
            except ValueError:
                continue
            if not blocks:
                continue
            owned = [block for block in blocks if store.generated_blocks.owned(store, block['id'], block)]
            if not owned:
                continue
            groups = {}
            for block in owned:
                key = card_part(store, block)
                original_title = str(block.get('title') or '')
                if not key and not re.match(r'^第[一二三四五六七八九十]+[节章]', original_title) and '· 第' not in original_title:
                    key = clean_title(original_title)
                if key:
                    groups.setdefault(key, []).append(block)
            merged_ids = set()
            for key, group in groups.items():
                if len(group) < 2:
                    continue
                group.sort(key=lambda row: row['position'])
                base, rest = group[0], group[1:]
                if any(store.card_store.has_personal_content(store, row['id']) for row in rest):
                    continue
                doc = base['content'] if isinstance(base['content'], dict) else json.loads(base['content'])
                base_sources = base['sources'] if isinstance(base['sources'], list) else json.loads(base['sources'] or '[]')
                sources = {item['segmentId']: item for item in base_sources}
                for row in rest:
                    other = row['content'] if isinstance(row['content'], dict) else json.loads(row['content'])
                    doc = merge_docs(doc, other)
                    row_sources = row['sources'] if isinstance(row['sources'], list) else json.loads(row['sources'] or '[]')
                    for item in row_sources:
                        sources[item['segmentId']] = item
                    merged_ids.add(row['id'])
                if args.apply:
                    store.db.execute('INSERT INTO revisions VALUES(?,?,?,?)',
                                     (store.db.execute('SELECT lower(hex(randomblob(16)))').fetchone()[0],
                                      base['id'], json.dumps(base, ensure_ascii=False),
                                      time.strftime('%Y-%m-%dT%H:%M:%S')))
                    store.db.execute('UPDATE blocks SET content=?,sources=?,version=version+1 WHERE id=?',
                                     (json.dumps(doc, ensure_ascii=False), json.dumps(list(sources.values())), base['id']))
                    try: store.generated_blocks.refresh(store, base['id'], dict(base, content=doc))
                    except Exception: pass
                report.append((lesson_id, 'merge', key, [row['title'] for row in group]))
            for block in owned:
                if block['id'] in merged_ids:
                    if args.apply:
                        target = dict(kind='block', blockId=block['id'])
                        target['signature'] = store.features_store.target(store, target)['signature']
                        store.features_store.delete(store, target, commit=False)
                    continue
                original = block['content'] if isinstance(block['content'], dict) else json.loads(block['content'])
                title = clean_title(block['title'])
                part = card_part(store, block)
                if part:
                    title = clean_title(part)
                elif re.match(r'^第[一二三四五六七八九十]+[节章]', str(block.get('title') or '')) or '· 第' in str(block.get('title') or ''):
                    heading = first_heading(original)
                    if heading and heading not in title:
                        title = (title + ' · ' + heading)[:80]
                doc = clean_node(copy.deepcopy(original))
                text_before = text_of(original)
                important = bool(META.search(text_before))
                changed = title != block['title'] or doc != original
                if args.apply and changed:
                    store.db.execute('INSERT INTO revisions VALUES(?,?,?,?)',
                                     (store.db.execute('SELECT lower(hex(randomblob(16)))').fetchone()[0],
                                      block['id'], json.dumps(block, ensure_ascii=False),
                                      time.strftime('%Y-%m-%dT%H:%M:%S')))
                    store.db.execute('UPDATE blocks SET title=?,content=?,version=version+1 WHERE id=?',
                                     (title, json.dumps(doc, ensure_ascii=False), block['id']))
                    try: store.generated_blocks.refresh(store, block['id'], dict(block, title=title, content=doc))
                    except Exception: pass
                if args.apply and important:
                    flag = store.db.execute('SELECT important FROM block_flags WHERE block_id=?', (block['id'],)).fetchone()
                    if not flag or not flag['important']:
                        store.db.execute('INSERT OR REPLACE INTO block_flags VALUES(?,?,?,?)',
                                         (block['id'], 2, '旧卡片中提到的重点/掌握/必考内容', time.strftime('%Y-%m-%dT%H:%M:%S')))
                if changed or important:
                    report.append((lesson_id, 'card', title, {'old': block['title'], 'important': important}))
    for row in report:
        print(row)
    print('cards changed', len(report))
    if not args.apply:
        print('dry-run only; add --apply to write')
    store.db.close()


if __name__ == '__main__':
    main()
