"""Apply the same free finalizer to this already completed validation lesson.
No new provider requests, no handwritten content, and no human-edited blocks.
"""
import os,sys,json
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from worker.main import Store
from worker.note_finalizer import finalize
from worker import note_document

root=Path(os.environ['APPDATA'])/'学习笔记助手'/'library'
s=Store(root);lesson_id='faf275c102f54fad9fffdd035800b3af'
try:
    data=s.lesson(lesson_id);job_id=data['automaticNotes']['job_id'];job=s.cloud_store.job(s,job_id)
    snapshot=json.loads(job['snapshot']);original=json.loads(job['result'])
    assert job['status']=='completed' and job['adopted'] and snapshot.get('automaticNotes')
    s.cloud_store.check_snapshot(s,{'action':'notes','evidence':snapshot['evidence']})
    ids=snapshot['generatedBlockIds'];assert len(ids)==len(original['blocks'])
    assert {b['id'] for b in data['blocks']}==set(ids) and all(b['version']==1 for b in data['blocks'])
    clean=finalize(snapshot,original);s.cloud_store.validate_result(snapshot,clean)
    identity={b['key']:key for b,key in zip(original['blocks'],ids)};keep={identity[b['key']] for b in clean['blocks']}
    first=min(b['position'] for b in data['blocks'])
    with s.db:
        s.features_store.create_version(s,lesson_id,'本机笔记质量整理前')
        for key in set(ids)-keep:
            scope=dict(kind='block',blockId=key);scope['signature']=s.features_store.target(s,scope)['signature'];s.features_store.delete(s,scope)
        for i,b in enumerate(clean['blocks']):
            s.db.execute('UPDATE blocks SET title=?,kind=?,content=?,position=? WHERE id=?',(b['title'],b['kind'],json.dumps(note_document.document(b['text']),ensure_ascii=False),first+i,identity[b['key']]))
        snapshot['generatedBlockIds']=[identity[b['key']] for b in clean['blocks']]
        s.db.execute('UPDATE cloud_jobs SET result=?,snapshot=? WHERE id=?',(json.dumps(clean,ensure_ascii=False),json.dumps(snapshot,ensure_ascii=False),job_id))
    out=Path(__file__).resolve().parents[1]/'.test-artifacts'/'local-finalized-lesson';out.mkdir(exist_ok=True)
    (out/'notes.json').write_text(json.dumps(clean,ensure_ascii=False,indent=2),encoding='utf-8')
    (out/'lesson.json').write_text(json.dumps(s.lesson(lesson_id),ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps(dict(out=str(out),cards=len(clean['blocks']),localValidation=clean['quality']['localValidation'],additionalCost=0),ensure_ascii=False))
finally:s.db.close()
