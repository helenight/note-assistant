#!/usr/bin/env python3
"""Create the 10-lesson evaluation baseline from the local library.

This is read-only. It records automatic metrics and a blank human-rubric
template; it does not claim that the template has been scored.
"""
import argparse, json, re, sqlite3, statistics
from datetime import datetime, timezone
from pathlib import Path


def doc_text(node):
    if not isinstance(node, dict): return ''
    if node.get('type') == 'noteDetails': return ''
    if node.get('type') == 'text': return str(node.get('text') or '')
    return ''.join(doc_text(child) for child in node.get('content', []))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--db', required=True)
    parser.add_argument('--out', required=True)
    args = parser.parse_args()
    out = Path(args.out); out.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(f"file:{Path(args.db).resolve().as_posix()}?mode=ro", uri=True)
    db.row_factory = sqlite3.Row
    lessons = []
    for row in db.execute('''SELECT l.id,l.title,c.name AS course,
        EXISTS(SELECT 1 FROM deleted_records d WHERE d.table_name='lessons' AND d.id=l.id) AS deleted
        FROM lessons l JOIN courses c ON c.id=l.course_id
        ORDER BY c.created,l.created'''):
        blocks = list(db.execute('''SELECT b.content FROM blocks b
            WHERE b.lesson_id=? AND b.id NOT IN (SELECT id FROM deleted_records WHERE table_name='blocks')
            ORDER BY b.position,b.id''', (row['id'],)))
        if not blocks: continue
        bodies=[]; fallback=0
        for block in blocks:
            try: value=doc_text(json.loads(block['content']))
            except (TypeError,ValueError): value=''
            value=re.sub(r'\s+','',value)
            if value.startswith('本单元整理未完整返回') or value.startswith('本单元自动写作未完成'):
                fallback+=1
            else: bodies.append(len(value))
        try:
            atomic=db.execute('SELECT COUNT(*) n,SUM(CASE WHEN due IS NULL OR due<=? THEN 1 ELSE 0 END) due FROM review_items WHERE active=1 AND lesson_id=?',(datetime.now(timezone.utc).isoformat(),row['id'])).fetchone()
        except sqlite3.OperationalError:
            atomic=None
        note=db.execute("SELECT cost,status,usage,result FROM cloud_jobs WHERE action='notes' AND target=? ORDER BY created DESC LIMIT 1",(row['id'],)).fetchone()
        note_cost=None
        if note:
            note_cost=note['cost']
            if note_cost is None:
                try:
                    models=(json.loads(note['usage'] or '{}').get('models') or {}).values()
                    reported=[m.get('cost') for m in models if isinstance(m.get('cost'),(int,float))]
                    note_cost=round(sum(reported),6) if reported else None
                except (TypeError,ValueError):
                    note_cost=None
        quality={}
        if note and note['result']:
            try: quality=(json.loads(note['result']).get('quality') or {})
            except (TypeError,ValueError): quality={}
        coverage=quality.get('coverage') or {}
        failures=quality.get('failures') or []
        lessons.append(dict(lessonId=row['id'],title=row['title'],course=row['course'],deleted=bool(row['deleted']),cards=len(blocks),fallback=fallback,
            bodyMedian=round(statistics.median(bodies),1) if bodies else 0,bodyMax=max(bodies) if bodies else 0,
            over700=sum(1 for value in bodies if value>700),coverageTotal=coverage.get('total'),coverageMissing=len(coverage.get('missing') or []),failures=len(failures),atomic=atomic['n'] if atomic else 0,
            atomicDue=atomic['due'] if atomic else 0,lastNotesCost=note_cost,
            lastNotesStatus=note['status'] if note else None))
    report=dict(createdAt=datetime.now(timezone.utc).isoformat(),database=str(Path(args.db).resolve()),lessons=lessons,
        gates=dict(scope='仅统计未删除的活动课次',fallbackZero=all(x['fallback']==0 for x in lessons if not x['deleted']),bodyMax700=all(x['bodyMax']<=700 for x in lessons if not x['deleted']),
                   atomic15to25=all(15<=x['atomic']<=25 for x in lessons if not x['deleted'])),
        humanRubric=dict(scale='0-5',dimensions=['覆盖30%','忠实30%','结构15%','清晰15%','学习价值10%'],
                         note='自动指标是基线，不替代人工评分；每课抽3张卡盲评。'))
    json_path=out/'eval-baseline.json'; md_path=out/'eval-baseline.md'
    json_path.write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf8')
    lines=['# 10 节课评估基线','',f"- 生成时间：{report['createdAt']}",f"- 数据库：`{report['database']}`",'',
           '| 课程 | 课次 | 状态 | 卡片 | fallback | 正文中位 | 正文最大 | >700 | 覆盖缺失 | 失败项 | 原子卡 | 到期 | 最近费用 |',
           '|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|']
    for x in lessons:
        lines.append(f"| {x['course']} | {x['title']} | {'历史归档' if x['deleted'] else '活动'} | {x['cards']} | {x['fallback']} | {x['bodyMedian']} | {x['bodyMax']} | {x['over700']} | {x['coverageMissing']} | {x['failures']} | {x['atomic']} | {x['atomicDue']} | {x['lastNotesCost'] if x['lastNotesCost'] is not None else '未计'} |")
    lines += ['', '## 发布门禁', '',
              f"- fallback=0：**{'通过' if report['gates']['fallbackZero'] else '未通过'}**",
              f"- 正文最大≤700：**{'通过' if report['gates']['bodyMax700'] else '未通过'}**",
              f"- 每课原子卡15–25：**{'通过' if report['gates']['atomic15to25'] else '未通过'}**", '',
              '## 人工评分模板', '',
              '每课抽 3 张卡，按 0–5 分评分；覆盖30%、忠实30%、结构15%、清晰15%、学习价值10%。',
              '', '| 课次 | 覆盖 | 忠实 | 结构 | 清晰 | 学习价值 | 备注 |','|---|---:|---:|---:|---:|---:|---|']
    for x in lessons: lines.append(f"| {x['title']} |  |  |  |  |  |  |")
    md_path.write_text('\n'.join(lines)+'\n',encoding='utf8')
    print(json_path); print(md_path)
    for x in lessons: print(f"{x['course']} / {x['title']} [{'历史' if x['deleted'] else '活动'}]: cards={x['cards']} fallback={x['fallback']} max={x['bodyMax']} atomic={x['atomic']}")

if __name__=='__main__': main()
