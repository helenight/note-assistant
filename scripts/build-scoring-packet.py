#!/usr/bin/env python3
"""Build a local, self-contained blind-scoring packet.

Reads the library read-only, samples cards per lesson and prints the card body
next to the classroom evidence it cites. Scoring stays in the browser and can
be exported as JSON; nothing is uploaded and no model is called.
"""
import argparse
import html
import json
import random
import sqlite3
from datetime import datetime
from pathlib import Path

CRITERIA = [
    ('coverage', '覆盖', '课堂讲到的关键机制/条件/数值是否都在卡里'),
    ('fidelity', '忠实', '有没有课堂没讲却被写成确定结论的内容'),
    ('structure', '结构', '结论、机制、易错点是否层次清楚'),
    ('clarity', '清晰', '术语、句子是否读得懂，不靠猜'),
    ('value', '学习价值', '这张卡是否值得拿来自测或复习'),
]


def collect_text(node, target):
    if not isinstance(node, dict):
        return
    if node.get('type') == 'text':
        target.append(str(node.get('text') or ''))
        return
    for child in node.get('content', []) or []:
        collect_text(child, target)


def doc_parts(node):
    """Return (body_text, details_text) for a saved card document."""
    body, details = [], []
    for child in (node or {}).get('content', []) or []:
        if isinstance(child, dict) and child.get('type') == 'noteDetails':
            collect_text(child, details)
        else:
            collect_text(child, body)
    return ''.join(body).strip(), '\n'.join(part for part in details if part.strip()).strip()


def esc(value):
    return html.escape(str(value or ''))


def sample_cards(db, per_lesson, include_archived=False):
    lessons = list(db.execute('''SELECT l.id,l.title,l.chapter,c.name AS course,c.created AS course_created,l.created AS lesson_created,
        EXISTS(SELECT 1 FROM deleted_records d WHERE d.table_name='lessons' AND d.id=l.id) AS deleted
        FROM lessons l JOIN courses c ON c.id=l.course_id ORDER BY c.created,l.created'''))
    packet = []
    for lesson in lessons:
        if lesson['course'] == '测试':
            continue
        if lesson['deleted'] and not include_archived:
            continue
        rows = list(db.execute('''SELECT b.id,b.title,b.kind,b.content,b.sources FROM blocks b
            WHERE b.lesson_id=? AND b.id NOT IN (SELECT id FROM deleted_records WHERE table_name='blocks')
            ORDER BY b.position,b.id''', (lesson['id'],)))
        if not rows:
            continue
        rng = random.Random(lesson['id'])
        chosen = rng.sample(rows, min(per_lesson, len(rows)))
        cards = []
        for row in chosen:
            try:
                body, details = doc_parts(json.loads(row['content']))
            except (TypeError, ValueError):
                body, details = '', ''
            if not body or body.startswith('本单元整理未完整返回') or body.startswith('本单元自动写作未完成'):
                continue
            sources = []
            try:
                refs = json.loads(row['sources'] or '[]')
            except (TypeError, ValueError):
                refs = []
            for ref in refs[:4]:
                segment = db.execute('''SELECT s.id,s.page,s.text,m.name AS material,m.kind FROM segments s
                    JOIN materials m ON m.id=s.material_id WHERE s.id=?''', (ref.get('segmentId'),)).fetchone()
                if not segment:
                    continue
                text = (segment['text'] or '').strip()
                sources.append({'material': segment['material'], 'kind': segment['kind'],
                                'page': segment['page'], 'text': text[:900] + ('…' if len(text) > 900 else '')})
            cards.append({'id': row['id'], 'title': row['title'], 'kind': row['kind'],
                          'body': body, 'details': details, 'sources': sources})
        if cards:
            packet.append({'lessonId': lesson['id'], 'lesson': lesson['title'], 'course': lesson['course'],
                           'chapter': lesson['chapter'], 'deleted': bool(lesson['deleted']), 'cards': cards})
    return packet


