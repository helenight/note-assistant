import sqlite3, os, json, time
from datetime import datetime, timezone
from pathlib import Path
lib=Path(os.path.join(os.environ['APPDATA'],'学习笔记助手','library'))
out=Path(__file__).resolve().parents[1]/'verification'/'three-lessons-cost-live.json'
titles=['细胞核和染色质','循环2','呼吸']
def now(): return datetime.now(timezone.utc).isoformat()
def snapshot(con):
    con.row_factory=sqlite3.Row
    lessons={r['title']:r['id'] for r in con.execute("select id,title from lessons where title in (?,?,?)",titles)}
    jobs=[]
    for r in con.execute("select * from cloud_jobs where target in (?,?,?) order by created",tuple(lessons.values())):
        snap={}
        try: snap=json.loads(r['snapshot'] or '{}')
        except Exception: pass
        try: usage=json.loads(r['usage'] or '{}')
        except Exception: usage={}
        jobs.append(dict(id=r['id'],lesson=next((t for t,i in lessons.items() if i==r['target']),r['target']),action=r['action'],status=r['status'],materialId=snap.get('materialId'),material=snap.get('name'),cost=r['cost'],reserved=r['reserved'],error=r['error'],created=r['created'],usage=usage,pdfPages=len(snap.get('pdfPages') or []),slidePages=len(snap.get('slidePages') or []),requestBatches=snap.get('requestBatches')))
    return {'updated':now(),'lessons':lessons,'jobs':jobs,'totals':{'known':sum((j['cost'] or 0) for j in jobs if j['cost'] is not None),'reserved':sum((j['reserved'] or 0) for j in jobs if j['status'] in {'running','paused','quoted','unknown'})}}
def main():
    deadline=time.time()+3600; idle=0
    while time.time()<deadline:
        con=sqlite3.connect(str(lib/'courses.sqlite3'))
        try: data=snapshot(con)
        finally: con.close()
        out.parent.mkdir(parents=True,exist_ok=True); out.write_text(json.dumps(data,ensure_ascii=False,indent=2),encoding='utf-8')
        active=[j for j in data['jobs'] if j['status'] in {'running','paused'}]
        print(now(),'active',len(active),'known',round(data['totals']['known'],4),'reserved',round(data['totals']['reserved'],4),flush=True)
        if not active:
            idle+=1
            if idle>=8: break
        else: idle=0
        time.sleep(15)
main()
