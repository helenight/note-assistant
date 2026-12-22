"""Read-only progress and candidate extraction; never supplies content to the app."""
import json
import sqlite3
from pathlib import Path

root = Path(__file__).resolve().parents[1]
location = json.loads((root / 'output/real-lesson-v0337/run-location.json').read_text(encoding='utf8'))
db = sqlite3.connect(Path(location['library'], 'courses.sqlite3').as_uri() + '?mode=ro', uri=True)
db.row_factory = sqlite3.Row
task = db.execute('SELECT id,job_id,state,error FROM notes_tasks WHERE lesson_id=? ORDER BY created DESC LIMIT 1', (location['lessonId'],)).fetchone()
snapshot = json.loads(db.execute('SELECT snapshot FROM cloud_jobs WHERE id=?', (task['job_id'],)).fetchone()[0] or '{}')
partial = db.execute('SELECT data FROM cloud_partial WHERE job_id=?', (task['job_id'],)).fetchone()
data = json.loads(partial[0]) if partial else {}
candidate = data.get('candidateNotes') or {}
receipts = []
for row in db.execute('SELECT stage,state,response FROM notes_receipts WHERE task_id=? ORDER BY stage', (task['id'],)):
    response = json.loads(row['response'] or '{}')
    content = (response.get('choices') or [{}])[0].get('message', {}).get('content', '')
    try:
        parsed = json.loads(content)
    except (ValueError, TypeError):
        parsed = None
    receipts.append(dict(stage=row['stage'], state=row['state'], reused=bool(response.get('_reusedFromJobId')), usage=response.get('usage'), parsed=parsed))
db.close()
target = root / 'verification/implementation-20261017/live-audit'
target.mkdir(exist_ok=True)
(target / 'candidate.json').write_text(json.dumps(candidate, ensure_ascii=False, indent=2), encoding='utf8')
(target / 'receipts.json').write_text(json.dumps(receipts, ensure_ascii=False, indent=2), encoding='utf8')
(target / 'source-evidence.json').write_text(json.dumps(snapshot.get('notesPlan', {}).get('modelEvidence', []), ensure_ascii=False, indent=2), encoding='utf8')
blocks = candidate.get('blocks', [])
(target / 'candidate-cards.txt').write_text('\n\n'.join(f"CARD {i+1:02} {b.get('title', '')}\n{b.get('text', '')}" for i, b in enumerate(blocks)), encoding='utf8')
print(json.dumps(dict(task=dict(task), completed=data.get('completedBatches'), total=data.get('totalBatches'), receipts=len(receipts), reused=sum(r['reused'] for r in receipts), candidateCards=len(blocks), titles=[b.get('title') for b in blocks], usage=data.get('usage')), ensure_ascii=False))
