"""Offline isolated replay. No provider calls, no modification to source data."""
from pathlib import Path
import sys
import json
import sqlite3
import tempfile
from contextlib import closing

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from worker.main import Store
from worker import review_assist

def replay(source,all_pending=False,verify=False,independent=False):
    with tempfile.TemporaryDirectory(prefix='review-pilot-') as directory:
        dest=Path(directory)/'courses.sqlite3'
        with closing(sqlite3.connect(source.resolve().as_uri()+'?mode=ro',uri=True)) as src,closing(sqlite3.connect(dest)) as dst:
            src.backup(dst)
        store=Store(directory)
        try:
            if all_pending:
                total=confirmed=accepted=kept=eligible=0
                for row in store.rows("""SELECT m.id,l.title,count(*) AS n FROM materials m
                    JOIN lessons l ON l.id=m.lesson_id JOIN segments s ON s.material_id=m.id
                    WHERE m.kind='audio' AND s.active AND NOT s.reviewed GROUP BY m.id ORDER BY l.title"""):
                    total+=row['n']
                    try:
                        plan=store.dispatch('review.assist_preview',dict(materialId=row['id']))
                    except ValueError as error:
                        print(row['title'],row['n'],error,flush=True)
                        continue
                    counts=plan['counts']
                    confirmed+=counts['confirmed']
                    accepted+=counts['accepted']
                    kept+=counts['kept']
                    run=None
                    if (verify or independent) and (counts['accepted'] or counts['kept']):
                        def state():
                            return store.rows('SELECT id,text,reviewed FROM segments WHERE material_id=? AND active=1 ORDER BY id',(row['id'],))
                        before=state()
                        run=store.dispatch('review.assist_local',dict(materialId=row['id'],signature=plan['signature']))
                        after=state()
                        assert run['counts']==counts
                        expected={d['segmentId'] for d in plan['decisions'] if d['confirm']}
                        assert {a['id'] for a,b in zip(before,after) if not a['reviewed'] and b['reviewed']}==expected
                        assert all(a==b for a,b in zip(before,after) if a['reviewed'])
                    if independent:
                        try:
                            snap=store.dispatch('cloud.snapshot',dict(action='proofread',materialId=row['id'],assist=True,independentReview=True))
                            targets=snap['assistTargets']
                        except ValueError as error:
                            if '没有仅剩一条明确替换建议' not in str(error):raise
                            targets=[]
                        eligible+=len(targets)
                        print('  single-issue candidates (no model call):',len(targets),flush=True)
                    if run:
                        store.dispatch('review.assist_undo',dict(jobId=run['jobId']))
                        assert state()==before
                    print(row['title'],row['n'],'->',row['n']-counts['confirmed'],flush=True)
                print('Total pending',total,'confirmed',confirmed,'accepted',accepted,'kept',kept,'remaining',total-confirmed)
                if independent:print('Eligible for independent review, NOT auto-confirmed:',eligible)
                return
            for title in ('细胞骨架','细胞信号转导1'):
                mid=store.rows("SELECT m.id FROM materials m JOIN lessons l ON l.id=m.lesson_id WHERE m.kind='audio' AND l.title=?",(title,))[0]['id']
                def status():
                    return store.rows("SELECT s.id,s.text,s.reviewed,s.original FROM segments s WHERE material_id=? AND active=1 ORDER BY position",(mid,))
                before=status()
                print(title,'active',len(before),'pending',sum(not s['reviewed'] for s in before),flush=True)
                if not any(not s['reviewed'] for s in before):
                    try:store.dispatch('review.assist_preview',dict(materialId=mid))
                    except ValueError as error:print('protected:',error)
                    else:raise AssertionError('confirmed material must be protected')
                    assert status()==before
                    review=store.dispatch('proofread.list',dict(materialId=mid))
                    truth={r['id']:r['text'] for r in before}
                    job=store.rows('SELECT snapshot,result FROM cloud_jobs WHERE id=?',(review['jobId'],))[0]
                    original={s['id']:s['text'] for s in json.loads(job['snapshot'])['materialSegments']}
                    targets=[]
                    for s in json.loads(job['result'])['segments']:
                        if s['segmentId'] not in truth:continue
                        edits=[dict(e,id=str(i)) for i,e in enumerate(s['edits'])]
                        if edits:targets.append(dict(id=s['segmentId'],text=original[s['segmentId']],edits=edits))
                    snap=dict(assistTargets=targets,assistLocal=True,localRules=2,
                              referenceEvidence=json.loads(job['snapshot']).get('referenceEvidence',[]))
                    plan=review_assist.assess(snap,review_assist.local_plan(snap))
                    matched=total=0
                    for t,d in zip(targets,plan['decisions']):
                        if not d['confirm']:continue
                        total+=1
                        rendered=store.review_store.rendered(t['text'],[dict(e,state='accepted' if v['decision']=='accept' else 'ignored')
                                                                      for e,v in zip(t['edits'],d['edits'])])
                        matched+=rendered==truth[t['id']]
                    print('historical candidate segments',len(targets),'local full confirms',total,'exact matches to saved edition',matched,flush=True)
                    continue
                preview=store.dispatch('review.assist_preview',dict(materialId=mid))
                print('local plan',preview['counts'],'memory pairs',len(preview['memory']),flush=True)
                applied=store.dispatch('review.assist_local',dict(materialId=mid,signature=preview['signature']))
                after=status()
                assert all(x==y for x,y in zip(before,after) if x['reviewed'])
                print('remaining',sum(not r['reviewed'] for r in after),flush=True)
                if preview['counts']['accepted']:
                    store.dispatch('review.assist_undo',dict(jobId=applied['jobId']))
                    assert status()==before
                    print('undo restored text and review flags')
        finally:store.db.close()

if __name__=='__main__':replay(Path(sys.argv[1]),'--all-pending' in sys.argv or '--independent' in sys.argv,'--verify' in sys.argv,'--independent' in sys.argv)
