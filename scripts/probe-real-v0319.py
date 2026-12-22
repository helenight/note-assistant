"""Read live receipts for inspection only; never submit or alter processing."""
import json
import sqlite3
from pathlib import Path
root=Path(__file__).resolve().parents[1];out=root/'output/real-lesson-v0319';audit=root/'verification/real-lesson-v0319'
location=json.loads((out/'run-location.json').read_text(encoding='utf8'))
db=sqlite3.connect(Path(location['library'],'courses.sqlite3').as_uri()+'?mode=ro',uri=True)
selected=[]
for name,data in db.execute("SELECT m.name,p.data FROM cloud_jobs j JOIN cloud_partial p ON p.job_id=j.id JOIN materials m ON m.id=json_extract(j.snapshot,'$.materialId') WHERE j.action='image'"):
    payload=json.loads(data)
    if name!='第四章PPT.pdf':continue
    for page in payload.get('segments',[]):
        if page['page'] in ['第 26 页','第 34 页','第 74 页','第 78 页']:selected.append(dict(file=name,**page))
stage_meta=[]
row=db.execute("SELECT snapshot FROM cloud_jobs WHERE action='notes' ORDER BY created DESC LIMIT 1").fetchone()
snapshot=json.loads(row[0]) if row else {}
for stage,state,response in db.execute('SELECT stage,state,response FROM notes_receipts WHERE task_id=? ORDER BY stage',(snapshot.get('notesTaskId',''),)):
    if response:
        value=json.loads(response);content=value.get('choices',[{}])[0].get('message',{}).get('content','')
        (audit/f'live-stage-{stage}.txt').write_text(content,encoding='utf8')
        stage_meta.append(dict(stage=stage,finishReason=value.get('choices',[{}])[0].get('finish_reason'),usage=value.get('usage'),characters=len(content)))
(audit/'live-stage-metadata.json').write_text(json.dumps(stage_meta,ensure_ascii=False,indent=2),encoding='utf8')
if row:
    (audit/'live-generation-snapshot.json').write_text(json.dumps(snapshot,ensure_ascii=False,indent=2),encoding='utf8')
    print(json.dumps({'workflow':snapshot.get('notesPlan',{}).get('workflow'),'recordingWitnesses':len(snapshot.get('recordingWitnesses',[])),'classroomCharacters':sum(len(s['text']) for s in snapshot['evidence'] if s['role']=='lecture'),'inlineLogs':sum(s['text'].count('[待确认：AI 建议') for s in snapshot['evidence'] if s['role']=='lecture')},ensure_ascii=False))
db.close();(audit/'visual-extraction-samples.json').write_text(json.dumps(selected,ensure_ascii=False,indent=2),encoding='utf8')
print(json.dumps({'savedSamplePages':[s['page'] for s in selected]},ensure_ascii=False))
for page in selected:
    if page['page']=='第 34 页':print(page['text'])
