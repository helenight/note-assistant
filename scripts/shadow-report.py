#!/usr/bin/env python3
"""Render a P5.1 shadow report as a readable Markdown comparison."""
import argparse
import json
from pathlib import Path


def fmt(value, digits=1):
    if value is None:
        return '—'
    if isinstance(value, float):
        return f'{value * 100:.0f}%' if 0 <= value <= 1 and value not in (0, 1) else f'{value:.{digits}f}'
    return str(value)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('report')
    parser.add_argument('--out')
    args = parser.parse_args()
    data = json.loads(Path(args.report).read_text(encoding='utf8'))
    rows = [entry for entry in data['log'] if entry.get('event') == 'shadow']
    failures = [entry for entry in data['log'] if entry.get('event') == 'shadow-failed']
    lines = ['# P5.1 影子对比', '',
             f"- 运行时间：{data['started']}",
             f"- 数据库：`{data['library']}`",
             f"- 备份：`{data.get('backup', '—')}`",
             '- 影子结果不采用、不覆盖现有知识卡。', '',
             '| 课次 | 路线 | 卡片 | 正文中位 | 正文最大 | >700 | 证据覆盖 | 费用 | 耗时 |',
             '|---|---|---:|---:|---:|---:|---:|---:|---:|']
    for entry in rows:
        for route, label in ((entry['production'], '现有生产'), (entry['shadow'], 'P5.1 影子')):
            cost = route.get('cost')
            elapsed = route.get('elapsedMs')
            lines.append(
                f"| {entry['lesson']} | {label} | {route.get('cards')} | {fmt(route.get('median'))} | "
                f"{fmt(route.get('max'))} | {route.get('over700')} | {fmt(route.get('coverage'))} | "
                f"{'¥%.2f' % cost if isinstance(cost, (int, float)) else '—'} | "
                f"{'%.0f 秒' % (elapsed / 1000) if isinstance(elapsed, (int, float)) else '—'} |")
    for entry in rows:
        shadow = entry['shadow']
        lines += ['', f"## {entry['lesson']}", '',
                  f"- 影子卡片：{'、'.join(shadow.get('titles') or []) or '—'}",
                  f"- 独立核查：{json.dumps(shadow.get('critic'), ensure_ascii=False)}",
                  f"- 术语校验：{json.dumps(shadow.get('termGuard'), ensure_ascii=False)}",
                  f"- 请求：{shadow.get('usage', {}).get('calls', '—')} 次，"
                  f"prompt {shadow.get('usage', {}).get('prompt_tokens', '—')}，"
                  f"completion {shadow.get('usage', {}).get('completion_tokens', '—')}，"
                  f"模型 {shadow.get('model', '—')}"]
    for entry in failures:
        lines += ['', f"## {entry.get('lesson')} 失败", '', f"`{entry.get('error')}`"]
    lines += ['', '## 注意', '',
              '- 影子运行不写入云端任务与月度用量，费用按返回的 token 估算，不会出现在应用账单里。',
              '- 覆盖率 = 卡片引用的课堂证据数 / 本课课堂证据总数。']
    text = '\n'.join(lines) + '\n'
    target = Path(args.out or Path(args.report).with_suffix('.md'))
    target.write_text(text, encoding='utf8')
    print(target)


if __name__ == '__main__':
    main()
