import json,sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from worker.main import Store
s=Store(Path.home()/"AppData"/"Roaming"/"学习笔记助手"/"library")
l=s.db.execute("select id from lessons where title like '2 %'").fetchone();lid=l['id']
def delete_block(bid):
 target=s.features_store.target(s,{'kind':'block','blockId':bid})
 s.features_store.delete(s,{**target,'kind':'block','blockId':bid},commit=False)
 s.db.execute('DELETE FROM generated_blocks WHERE block_id=?',(bid,))
with s.db:
 # Drop answer-requirement-only card.
 for row in s.rows("select id,title from blocks where lesson_id=? and title='先天性免疫应答' and id not in (select id from deleted_records where table_name='blocks')",(lid,)):
  delete_block(row['id'])
 # Merge the 180-character fragment into the next same-part card.
 short=s.db.execute("select * from blocks where lesson_id=? and title='抗原 · 免疫细胞分工' and id not in (select id from deleted_records where table_name='blocks')",(lid,)).fetchone()
 target=s.db.execute("select * from blocks where lesson_id=? and title='抗原 · 肺泡巨噬细胞吞噬与递呈过程' and id not in (select id from deleted_records where table_name='blocks')",(lid,)).fetchone()
 if short and target:
  doc=json.loads(target['content']); extra=json.loads(short['content'])
  doc['content']=[*doc.get('content',[]),*extra.get('content',[])]
  sources={x['segmentId']:x for x in json.loads(target['sources'])}
  for x in json.loads(short['sources']):sources.setdefault(x['segmentId'],x)
  s.db.execute('UPDATE blocks SET content=?,sources=?,version=version+1,updated=? WHERE id=?',(json.dumps(doc,ensure_ascii=False),json.dumps(list(sources.values()),ensure_ascii=False),s.notes_store.stamp() if hasattr(s.notes_store,'stamp') else __import__('datetime').datetime.now(__import__('datetime').timezone.utc).isoformat(),target['id']))
  row=s.exists('blocks',target['id']);s.generated_blocks.refresh(s,target['id'],row)
  delete_block(short['id'])
print('cleanup done')
s.db.close()
