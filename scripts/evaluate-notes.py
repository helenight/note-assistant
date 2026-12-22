#!/usr/bin/env python3
"""Offline release check for generated lessons.

Usage:
  python scripts/evaluate-notes.py --db "C:/.../courses.sqlite3"
  python scripts/evaluate-notes.py --db ... --lesson <lesson-id>
  python scripts/evaluate-notes.py --db ... --labels labels.json

labels.json is optional and may contain:
  {"lessonId": "...", "objectives": [{"title": "钠钾泵", "keywords": ["3个钠", "2个钾"]}]}
The script never calls a model and never writes to the database.
"""
import argparse
import json
import re
import sqlite3
import statistics
from datetime import datetime, timezone
from pathlib import Path


def text(node):
    if not isinstance(node, dict):
        return ''
    if node.get('type') == 'noteDetails':
        return ''
    if node.get('type') == 'text':
        return str(node.get('text') or '')
    return ''.join(text(child) for child in node.get('content', []))


def body_text(content):
    try:
        doc = json.loads(content)
    except (TypeError, ValueError):
        return ''
    return re.sub(r'\s+', '', text(doc))


def fallback(content):
    value = body_text(content)
    return value.startswith('本单元整理未完整返回') or value.startswith('本单元自动写作未完成')


def evaluate(conn, lesson_id=None):
    where = "b.id NOT IN (SELECT id FROM deleted_records WHERE table_name='blocks')"
    args = []
    if lesson_id:
        where += ' AND b.lesson_id=?'
        args.append(lesson_id)
    rows = conn.execute(f'''SELECT b.id,b.lesson_id,b.title,b.kind,b.content,l.title AS lesson
        FROM blocks b JOIN lessons l ON l.id=b.lesson_id WHERE {where} ORDER BY l.created,b.position''', tuple(args)).fetchall()
    lessons = {}
    for row in rows:
        body = body_text(row['content'])
        item = lessons.setdefault(row['lesson_id'], dict(title=row['lesson'], cards=[], fallback=0, lengths=[]))
        item['cards'].append(dict(id=row['id'], title=row['title'], kind=row['kind'], chars=len(body), fallback=fallback(row['content'])))
        if fallback(row['content']):
            item['fallback'] += 1
        else:
            item['lengths'].append(len(body))
    atomic = {}
    try:
        for row in conn.execute('SELECT lesson_id,COUNT(*) AS n,SUM(CASE WHEN due IS NULL OR due<=? THEN 1 ELSE 0 END) AS due FROM review_items WHERE active=1 GROUP BY lesson_id', (datetime.now(timezone.utc).isoformat(),)):
            atomic[row['lesson_id']] = dict(total=row['n'], due=row['due'] or 0)
    except sqlite3.OperationalError:
        pass
    report = []
    for lesson_id, item in lessons.items():
        lengths = item['lengths']
        report.append(dict(
            lessonId=lesson_id, lesson=item['title'], cards=len(item['cards']),
            fallback=item['fallback'],
            bodyMedian=round(statistics.median(lengths), 1) if lengths else 0,
            bodyMax=max(lengths) if lengths else 0,
            over700=sum(1 for value in lengths if value > 700),
            atomic=atomic.get(lesson_id, dict(total=0, due=0)),
            cardsDetail=item['cards'],
        ))
    return report


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--db', required=True)
    parser.add_argument('--lesson')
    parser.add_argument('--labels')
    parser.add_argument('--json', action='store_true')
    args = parser.parse_args()
    path = Path(args.db).resolve()
    conn = sqlite3.connect(f'file:{path.as_posix()}?mode=ro', uri=True)
    conn.row_factory = sqlite3.Row
    report = evaluate(conn, args.lesson)
    labels = None
    if args.labels:
        labels = json.loads(Path(args.labels).read_text(encoding='utf8'))
        wanted = labels.get('lessonId')
        if wanted:
            report = [row for row in report if row['lessonId'] == wanted]
    if labels:
        corpus = '\n'.join(item['title'] + '\n' + ' '.join(str(card['title']) for card in item['cardsDetail']) for item in report)
        hits = []
        for objective in labels.get('objectives', []):
            keywords = [str(k) for k in objective.get('keywords', []) if str(k)]
            hit = bool(keywords) and all(k in corpus for k in keywords)
            hits.append(dict(title=objective.get('title', ''), hit=hit))
        total = len(hits)
        report = dict(lessons=report, objectives=hits, coverage=round(sum(1 for h in hits if h['hit']) / total, 3) if total else None)
    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=2))
    else:
        rows = report['lessons'] if isinstance(report, dict) else report
        for row in rows:
            print(f"{row['lesson']}: {row['cards']} 张卡，fallback {row['fallback']}，"
                  f"正文中位 {row['bodyMedian']}，最大 {row['bodyMax']}，>700 {row['over700']}，"
                  f"原子卡 {row['atomic']['total']}（到期 {row['atomic']['due']}）")
        if isinstance(report, dict) and report.get('coverage') is not None:
            print(f"目标覆盖率：{report['coverage']:.0%}")


if __name__ == '__main__':
    main()
