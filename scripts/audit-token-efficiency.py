"""Read-only accounting. Never count stage receipts again on top of their job."""
import json, sqlite3
from pathlib import Path

root = Path(__file__).resolve().parents[1]
out = root / 'output/real-lesson-v0337'
location = json.loads((out / 'run-location.json').read_text(encoding='utf8'))
db = sqlite3.connect(Path(location['library'], 'courses.sqlite3').as_uri() + '?mode=ro', uri=True)
db.row_factory = sqlite3.Row
totals, rows, uncertain = {}, [], []
for record in db.execute('SELECT id,action,status,usage,cost,adopted FROM cloud_jobs WHERE target=? ORDER BY created', (location['lessonId'],)):
    row = dict(record)
    usage = json.loads(row.pop('usage') or '{}')
    partial = db.execute('SELECT data FROM cloud_partial WHERE job_id=?', (row['id'],)).fetchone()
    fallback = json.loads(partial[0]).get('usage', {}) if partial else {}
    # A process interruption may leave its known batch counters only in the
    # durable checkpoint. Use those only when the job has no returned counters.
    if 'prompt_tokens' not in usage and 'completion_tokens' not in usage:
        usage = {**usage, **fallback}
    row.update(usage=usage, input=usage.get('prompt_tokens', 0), output=usage.get('completion_tokens', 0))
    rows.append(row)
    total = totals.setdefault(row['action'], dict(input=0, output=0, cached=0, localReusedStages=0, reusedPages=0, seconds=0, unreportedBatches=0))
    for source, target in [('prompt_tokens', 'input'), ('completion_tokens', 'output'), ('cached_tokens', 'cached'), ('reusedSourceBatches', 'localReusedStages'), ('reusedPages', 'reusedPages'), ('seconds', 'seconds'), ('unreportedBatches', 'unreportedBatches')]:
        total[target] += usage.get(source, 0) or 0
    if row['status'] in {'unknown', 'running'} or usage.get('unreportedBatches'):
        uncertain.append(dict(id=row['id'], action=row['action'], status=row['status'], unreportedBatches=usage.get('unreportedBatches'), amount='unknown; not zero'))
latest = db.execute('SELECT id,job_id,state FROM notes_tasks WHERE lesson_id=? ORDER BY created DESC LIMIT 1', (location['lessonId'],)).fetchone()
workflow_notes = dict(input=0, output=0, cached=0, uniqueRequests=0, reusedRequests=0, unknownRequests=0, models={})
if latest:
    seen = set()
    for receipt in db.execute('SELECT stage,state,response FROM notes_receipts WHERE task_id=? ORDER BY stage', (latest['id'],)):
        response = json.loads(receipt['response'] or '{}')
        if response.get('localStage') or response.get('_publicSources') or response.get('notSubmitted'):
            continue
        fingerprint = response.get('_requestFingerprint', 'stage:' + str(receipt['stage']))
        if fingerprint in seen:
            continue
        seen.add(fingerprint)
        returned = response.get('usage') or {}
        if receipt['state'] != 'received' or not all(type(returned.get(k)) in {int,float} and returned[k]>=0 for k in ('prompt_tokens','completion_tokens')):
            workflow_notes['unknownRequests'] += 1
            continue
        workflow_notes['uniqueRequests'] += 1
        workflow_notes['reusedRequests'] += bool(response.get('_reusedFromJobId'))
        workflow_notes['input'] += returned['prompt_tokens']
        workflow_notes['output'] += returned['completion_tokens']
        workflow_notes['cached'] += returned.get('prompt_tokens_details', {}).get('cached_tokens', 0) or 0
        model = response.get('model') or 'provider-did-not-report-model'
        by_model = workflow_notes['models'].setdefault(model, dict(input=0, output=0, requests=0))
        by_model['input'] += returned['prompt_tokens']
        by_model['output'] += returned['completion_tokens']
        by_model['requests'] += 1
db.close()
known = sum(v['input'] + v['output'] for v in totals.values())
complete = any(r['action']=='notes' and r['status']=='completed' and r['adopted'] for r in rows)
source_known = sum(v['input'] + v['output'] for k, v in totals.items() if k != 'notes')
workflow_known = source_known + workflow_notes['input'] + workflow_notes['output']
result = dict(baselineKnownTokens=2960271, currentKnownTokens=known, comparisonEligible=False, knownReductionPercent=None, cumulativeDevelopmentUsage=True, actions=totals, jobs=rows, unknown=uncertain,
              method='All jobs in the fresh four-source run, including returned usage from failed attempts. Restored PDF pages counted on their original jobs. Audio seconds separate. Cached tokens remain included in input. No stage receipt double-counting. No provider invoice queried.',
              limitation='Known-token comparison only. Unknown responses in either run prevent claiming a complete billed-total reduction. Quality acceptance is independent.')
result['reconstructedFinalWorkflow'] = dict(notes=workflow_notes, sourceJobsKnownTokens=source_known, knownTokens=workflow_known, comparisonEligible=complete and latest['state']=='ready', knownReductionPercent=round((1-workflow_known/2960271)*100, 2) if complete and latest['state']=='ready' else None, actualSecondColdRun=False,
    method='Read the final/current task exact raw request receipts, including origins reused from earlier tasks, counting each fingerprint once; add all known source-processing job tokens (including their failed trials). This is a workflow reconstruction, not a second fresh cold run or the amount newly charged during this resume. The cumulative actual development total is currentKnownTokens. Cached tokens stay in input. Unknown responses and audio seconds remain separate.')
target = root / 'verification/implementation-20261017/token-comparison.json'
target.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf8')
print(json.dumps({k: v for k, v in result.items() if k not in {'jobs', 'method', 'limitation'}}, ensure_ascii=False))
