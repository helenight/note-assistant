"""Read-only ledger reconciliation after the private run; no provider calls."""
import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

root = Path(__file__).resolve().parents[1]
target = root / 'verification/real-lesson-v0337/validation-spend-v0346.json'
spend = json.loads(target.read_text(encoding='utf8'))
location = json.loads((root / 'output/real-lesson-v0337/run-location.json').read_text(encoding='utf8'))
db = sqlite3.connect(Path(location['library'], 'courses.sqlite3').as_uri() + '?mode=ro', uri=True)
db.row_factory = sqlite3.Row
rows = db.execute('SELECT j.id,j.status,j.usage,p.data FROM cloud_jobs j LEFT JOIN cloud_partial p ON p.job_id=j.id WHERE j.created>=?', (spend['invocationStarted'],)).fetchall()
if any(row['status'] == 'running' for row in rows):
    raise SystemExit('Run is still active; leave the live monitor file unchanged.')
total = prompt = completion = unknown = 0
details = []
for row in rows:
    usage = json.loads(row['usage'] or '{}')
    if not usage.get('prompt_tokens'):
        usage = json.loads(row['data'] or '{}').get('usage', {})
    models = usage.get('models', {})
    cost = sum(m.get('cost', 0) for m in models.values()) if models else (usage.get('prompt_tokens', 0) * 12 + usage.get('completion_tokens', 0) * 36) / 1e6
    cost += usage.get('searchFee', 0) or 0
    uncertain = db.execute("SELECT COUNT(*) FROM notes_receipts r JOIN notes_tasks t ON t.id=r.task_id WHERE t.job_id=? AND r.state='dispatching'", (row['id'],)).fetchone()[0]
    unreported = max(usage.get('unreportedBatches', 0) or 0, uncertain, 1 if row['status'] == 'unknown' else 0)
    details.append(dict(jobId=row['id'], status=row['status'], estimatedRmb=cost, unreportedBatches=unreported, models=models))
    total += cost
    unknown += unreported
    prompt += usage.get('prompt_tokens', 0)
    completion += usage.get('completion_tokens', 0)
db.close()
spend.update(estimatedRmb=total, unreportedBatches=unknown, newJobs=len(rows), promptTokens=prompt, completionTokens=completion, finalizedAt=datetime.now(timezone.utc).isoformat(), activePaidJobs=0, jobs=details, providerInvoiceQueried=False)
target.write_text(json.dumps(spend, ensure_ascii=False, indent=2), encoding='utf8')
print(json.dumps({k:v for k,v in spend.items() if k!='jobs'}, ensure_ascii=False))
