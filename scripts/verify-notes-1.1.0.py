import json,re,sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from worker.main import Store
s=Store(Path.home()/"AppData"/"Roaming"/"学习笔记助手"/"library")
out=[]
for l in s.rows("select id,title from lessons order by created"):
    blocks=s.rows("select id,title,content,important from blocks where lesson_id=? order by position",(l['id'],))
    text=' '.join(str(b['content']) for b in blocks)
    out.append({'lesson':l['title'],'blocks':len(blocks),'titles':[b['title'] for b in blocks],
                'badTitle':[b['title'] for b in blocks if re.search(r'第[一二三四五六七八九十]+[节章]|第\s*\d+\s*段',b['title'] or '')],
                'pendingText':text.count('待确认'),'importance':sum(1 for b in blocks if b['important'])})
print(json.dumps(out,ensure_ascii=False,indent=2))
Path('reimport-v1.1.0/notes-quality.json').write_text(json.dumps(out,ensure_ascii=False,indent=2),encoding='utf-8')
s.db.close()
