import sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from worker.main import Store
s=Store(Path.home()/"AppData"/"Roaming"/"学习笔记助手"/"library")
with s.db:
    s.db.execute("UPDATE cloud_jobs SET status='interrupted',error='应用关闭，改为在应用界面重新生成' WHERE action='notes' AND status='running'")
    s.db.execute("UPDATE notes_tasks SET state='failed',error='应用关闭，改为在应用界面重新生成' WHERE state IN ('running','preparing','quoted','saving')")
print('cleaned')
s.db.close()
