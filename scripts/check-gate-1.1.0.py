import sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from worker.main import Store
s=Store(Path.home()/"AppData"/"Roaming"/"学习笔记助手"/"library")
for l in s.rows("select id,title from lessons order by created"):
 t,w=s.notes_store.unreviewed_lecture(s,l['id'])
 print(l['title'],'total',t,'waiting',w)
s.db.close()