def render(packet, out, per_lesson):
    stamp = datetime.now().strftime('%Y-%m-%d %H:%M')
    total = sum(len(lesson['cards']) for lesson in packet)
    criteria_html = ''.join(
        f'<label class="crit"><span>{esc(label)}</span><select data-k="{key}">' +
        '<option value="">–</option>' + ''.join(f'<option>{n}</option>' for n in range(6)) + '</select></label>'
        for key, label, hint in CRITERIA)
    sections = []
    for index, lesson in enumerate(packet):
        cards_html = []
        for card in lesson['cards']:
            evidence = ''.join(
                f'<details class="src"><summary>{esc(src["material"])} · {esc(src["page"])}'
                f'<em>{esc(src["kind"])}</em></summary><pre>{esc(src["text"])}</pre></details>'
                for src in card['sources']) or '<p class="muted">这张卡没有可定位的课堂出处。</p>'
            details = (f'<details class="details"><summary>展开详情（卡片折叠部分）</summary><pre>{esc(card["details"])}</pre></details>'
                       if card['details'] else '')
            cards_html.append(f'''
      <article class="card" data-id="{esc(card['id'])}">
        <header><span class="kind">{esc(card['kind'])}</span><h3>{esc(card['title'])}</h3></header>
        <pre class="body">{esc(card['body'])}</pre>
        {details}
        <div class="evidence"><h4>课堂出处</h4>{evidence}</div>
        <div class="score">
          {criteria_html}
          <label class="wrong"><input type="checkbox" data-k="wrong"> 有事实错误</label>
          <label class="note">备注<textarea data-k="note" rows="2" placeholder="具体哪一句、错在哪里"></textarea></label>
        </div>
      </article>''')
        sections.append(f'''
    <section class="lesson">
      <h2>{esc(lesson['course'])} · {esc(lesson['lesson'])}
        <small>{'历史归档' if lesson['deleted'] else '活动'} · 抽 {len(lesson['cards'])} 张</small></h2>
      {''.join(cards_html)}
    </section>''')
    doc = f'''<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>知识卡盲评表</title>
<style>
:root{{--bg:#f6f4ef;--panel:#fff;--ink:#1f2328;--muted:#6a6f76;--line:#dcd6cc;--accent:#245c4a;--warn:#9a3412}}
@media (prefers-color-scheme:dark){{:root{{--bg:#16181b;--panel:#1e2125;--ink:#e8e6e1;--muted:#9aa0a6;--line:#34383d;--accent:#6fbf9f;--warn:#fca5a5}}}}
*{{box-sizing:border-box}}body{{margin:0;background:var(--bg);color:var(--ink);font:15px/1.65 "Segoe UI","Microsoft YaHei",system-ui,sans-serif}}
main{{max-width:1040px;margin:0 auto;padding:28px 20px 80px}}
h1{{font-size:24px;margin:0 0 6px}}h2{{font-size:18px;margin:36px 0 10px;border-bottom:1px solid var(--line);padding-bottom:6px}}
h2 small{{color:var(--muted);font-weight:400;margin-left:8px;font-size:12px}}h3{{font-size:16px;margin:0}}
h4{{font-size:13px;color:var(--muted);margin:12px 0 6px;font-weight:600}}
.lead{{color:var(--muted);margin:0 0 18px}}.rules{{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:14px 16px;margin-bottom:10px}}
.rules ol{{margin:6px 0 0;padding-left:20px}}.bars{{position:sticky;top:0;z-index:5;background:var(--bg);padding:10px 0;display:flex;gap:10px;align-items:center;flex-wrap:wrap}}
.progress{{flex:1;min-width:200px;height:8px;background:var(--line);border-radius:99px;overflow:hidden}}
.progress i{{display:block;height:100%;width:0;background:var(--accent);transition:width .2s}}
button{{font:inherit;border:1px solid var(--line);background:var(--panel);color:var(--ink);border-radius:8px;padding:6px 12px;cursor:pointer}}
button.primary{{background:var(--accent);color:#fff;border-color:transparent}}
.card{{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:16px;margin:12px 0}}
.card header{{display:flex;gap:10px;align-items:baseline}}.kind{{font-size:11px;color:var(--accent);border:1px solid var(--accent);border-radius:99px;padding:1px 8px;white-space:nowrap}}
pre{{white-space:pre-wrap;word-break:break-word;font:inherit;margin:8px 0}}
.body{{font-size:15px}}.details pre,.src pre{{color:var(--muted);font-size:13px;background:rgba(127,127,127,.06);padding:10px;border-radius:8px}}
details summary{{cursor:pointer;font-size:13px;color:var(--muted)}}.src em{{font-style:normal;margin-left:8px;font-size:11px;border:1px solid var(--line);border-radius:99px;padding:0 6px}}
.score{{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:8px;margin-top:14px;border-top:1px dashed var(--line);padding-top:12px}}
.crit{{display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--muted)}}.crit select{{font:inherit;padding:4px;border:1px solid var(--line);border-radius:6px;background:var(--panel);color:var(--ink)}}
.wrong{{display:flex;gap:6px;align-items:center;font-size:13px;color:var(--warn)}}.note{{grid-column:1/-1;display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--muted)}}
.note textarea{{font:inherit;padding:8px;border:1px solid var(--line);border-radius:8px;background:var(--panel);color:var(--ink);resize:vertical}}
.lesson:first-of-type h2{{margin-top:24px}}.muted{{color:var(--muted)}}
@media (max-width:720px){{.score{{grid-template-columns:repeat(2,1fr)}}}}
@media print{{.bars,.rules{{display:none}}.card{{break-inside:avoid}}body{{background:#fff}}}}
</style></head><body><main>
<h1>知识卡盲评表</h1>
<p class="lead">生成于 {stamp} · 共 {len(packet)} 个课次、{total} 张卡（每课 {per_lesson} 张）。评分只保存在本机浏览器，可随时导出。</p>
<div class="rules"><strong>怎么评</strong>
<ol>
<li>先读卡片正文，再看下面的“课堂出处”；不要先看分数说明再去猜。</li>
<li>五项各 0–5 分：0 = 完全不可用，3 = 基本可用但需修改，5 = 可以直接拿来复习。</li>
<li>只要卡片写了课堂没讲的内容并当成事实，勾选“有事实错误”，并在备注写明原句。</li>
<li>“覆盖”看课堂讲到的机制、条件、数值是否都在；“忠实”看有没有扩写或确定化改写；“学习价值”看是否值得自测。</li>
</ol></div>
<div class="bars"><div class="progress"><i id="bar"></i></div><span id="count" class="muted">0 / {total} 已评</span>
<button id="export" class="primary">导出评分 JSON</button><button id="reset">清空本机评分</button></div>
{''.join(sections)}
</main>
<script>
const KEY='note-scoring-v1';
const state=JSON.parse(localStorage.getItem(KEY)||'{{}}');
const cards=[...document.querySelectorAll('.card')];
function save(){{try{{localStorage.setItem(KEY,JSON.stringify(state));}}catch{{}}}}
function paint(){{
 let done=0;
 for(const card of cards){{
  const id=card.dataset.id,row=state[id]||{{}};
  for(const el of card.querySelectorAll('[data-k]')){{
   const k=el.dataset.k;
   if(el.type==='checkbox')el.checked=!!row[k];
   else el.value=row[k]??'';
  }}
  if(['coverage','fidelity','structure','clarity','value'].every(k=>row[k]!==undefined&&row[k]!==''))done++;
 }}
 document.getElementById('bar').style.width=(cards.length?done/cards.length*100:0)+'%';
 document.getElementById('count').textContent=done+' / '+cards.length+' 已评';
}}
document.addEventListener('input',event=>{{
 const el=event.target,card=el.closest('.card');if(!card)return;
 const id=card.dataset.id;state[id]??={{}};
 const k=el.dataset.k;
 state[id][k]=el.type==='checkbox'?el.checked:el.value;
 save();paint();
}});
document.getElementById('export').addEventListener('click',()=>{{
 const rows=[];
 for(const card of cards){{
  const row=state[card.dataset.id]||{{}};
  rows.push({{cardId:card.dataset.id,lesson:card.closest('.lesson').querySelector('h2').textContent.trim(),
   title:card.querySelector('h3').textContent.trim(),...row}});
 }}
 const blob=new Blob([JSON.stringify({{generatedAt:new Date().toISOString(),cards:rows}},null,2)],{{type:'application/json'}});
 const link=document.createElement('a');link.href=URL.createObjectURL(blob);
 link.download='card-scores-'+new Date().toISOString().slice(0,10)+'.json';link.click();
}});
document.getElementById('reset').addEventListener('click',()=>{{
 if(!confirm('清空本机保存的全部评分？'))return;
 for(const key of Object.keys(state))delete state[key];save();paint();
}});
paint();
</script></body></html>'''
    out.write_text(doc, encoding='utf8')
    return out


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--db', required=True)
    parser.add_argument('--out', required=True)
    parser.add_argument('--per-lesson', type=int, default=3)
    parser.add_argument('--include-archived', action='store_true')
    args = parser.parse_args()
    db = sqlite3.connect(f'file:{Path(args.db).resolve().as_posix()}?mode=ro', uri=True)
    db.row_factory = sqlite3.Row
    packet = sample_cards(db, args.per_lesson, args.include_archived)
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    render(packet, out, args.per_lesson)
    print(out)
    for lesson in packet:
        print(f"{lesson['course']} / {lesson['lesson']}: {len(lesson['cards'])} 张")


if __name__ == '__main__':
    main()
