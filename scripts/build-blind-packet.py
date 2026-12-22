#!/usr/bin/env python3
"""Render a blind scoring packet from packet.json (production + shadow cards).

Origin labels never reach the page: cards keep only a neutral id, the same
per-lesson lecture excerpt is shown for every card, and the mapping stays in
key.json so scores can be decoded only after scoring.
"""
import argparse
import html
import json
from datetime import datetime
from pathlib import Path

CRITERIA = [
    ('coverage', '覆盖', '课堂讲到的关键机制/条件/数值是否都在卡里'),
    ('fidelity', '忠实', '有没有课堂没讲却被写成确定结论的内容'),
    ('structure', '结构', '结论、机制、易错点是否层次清楚'),
    ('clarity', '清晰', '术语、句子是否读得懂，不靠猜'),
    ('value', '学习价值', '这张卡是否值得拿来自测或复习'),
]


def esc(value):
    return html.escape(str(value or ''))


def render(packet, out):
    stamp = datetime.now().strftime('%Y-%m-%d %H:%M')
    storage = 'blind-scoring-' + (str(packet.get('stamp', ''))[:10].replace('-', '') or datetime.now().strftime('%Y%m%d')) + '-' + str(len(packet.get('items') or []))
    items = packet['items']
    lectures = packet.get('lectures') or {}
    by_lesson = {}
    for item in items:
        by_lesson.setdefault(item['lesson'], []).append(item)
    criteria_html = ''.join(
        f'<label class="crit"><span>{esc(label)}</span><select data-k="{key}">'
        '<option value="">–</option>' + ''.join(f'<option>{n}</option>' for n in range(6)) + '</select></label>'
        for key, label, hint in CRITERIA)
    sections = []
    for lesson, cards in by_lesson.items():
        lecture = lectures.get(lesson) or {}
        lecture_html = ''
        if (lecture.get('text') or '').strip():
            main_label = '本课课堂转写（机器整理版：口语转书面，不改事实）' if (lecture.get('raw') or '').strip() else '本课课堂转写（机器校对版）'
            lecture_html = (f'<details class="lecture"><summary>{main_label} · {esc(lecture.get("name"))}</summary>'
                            f'<pre>{esc(lecture["text"])}</pre></details>')
        if (lecture.get('raw') or '').strip():
            lecture_html += (f'<details class="lecture"><summary>原始语音转写（未整理，供对照）</summary>'
                             f'<pre>{esc(lecture["raw"])}</pre></details>')
        cards_html = []
        for card in cards:
            match = (card.get('match') or '').strip()
            match_html = (f'<details class="match"><summary>对应的课堂原文（按术语重合自动定位，可能不完全对齐）</summary>'
                          f'<pre>{esc(match)}</pre></details>') if match else ''
            cards_html.append(f'''
      <article class="card" data-id="{esc(card['id'])}">
        <header><span class="kind">{esc(card['kind'] or '知识卡')}</span><h3>{esc(card['title'])}</h3></header>
        <pre class="body">{esc(card['text'])}</pre>
        {match_html}
        <div class="score">
          {criteria_html}
          <label class="wrong"><input type="checkbox" data-k="wrong"> 有事实错误</label>
          <label class="note">备注<textarea data-k="note" rows="2" placeholder="具体哪一句、错在哪里"></textarea></label>
        </div>
      </article>''')
        sections.append(f'''
    <section class="lesson">
      <h2>{esc(lesson)}<small>本课 {len(cards)} 张（已打乱，不分来源）</small></h2>
      {lecture_html}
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
.lead{{color:var(--muted);margin:0 0 18px}}.rules{{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:14px 16px;margin-bottom:10px}}
.rules ol{{margin:6px 0 0;padding-left:20px}}.bars{{position:sticky;top:0;z-index:5;background:var(--bg);padding:10px 0;display:flex;gap:10px;align-items:center;flex-wrap:wrap}}
.progress{{flex:1;min-width:200px;height:8px;background:var(--line);border-radius:99px;overflow:hidden}}
.progress i{{display:block;height:100%;width:0;background:var(--accent);transition:width .2s}}
button{{font:inherit;border:1px solid var(--line);background:var(--panel);color:var(--ink);border-radius:8px;padding:6px 12px;cursor:pointer}}
button.primary{{background:var(--accent);color:#fff;border-color:transparent}}
.card{{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:16px;margin:12px 0}}
.card header{{display:flex;gap:10px;align-items:baseline}}.kind{{font-size:11px;color:var(--accent);border:1px solid var(--accent);border-radius:99px;padding:1px 8px;white-space:nowrap}}
pre{{white-space:pre-wrap;word-break:break-word;font:inherit;margin:8px 0}}
.body{{font-size:15px}}.lecture pre{{color:var(--muted);font-size:13px;background:rgba(127,127,127,.06);padding:10px;border-radius:8px;max-height:340px;overflow:auto}}
.match pre{{color:var(--muted);font-size:13px;background:rgba(36,92,74,.06);padding:10px;border-radius:8px;margin-top:6px;max-height:260px;overflow:auto}}
details summary{{cursor:pointer;font-size:13px;color:var(--muted)}}
.score{{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:8px;margin-top:14px;border-top:1px dashed var(--line);padding-top:12px}}
.crit{{display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--muted)}}.crit select{{font:inherit;padding:4px;border:1px solid var(--line);border-radius:6px;background:var(--panel);color:var(--ink)}}
.wrong{{display:flex;gap:6px;align-items:center;font-size:13px;color:var(--warn)}}.note{{grid-column:1/-1;display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--muted)}}
.note textarea{{font:inherit;padding:8px;border:1px solid var(--line);border-radius:8px;background:var(--panel);color:var(--ink);resize:vertical}}
.muted{{color:var(--muted)}}
@media (max-width:720px){{.score{{grid-template-columns:repeat(2,1fr)}}}}
@media print{{.bars,.rules{{display:none}}.card{{break-inside:avoid}}body{{background:#fff}}}}
</style></head><body><main>
<h1>知识卡盲评表</h1>
<p class="lead">生成于 {stamp} · 共 {len(by_lesson)} 个课次、{len(items)} 张卡。卡片来源已隐藏并打乱顺序，评完再解盲。</p>
<div class="rules"><strong>怎么评</strong>
<ol>
<li>每张卡下方有“对应的课堂原文”，是按术语重合自动定位的同一份课堂转写片段；定位不准时往上翻到本课完整转写。</li>
<li>课堂转写分两版：默认展开的是“机器整理版”（口语转书面，可能有措辞改写），另一份是“原始语音转写”。判断“忠实”时以意思为准；怀疑整理版改动了原话，就对照原始转写。</li>
<li>五项各 0–5 分：0 = 完全不可用，3 = 基本可用但需修改，5 = 可以直接拿来复习。</li>
<li>只要卡片写了课堂没讲的内容并当成事实，勾选“有事实错误”，并在备注写明原句。</li>
<li>“覆盖”看课堂讲到的机制、条件、数值是否都在；“忠实”看有没有扩写或确定化改写；“学习价值”看是否值得自测。</li>
<li>不要猜来源；评完点“导出评分 JSON”，再用解盲脚本对照。</li>
</ol></div>
<div class="bars"><div class="progress"><i id="bar"></i></div><span id="count" class="muted">0 / {len(items)} 已评</span>
<button id="export" class="primary">导出评分 JSON</button><button id="reset">清空本机评分</button></div>
{''.join(sections)}
</main>
<script>
const KEY='{storage}';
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
 link.download='blind-scores-'+new Date().toISOString().slice(0,10)+'.json';link.click();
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
    parser.add_argument('--packet', required=True)
    parser.add_argument('--out', required=True)
    parser.add_argument('--lectures', help='JSON mapping lesson -> {name, text} to use instead of the snapshot excerpt')
    args = parser.parse_args()
    packet = json.loads(Path(args.packet).read_text(encoding='utf8'))
    if args.lectures:
        packet['lectures'] = json.loads(Path(args.lectures).read_text(encoding='utf8'))
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    render(packet, out)
    print(out)


if __name__ == '__main__':
    main()
