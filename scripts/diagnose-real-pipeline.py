"""Offline reproduction on a disposable DB copy; never changes the paid run."""
import json
import sqlite3
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from worker.main import Store

root = Path(__file__).resolve().parents[1]
source = root / '.test-artifacts/diagnostics-v0335/before-resume.sqlite3'
if not source.exists():
    source = root / '.test-artifacts/real-lesson-v0334-1792122021846/library/courses.sqlite3'
with tempfile.TemporaryDirectory(prefix='pipeline-repro-', dir=root / '.test-artifacts') as folder:
    origin = sqlite3.connect(source.as_uri() + '?mode=ro', uri=True)
    target = sqlite3.connect(Path(folder) / 'courses.sqlite3')
    origin.backup(target)
    origin.close()
    target.close()
    store = Store(folder)
    blocked = store.rows("SELECT p.*,m.name FROM material_pipeline p JOIN materials m ON m.id=p.material_id WHERE p.state='blocked' AND p.error='资料尚未完成校对'")
    assert blocked, 'Saved real failure fixture not found'
    failures = []
    for row in blocked:
        key = row['material_id']
        data = store.review_store.listing(store, key)
        snap = json.loads(store.cloud_store.job(store, data['jobId'])['snapshot'])
        differences = []
        for ref in snap.get('referenceEvidence', []):
            current = store.exists('segments', ref['id'])
            if current[ref['basis']] != ref['text'] or ref['basis'] == 'text' and current['version'] != ref['version']:
                mode = store.db.execute('SELECT mode FROM segment_review_mode WHERE segment_id=?', (ref['id'],)).fetchone()
                differences.append(dict(location=ref['location'], basis=ref['basis'], oldVersion=ref['version'], version=current['version'], sameText=current[ref['basis']]==ref['text'], mode=dict(mode) if mode else None))
        print(json.dumps(dict(handsFree=snap.get('handsFree'), evidenceCount=len(snap.get('evidence', [])), changedReferences=len(differences), examples=differences[:2]), ensure_ascii=False))
        print(json.dumps(dict(name=row['name'], spans=len(data['segments']), textStale=sum(s['textStale'] for s in data['segments']), referenceStale=sum(s['referenceStale'] for s in data['segments']), pending=sum(e['state']=='pending' for s in data['segments'] for e in s['edits'])), ensure_ascii=False))
        # Restore only the failed transition's precondition, on the copy.
        store.db.execute("UPDATE material_pipeline SET state='queued_organize' WHERE material_id=?", (key,))
        store.db.commit()
        try:
            store.pipeline_store.dispatch(store, 'pipeline.organize_local', dict(materialId=key))
            state = store.db.execute('SELECT state FROM material_pipeline WHERE material_id=?', (key,)).fetchone()[0]
            assert state == 'queued_proofread', state
        except ValueError as error:
            failures.append(row['name'] + ': ' + str(error))
    store.db.close()
    assert not failures, 'Automatic completed proofreading cannot finalize: ' + '; '.join(failures)
