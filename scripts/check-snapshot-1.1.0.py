import sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from worker.main import Store
s=Store(Path.home()/"AppData"/"Roaming"/"学习笔记助手"/"library")
l=s.rows("select id,title from lessons where title like '2 %'")[0]
snap=s.cloud_store.snapshot(s,{'action':'notes','lessonId':l['id'],'automaticNotes':True})
print('witnesses',len(snap.get('recordingWitnesses',[])))
print('evidence',len(snap.get('evidence',[])))
try:
 s.cloud_store.check_snapshot(s,snap);print('CHECK_OK')
except Exception as e:
 print('CHECK_ERR',e)
s.db.close()
