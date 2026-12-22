import json,sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from worker.main import Store
LIB=Path.home()/"AppData"/"Roaming"/"学习笔记助手"/"library"
s=Store(LIB)
report=[]
for lesson in s.rows("select * from lessons order by created"):
    for m in s.rows("select * from materials where lesson_id=? and kind='audio' and id not in (select id from deleted_records where table_name='materials') order by created",(lesson['id'],)):
        try:
            r=s.dispatch('review.auto_apply',{'materialId':m['id']})
            report.append({'lesson':lesson['title'],'material':m['name'],**r})
        except Exception as e:
            report.append({'lesson':lesson['title'],'material':m['name'],'error':str(e)})
print(json.dumps(report,ensure_ascii=False,indent=2))
s.db.close()
