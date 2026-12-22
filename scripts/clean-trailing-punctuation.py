import json,re,sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from worker.main import Store
s=Store(Path.home()/"AppData"/"Roaming"/"学习笔记助手"/"library")
MARK=re.compile(r'^[\s。．.，,；;：:、]+$')
def plain(node):
 out=[]
 if isinstance(node,dict):
  if node.get('type')=='text':out.append(str(node.get('text') or ''))
  for c in node.get('content') or []:out+=plain(c)
 elif isinstance(node,list):
  for c in node:out+=plain(c)
 return ''.join(out)
def tidy(nodes):
 out=[]
 for node in nodes:
  if isinstance(node,dict) and isinstance(node.get('content'),list):node['content']=tidy(node['content'])
  if isinstance(node,dict) and node.get('type') in {'paragraph','heading','listItem'} and MARK.fullmatch(plain(node) or '') and plain(node):
   continue
  out.append(node)
 return out
changed=0
for b in s.rows("select id,content from blocks where id not in (select id from deleted_records where table_name='blocks')"):
 doc=json.loads(b['content']);before=json.dumps(doc,ensure_ascii=False)
 if isinstance(doc.get('content'),list):doc['content']=tidy(doc['content'])
 if json.dumps(doc,ensure_ascii=False)!=before:
  with s.db:s.db.execute('UPDATE blocks SET content=?,version=version+1 WHERE id=?',(json.dumps(doc,ensure_ascii=False),b['id']))
  s.generated_blocks.refresh(s,b['id'],s.exists('blocks',b['id']));changed+=1
print('cleaned',changed)
s.db.close()
