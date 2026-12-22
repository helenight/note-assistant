#!/usr/bin/env python3
"""Dump saved cards (document JSON) for local, model-free audits."""
import argparse
import json
import sqlite3
from pathlib import Path


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--db', required=True)
    parser.add_argument('--out', required=True)
    args = parser.parse_args()
    db = sqlite3.connect(f'file:{Path(args.db).resolve().as_posix()}?mode=ro', uri=True)
    db.row_factory = sqlite3.Row
    cards = []
    for lesson in db.execute('''SELECT l.id,l.title,l.chapter,c.name AS course,
        EXISTS(SELECT 1 FROM deleted_records d WHERE d.table_name='lessons' AND d.id=l.id) AS deleted
        FROM lessons l JOIN courses c ON c.id=l.course_id ORDER BY c.created,l.created'''):
        for row in db.execute('''SELECT b.id,b.title,b.kind,b.content FROM blocks b
            WHERE b.lesson_id=? AND b.id NOT IN (SELECT id FROM deleted_records WHERE table_name='blocks')
            ORDER BY b.position,b.id''', (lesson['id'],)):
            try:
                doc = json.loads(row['content'])
            except (TypeError, ValueError):
                continue
            cards.append({'lessonId': lesson['id'], 'lesson': lesson['title'], 'course': lesson['course'],
                          'archived': bool(lesson['deleted']), 'blockId': row['id'],
                          'title': row['title'], 'kind': row['kind'], 'doc': doc})
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(cards, ensure_ascii=False), encoding='utf8')
    print(f'{out} ({len(cards)} cards)')


if __name__ == '__main__':
    main()
