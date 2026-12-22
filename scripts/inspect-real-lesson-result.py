"""Audit structural evidence of the actual completed lesson, without modifying it."""
import hashlib
import html
import json
import sqlite3
import sys
from pathlib import Path

root=Path(__file__).resolve().parents[1];sys.path.insert(0,str(root/'worker'))
from main import document_text,render_html
import note_document
out=root/'output/real-lesson-20261015';audit=root/'verification/real-lesson-20261015'
data=json.loads((out/'lesson.json').read_text(encoding='utf8'));notes=json.loads((out/'notes-result.json').read_text(encoding='utf8'))
location=json.loads((out/'run-location.json').read_text(encoding='utf8'))
db=sqlite3.connect(Path(location['library'],'courses.sqlite3').as_uri()+'?mode=ro',uri=True)
modes=dict(db.execute('SELECT mode,COUNT(*) FROM segment_review_mode GROUP BY mode').fetchall())
frozen=json.loads(db.execute('SELECT snapshot FROM cloud_jobs WHERE id=?',(data['automaticNotes']['job_id'],)).fetchone()[0]);db.close()
frozen_sources={s['id']:s for s in frozen['evidence']}
(audit/'generation-source-snapshot.json').write_text(json.dumps(frozen['evidence'],ensure_ascii=False,indent=2),encoding='utf8')
segments={s['id']:(m,s) for m in data['materials'] for s in m['segments']}
ids={b['id'] for b in data['blocks']};cards=[]
for i,b in enumerate(data['blocks']):
    sources=[segments.get(s['segmentId']) for s in b['sources']]
    cards.append({'number':i+1,'id':b['id'],'title':b['title'],'text':document_text(b['content']),'characters':len(document_text(b['content'])),
      'sourceCount':len(b['sources']),'invalidSourceIds':[s['segmentId'] for s in b['sources'] if s['segmentId'] not in segments],
      'hasClassroomSource':any(x and x[0].get('materialRole',{}).get('role')=='lecture' for x in sources),
      'sources':[{'file':m['name'],'location':s['page'],'id':s['id']} for x in sources if x for m,s in [x]],
      'links':[{'id':l['targetId'],'title':l['title'],'targetExists':l['targetId'] in ids} for l in b.get('links',[])],
      'isSourceStale':b.get('source_stale'),'annotations':len(b.get('annotations',[]))})
quotes=[]
for b in notes['blocks']:
    for q in b.get('evidenceQuotes',[]):
        origin=frozen_sources.get(q['sourceId']);quotes.append({'title':b['title'],'quote':q['quote'],'sourceId':q['sourceId'],'verbatimInFrozenSource':bool(origin and q['quote'] in origin['text'])})
evidence={'cards':cards,'reviewModes':modes,'humanConfirmedSegments':modes.get('manual',0),'sourceQuotes':quotes,'quality':notes.get('quality'),
          'fileHashes':{file.name:hashlib.sha256(file.read_bytes()).hexdigest() for file in out.glob('跨膜运输·应用自动生成原稿.*')}}
(audit/'structural-evidence.json').write_text(json.dumps(evidence,ensure_ascii=False,indent=2),encoding='utf8')
(audit/'cards-for-review.txt').write_text('\n\n'.join(f"CARD {b['number']:02}: {b['title']}\nID {b['id']}\n{b['text']}\nSOURCES "+'; '.join(s['file']+' '+s['location'] for s in b['sources']) for b in cards),encoding='utf8')
(out/'summary-preview.html').write_text(''.join('<article class="summary-card"><h3>'+html.escape(s['title'])+'</h3>'+render_html(note_document.document(s['text']))+'</article>' for s in notes['summary']),encoding='utf8')
print(json.dumps({'cards':len(cards),'humanConfirmedSegments':modes.get('manual',0),'cardsWithLectureSource':sum(b['hasClassroomSource'] for b in cards),'invalidSources':sum(len(b['invalidSourceIds']) for b in cards),'links':sum(len(b['links']) for b in cards),'missingTargets':sum(not l['targetExists'] for b in cards for l in b['links']),'quotes':len(quotes),'unmatchedQuotes':sum(not q['verbatimInFrozenSource'] for q in quotes),'cardCharacters':sum(b['characters'] for b in cards)},ensure_ascii=False))
