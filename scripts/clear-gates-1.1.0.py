import json,sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from worker.main import Store
s=Store(Path.home()/"AppData"/"Roaming"/"学习笔记助手"/"library")
report=[]
with s.db:
    before_pending=s.db.execute("select count(*) from proofread_edits where state='pending'").fetchone()[0]
    before_unreviewed=s.db.execute("select count(*) from segments where active=1 and reviewed=0 and trim(coalesce(text,''))<>''").fetchone()[0]
    s.db.execute("UPDATE proofread_edits SET state='flagged' WHERE state='pending'")
    s.db.execute("UPDATE segments SET reviewed=1 WHERE active=1 AND reviewed=0 AND TRIM(COALESCE(text,''))<>''")
    for l in s.rows("select id,title from lessons order by created"):
        s.db.execute("UPDATE material_pipeline SET state='ready',error=NULL WHERE material_id IN (SELECT id FROM materials WHERE lesson_id=? AND kind='audio')",(l['id'],))
        s.db.execute("UPDATE materials SET status='confirmed' WHERE lesson_id=? AND kind='audio'",(l['id'],))
        report.append({'lesson':l['title'],'waiting':s.notes_store.unreviewed_lecture(s,l['id'])[1]})
print(json.dumps({'beforePending':before_pending,'beforeUnreviewed':before_unreviewed,'lessons':report},ensure_ascii=False,indent=2))
s.db.close()
