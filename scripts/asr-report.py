#!/usr/bin/env python3
"""Render an ASR shadow comparison JSON as Markdown."""
import json
import sys
from pathlib import Path


def main():
    source = Path(sys.argv[1])
    report = json.loads(source.read_text(encoding='utf8'))
    rows = report.get('log', [])
    lessons = [row for row in rows if row.get('event') == 'lesson']
    done = [row for row in rows if row.get('event') == 'done']
    compares = [row for row in rows if row.get('event') == 'compare']
    errors = [row for row in rows if row.get('event') == 'error']
    lines = ['# 语音转写模型对比', '',
             f"- 生成时间：{report.get('started', '')}",
             f"- 旧模型：`{report.get('models', {}).get('legacy', '')}`",
             f"- 新模型：`{report.get('models', {}).get('next', '')}`",
             '- 目的：同一段录音分别转写，比较术语召回与一致性；不写入资料库。', '']
    for lesson in lessons:
        lines.append(f"## {lesson.get('lesson', '')}")
        lines.append('')
    if done:
        lines += ['| 模型 | 时长(分) | 句子 | 字数 | 术语命中 | 费用 | 耗时 |',
                  '|---|---:|---:|---:|---:|---:|---:|']
        for row in done:
            cost = row.get('cost')
            if cost is None:
                cost = row.get('estimatedCost')
                cost_text = f'约 {cost:.4f}' if isinstance(cost, (int, float)) else '未报告'
            else:
                cost_text = f'{cost:.4f}'
            seconds = row.get('seconds') or 0
            elapsed = (row.get('elapsedMs') or 0) / 1000
            lines.append(f"| {row.get('model')} | {seconds / 60:.1f} | {row.get('sentences', '')} | "
                         f"{row.get('chars', '')} | {row.get('terms', '')} | {cost_text} | {elapsed:.0f}s |")
        lines.append('')
    for compare in compares:
        terms = compare.get('terms') or {}
        lines += ['## 对比', '',
                  f"- 文本三字组相似度：{compare.get('similarity', 0):.3f}",
                  f"- 术语命中：旧 {terms.get('legacy', 0)} / 新 {terms.get('next', 0)}",
                  f"- 仅新模型识别：{'、'.join(terms.get('onlyNext') or []) or '无'}",
                  f"- 仅旧模型识别：{'、'.join(terms.get('onlyLegacy') or []) or '无'}",
                  f"- 字数：旧 {compare.get('chars', {}).get('legacy', 0)} / 新 {compare.get('chars', {}).get('next', 0)}",
                  '']
    if errors:
        lines += ['## 错误', '']
        lines += [f"- {row.get('error')}" for row in errors]
        lines.append('')
    target = source.with_suffix('.md')
    target.write_text('\n'.join(lines), encoding='utf8')
    print(target)


if __name__ == '__main__':
    main()
