import sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from worker.main import Store
s=Store(Path.home()/"AppData"/"Roaming"/"学习笔记助手"/"library")
c=s.db.execute("select id from courses where name='细胞生物学'").fetchone()
lid=s.db.execute("select id from lessons where course_id=? and title='细胞内膜系统'",(c['id'],)).fetchone()['id']
has=s.db.execute("select id from materials where lesson_id=? and name='第六章（五版）.pdf' and id not in (select id from deleted_records where table_name='materials')",(lid,)).fetchone()
if not has:
 path=Path(__file__).resolve().parents[1]/'backups'/'library-before-1.1.0-20261101-153333'/'materials'/'e634c1ce36be4504ab887bf133f12055.pdf'
 print('importing',path.exists(),path)
 if path.exists():s.import_material(lid,str(path))
# mark both chapters as courseware
for lesson_title in ('细胞内部结构','细胞内膜系统','细胞内蛋白分选'):
 l=s.db.execute("select id from lessons where course_id=? and title=?",(c['id'],lesson_title)).fetchone()
 for m in s.rows("select * from materials where lesson_id=? and kind='pdf' and id not in (select id from deleted_records where table_name='materials')",(l['id'],)):
  if m['name'] in ('第五章（五版）.pdf','第六章（五版）.pdf'):
   row=s.db.execute('select version from material_roles where material_id=?',(m['id'],)).fetchone();version=(row['version'] if row else 0)+1
   s.db.execute('INSERT OR REPLACE INTO material_roles(material_id,choice,version,scope_version) VALUES(?,?,?,0)',(m['id'],'courseware',version))
s.db.commit()
for l in s.rows("select id,title from lessons where course_id=? order by created",(c['id'],)):
 print('LESSON',l['title'])
 for m in s.rows("select * from materials where lesson_id=? and kind='pdf' and id not in (select id from deleted_records where table_name='materials')",(l['id'],)):
  p=s.material_roles.purpose(s,m);print(' ',m['name'],p['displayRole'],p['contentAuthority'])
s.db.close()
