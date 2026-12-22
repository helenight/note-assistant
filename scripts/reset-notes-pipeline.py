import sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from worker.main import Store
s=Store(Path.home()/"AppData"/"Roaming"/"学习笔记助手"/"library")
with s.db:
 s.db.execute("UPDATE lesson_notes_pipeline SET state='failed',error='应用关闭，改为在应用界面重新生成',job_id=NULL WHERE lesson_id='40eaebfb46ce4322a139e486f2ad8710' AND state='running'")
 s.db.execute("UPDATE notes_tasks SET state='failed',error='应用关闭，改为在应用界面重新生成' WHERE lesson_id='40eaebfb46ce4322a139e486f2ad8710' AND state IN ('running','preparing','quoted','saving')")
print('reset')
s.db.close()
