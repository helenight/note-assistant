import sys,json
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from worker.main import Store
s=Store(Path.home()/"AppData"/"Roaming"/"学习笔记助手"/"library")
l=s.db.execute("select id from lessons where title like '2 %'").fetchone()
r=s.card_context.build(s,l['id'])
print(json.dumps(r,ensure_ascii=False))
for row in s.rows("select block_id,pages from card_context where lesson_id=?",(l['id'],)):
 pages=json.loads(row['pages']);
 if pages: print(row['block_id'],len(pages),[(p['page'],p.get('tier'),p.get('strength'),p.get('overlap'),p.get('score')) for p in pages])
s.db.close()
