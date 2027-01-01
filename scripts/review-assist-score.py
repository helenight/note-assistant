"""Read-only local benchmark. No Store migration, network, or edits to either DB."""
import argparse
import json
import sqlite3
import sys
from contextlib import closing
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from worker import review_assist as assist
from worker.review_store import rendered


def connect(path):
    db = sqlite3.connect(path.resolve().as_uri() + '?mode=ro', uri=True)
    db.row_factory = sqlite3.Row
    return closing(db)


def samples(db):
    jobs = db.execute("""SELECT j.id,j.material_id,l.title FROM cloud_jobs j
        JOIN materials m ON m.id=j.material_id JOIN lessons l ON l.id=m.lesson_id
        WHERE j.adopted AND j.action='proofread' AND m.kind='audio'
        AND json_extract(j.snapshot,'$.assistVersion') IS NULL ORDER BY j.created DESC""")
    seen = set()
    for job in jobs:
        mid = job['material_id']
        if mid in seen:
            continue
        seen.add(mid)
        rows = db.execute("""SELECT s.id,s.text,s.reviewed,mode.mode,r.base_text,
            s.version=r.version AS current FROM segments s JOIN proofread_reviews r ON s.id=r.segment_id
            LEFT JOIN segment_review_mode mode ON mode.segment_id=s.id
            WHERE s.active AND r.job_id=? ORDER BY s.position""", (job['id'],)).fetchall()
        truth = {r['id']:r['text'] for r in rows if r['reviewed'] and r['mode']=='manual'}
        if truth:
            # Never score against suggestions edited by the user after adoption.
            job_data = db.execute("SELECT snapshot,result FROM cloud_jobs WHERE id=?", (job['id'],)).fetchone()
            original = {s['id']:s['text'] for s in json.loads(job_data['snapshot'])['materialSegments']}
            targets = []
            for span in json.loads(job_data['result'])['segments']:
                sid = span['segmentId']
                if sid in truth and sid in original and span['edits']:
                    edits = [dict(e,id=str(i)) for i,e in enumerate(span['edits'])]
                    targets.append(dict(id=sid,text=original[sid],edits=edits))
            yield job['title'],targets,truth
        pending = []
        for row in rows:
            if row['reviewed'] or not row['current']:
                continue
            edits = [dict(json.loads(e['detail']),id=e['id'],state=e['state']) for e in db.execute(
                "SELECT * FROM proofread_edits WHERE job_id=? AND segment_id=? ORDER BY rowid", (job['id'],row['id']))]
            remaining = [e for e in edits if e['state']=='pending']
            if not remaining or row['text'] != rendered(row['base_text'],edits):
                continue
            flagged = any(e['state']=='flagged' for e in edits) or '待确认' in row['text'] or '〔?〕' in row['text']
            pending.append(dict(id=row['id'],text=row['text'],baseText=row['base_text'],edits=remaining,flagged=flagged))
        if pending:
            yield job['title'],pending,None


def score(db,verbose):
    totals = [0,0,0]
    for title,targets,truth in samples(db):
        snap = dict(assistTargets=targets)
        plan = assist.assess(snap,assist.local_plan(snap))
        c = plan['counts']
        if truth is None:
            totals = [a+b for a,b in zip(totals,[len(targets),c['accepted'],c['confirmed']])]
        if not c['accepted'] and truth is not None:
            continue
        matches = verified = 0
        for t,d in zip(targets,plan['decisions']):
            accepted = {e['editId'] for e in d['edits'] if e['decision']=='accept'}
            if not accepted:
                continue
            gold = truth[t['id']] if truth else None
            if d['confirm'] and truth:
                text = rendered(t['text'],[dict(e,state='accepted') for e in t['edits']])
                matches += text == gold
                if text != gold:
                    print('DIFF',text,'|',gold)
            for e in t['edits']:
                if e['id'] not in accepted:
                    continue
                # Match the modified fragment with flanks to avoid counting
                # an unrelated occurrence elsewhere in the saved paragraph.
                snippet=t['text'][max(0,e['start']-5):e['start']]+e['after']+t['text'][e['end']:e['end']+5]
                found=gold is not None and gold.count(snippet)==1
                verified+=found
                if verbose or (gold is not None and not found):
                    print('+' if d['confirm'] else '~',e['before'],'→',e['after'],'check' if gold and not found else '')
        print(title,'manual' if truth else 'pending',len(targets),'accepted',c['accepted'],'full',c['confirmed'],
              ('exact '+str(matches)+' fragments '+str(verified)) if truth else '',flush=True)
    print('pending totals: targets, accepted edits, confirmed segments',totals)


def replay(db,source):
    for job in db.execute("""SELECT snapshot,result FROM cloud_jobs WHERE status='completed'
        AND json_extract(snapshot,'$.assistVersion')=1"""):
        snap,result = map(json.loads,job)
        plan = assist.assess(snap,result)
        print(snap['name'],'saved',result['counts'],'rechecked',plan['counts'])
        assert all(new['decision'] in ('manual',old['decision']) for a,b in zip(result['decisions'],plan['decisions'])
                   for old,new in zip(a['edits'],b['edits']))
        if any('modelDecision' not in e for d in result['decisions'] for e in d['edits']):
            print('Raw votes unavailable. No new AI approvals inferred.')
            continue
        # Only the benchmark replays original votes. Never adopt a new
        # decision using the ID of an already displayed preview.
        raw=dict(decisions=[dict(segmentId=d['segmentId'],edits=[
            dict(editId=e['editId'],decision=e['modelDecision'],reason=e['modelReason'],
                 evidence=[q for q in e['evidence'] if 'borrowedFrom' not in q])
            for e in d['edits']]) for d in result['decisions']])
        updated=dict(snap,assistRules=3)
        proposed=assist.assess(updated,raw)
        assert assist.assess(updated,proposed)==proposed
        assert assist.assess(updated,result)['counts']==plan['counts']
        truth=dict(source.execute("""SELECT s.id,s.text FROM segments s JOIN segment_review_mode mode
            ON mode.segment_id=s.id WHERE mode.mode='manual' AND s.active AND s.reviewed AND s.material_id=?""",
            (snap['materialId'],)))
        exact=checked=0
        print('Offline replay with shared citations',proposed['counts'])
        for span,d in zip(updated['assistTargets'],proposed['decisions']):
            gold=truth.get(span['id'])
            if d['confirm'] and gold is not None:
                checked+=1
                text=rendered(span['baseText'],[dict(e,state='accepted' if v['decision']=='accept' else 'ignored')
                    for e,v in zip(span['edits'],d['edits'])])
                exact+=text==gold
                if text!=gold:print('DIFF',d['page'],text,'|',gold)
            for e,v in zip(span['edits'],d['edits']):
                if v['decision']!='accept' or not any('borrowedFrom' in q for q in v['evidence']):continue
                context=span['baseText'][max(0,e['start']-6):e['start']]+e['after']+span['baseText'][e['end']:e['end']+6]
                check='unscored' if gold is None else 'matched' if context in gold else 'check context'
                print('shared',d['page'],e['before'],'->',e['after'],check)
        print('Whole segments with manual gold',checked,'exact',exact)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('source',type=Path)
    parser.add_argument('--pilot',type=Path)
    parser.add_argument('--verbose',action='store_true')
    args = parser.parse_args()
    with connect(args.source) as db:
        db.execute('BEGIN')
        score(db,args.verbose)
        if args.pilot:
            with connect(args.pilot) as pilot:
                replay(pilot,db)
