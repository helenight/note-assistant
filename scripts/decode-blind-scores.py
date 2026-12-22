#!/usr/bin/env python3
"""Decode a blind scoring export against key.json and summarise by origin."""
import argparse
import json
from pathlib import Path

CRITERIA = [('coverage', .30), ('fidelity', .30), ('structure', .15), ('clarity', .15), ('value', .10)]


def weighted(row):
    values = {}
    for key, _ in CRITERIA:
        value = row.get(key)
        if value is None or value == '':
            return None
        try:
            values[key] = float(value)
        except (TypeError, ValueError):
            return None
    return sum(values[key] * weight for key, weight in CRITERIA)


def summarise(rows):
    scored = [row for row in rows if row['weighted'] is not None]
    if not scored:
        return {'cards': len(rows), 'scored': 0}
    result = {'cards': len(rows), 'scored': len(scored),
              'weighted': round(sum(row['weighted'] for row in scored) / len(scored), 2),
              'wrong': sum(1 for row in scored if row.get('wrong')),
              'value_zero': sum(1 for row in scored if row.get('value') in (0, '0'))}
    for key, _ in CRITERIA:
        values = [float(row[key]) for row in scored if row.get(key) not in (None, '')]
        result[key] = round(sum(values) / len(values), 2) if values else None
    return result


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('scores')
    parser.add_argument('--key', required=True)
    parser.add_argument('--out', required=True)
    args = parser.parse_args()
    scores = json.loads(Path(args.scores).read_text(encoding='utf8'))
    key = {row['id']: row for row in json.loads(Path(args.key).read_text(encoding='utf8'))['key']}
    rows = []
    for card in scores.get('cards', []):
        mapping = key.get(card.get('cardId'))
        if not mapping:
            continue
        rows.append({**card, 'origin': mapping['origin'], 'lessonKey': mapping['lesson'],
                     'weighted': weighted(card)})
    groups = {}
    for row in rows:
        groups.setdefault(row['origin'], []).append(row)
    lines = ['# 盲评结果（解盲后）', '']
    lines.append(f"- 评分文件：`{args.scores}`")
    lines.append(f"- 完整评分：{sum(1 for row in rows if row['weighted'] is not None)} / {len(rows)} 张")
    lines.append('')
    lines.append('| 来源 | 卡数 | 已评 | 加权 | 覆盖 | 忠实 | 结构 | 清晰 | 价值 | 事实错误 | 价值=0 |')
    lines.append('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|')
    for origin in ('production', 'shadow'):
        if origin not in groups:
            continue
        summary = summarise(groups[origin])
        name = '生产管线' if origin == 'production' else '影子管线'
        lines.append(f"| {name} | {summary['cards']} | {summary.get('scored', 0)} | {summary.get('weighted', '—')} | "
                     f"{summary.get('coverage', '—')} | {summary.get('fidelity', '—')} | {summary.get('structure', '—')} | "
                     f"{summary.get('clarity', '—')} | {summary.get('value', '—')} | {summary.get('wrong', 0)} | {summary.get('value_zero', 0)} |")
    lines.append('')
    lines.append('| 课次 | 来源 | 卡数 | 已评 | 加权 |')
    lines.append('|---|---|---:|---:|---:|')
    lesson_groups = {}
    for row in rows:
        lesson_groups.setdefault((row['lessonKey'], row['origin']), []).append(row)
    for (lesson, origin), items in sorted(lesson_groups.items()):
        summary = summarise(items)
        lines.append(f"| {lesson} | {'生产' if origin == 'production' else '影子'} | {summary['cards']} | "
                     f"{summary.get('scored', 0)} | {summary.get('weighted', '—')} |")
    lines.append('')
    out = Path(args.out)
    out.write_text('\n'.join(lines), encoding='utf8')
    print(out)


if __name__ == '__main__':
    main()
