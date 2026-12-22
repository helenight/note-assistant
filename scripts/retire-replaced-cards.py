"""Retire automatic cards a replaced edition left behind. No model call, no network.

Uses the same ownership rule as adoption: only cards whose body still equals what
the pipeline wrote leave the lesson, and they land in the recycle bin behind a
version snapshot the user can restore.
"""
import argparse, json, sys
from pathlib import Path
root = Path(__file__).resolve().parents[1]; sys.path.insert(0, str(root))
from worker.main import Store

p = argparse.ArgumentParser()
p.add_argument('--library', required=True)
p.add_argument('--lesson', required=True)
p.add_argument('--job', required=True, help='the adopted job whose replaceJobId chain is retired')
p.add_argument('--reason', default='清理重复自动卡片前')
a = p.parse_args()
s = Store(Path(a.library))
job = s.cloud_store.job(s, a.job)
snap = json.loads(job['snapshot'])
if job['target'] != a.lesson or not job['adopted']:
    raise SystemExit('该任务不属于本课或尚未采纳')
with s.db:
    if s.lesson(a.lesson)['blocks']:
        s.features_store.create_version(s, a.lesson, a.reason, commit=False)
    retired = s.generated_blocks.retire(s, a.lesson, snap)
left = s.lesson(a.lesson)['blocks']
print(json.dumps(dict(retired=len(retired), remaining=len(left)), ensure_ascii=False))
s.db.close()
