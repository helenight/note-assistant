import sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from worker.main import Store
s=Store(Path.home()/"AppData"/"Roaming"/"学习笔记助手"/"library")
l=s.db.execute("select id from lessons where title like '2 %'").fetchone()
blocks=s.rows("select id from blocks where lesson_id=? and id not in (select id from deleted_records where table_name='blocks')",(l['id'],))
with s.db:
    for b in blocks:
        target=s.features_store.target(s,{'kind':'block','blockId':b['id']})
        s.features_store.delete(s,{**target,'kind':'block','blockId':b['id']},commit=False)
        s.db.execute('DELETE FROM generated_blocks WHERE block_id=?',(b['id'],))
        s.db.execute('DELETE FROM generated_flags WHERE block_id=?',(b['id'],))
    s.db.execute("UPDATE notes_tasks SET state='failed',error=? WHERE lesson_id=?",('重新生成前删除旧结果',l['id']))
print('deleted',len(blocks))
s.db.close()
