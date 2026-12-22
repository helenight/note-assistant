"""Recoverable deletion, learning annotations and named note versions."""
import hashlib
import json
import sqlite3
import uuid
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

def stamp(): return datetime.now(timezone.utc).isoformat()
def uid(): return uuid.uuid4().hex

def initialize(s):
    s.db.executescript('''
    CREATE TABLE IF NOT EXISTS deleted_records(table_name TEXT,id TEXT,batch_id TEXT,PRIMARY KEY(table_name,id));
    CREATE TABLE IF NOT EXISTS trash_items(id TEXT PRIMARY KEY,kind TEXT,title TEXT,payload TEXT,created TEXT,restored INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS trash_pipeline_state(batch_id TEXT,material_id TEXT,state TEXT,error TEXT,PRIMARY KEY(batch_id,material_id));
    CREATE TABLE IF NOT EXISTS block_flags(block_id TEXT PRIMARY KEY REFERENCES blocks(id),important INTEGER DEFAULT 0,note TEXT DEFAULT '',updated TEXT);
    CREATE TABLE IF NOT EXISTS generated_flags(block_id TEXT PRIMARY KEY REFERENCES blocks(id),important INTEGER DEFAULT 0,note TEXT DEFAULT '',updated TEXT);
    CREATE TABLE IF NOT EXISTS note_versions(id TEXT PRIMARY KEY,lesson_id TEXT REFERENCES lessons(id),title TEXT,snapshot TEXT,created TEXT);
    CREATE TABLE IF NOT EXISTS study_items(id TEXT PRIMARY KEY,lesson_id TEXT REFERENCES lessons(id),kind TEXT,title TEXT,text TEXT,quote TEXT,detail TEXT,sources TEXT,done INTEGER DEFAULT 0,important INTEGER DEFAULT 0,version INTEGER DEFAULT 1,job_id TEXT,created TEXT);
    ''')
    if s.db.execute('PRAGMA user_version').fetchone()[0]<3:s.db.execute('PRAGMA user_version=3')
    s.db.commit()

def is_deleted(s,table,item):
    return bool(s.rows('SELECT 1 FROM deleted_records WHERE table_name=? AND id=?',(table,item)))

def target(s,p):
    kind=p['kind']
    if kind=='material':
        material=s.exists('materials',p['materialId'])
        s.exists('lessons',material['lesson_id'])
        selected=[material]
        # Keep attached recordings with their transcript unless another live
        # transcript uses the same recording. Bindings stay intact for restore.
        if material['kind']=='text':
            link=s.db.execute('SELECT audio_id FROM material_audio WHERE material_id=?',(material['id'],)).fetchone()
            if link and not is_deleted(s,'materials',link['audio_id']):
                shared=s.db.execute("SELECT 1 FROM material_audio a JOIN materials m ON m.id=a.material_id WHERE a.audio_id=? AND a.material_id<>? AND m.id NOT IN (SELECT id FROM deleted_records WHERE table_name='materials')",(link['audio_id'],material['id'])).fetchone()
                if not shared:selected.append(s.exists('materials',link['audio_id']))
        ids={m['id'] for m in selected}
        spans=[dict(row) for m in selected for row in s.db.execute('SELECT * FROM segments WHERE material_id=? ORDER BY id',(m['id'],))]
        span_ids={span['id'] for span in spans}
        blocks=[b for b in s.rows("SELECT * FROM blocks WHERE lesson_id=? AND id NOT IN (SELECT id FROM deleted_records WHERE table_name='blocks') ORDER BY id",(material['lesson_id'],)) if span_ids & {r['segmentId'] for r in json.loads(b['sources'])}]
        bindings=s.rows('SELECT * FROM material_audio ORDER BY material_id')
        bindings=[link for link in bindings if link['audio_id'] in ids or link['material_id'] in ids]
        pipelines=[dict(row) for m in selected for row in s.db.execute('SELECT * FROM material_pipeline WHERE material_id=?',(m['id'],))]
        signature=hashlib.sha256(json.dumps([selected,spans,bindings,blocks],sort_keys=True,ensure_ascii=False).encode()).hexdigest()
        return dict(kind=kind,title=material['name'],lessons=0,blocks=len(blocks),materials=len(selected),attached=[m['name'] for m in selected[1:]],recording=material['kind']=='audio',running=any(r['state'] in {'recognizing','proofreading','organizing'} for r in pipelines),signature=signature,records=[('materials',m['id']) for m in selected])
    if kind=='chapter':
        s.exists('courses',p['courseId'])
        lessons=s.rows("SELECT * FROM lessons WHERE course_id=? AND chapter=? AND id NOT IN (SELECT id FROM deleted_records WHERE table_name='lessons') ORDER BY id",(p['courseId'],p['chapter']))
        title=p['chapter']
    elif kind in {'lesson','notes'}:
        lessons=[s.exists('lessons',p['lessonId'])];title=lessons[0]['title']
    elif kind=='block':
        block=s.exists('blocks',p['blockId']);lessons=[s.exists('lessons',block['lesson_id'])];title=block['title']
    else: raise ValueError('删除范围无效')
    if not lessons: raise ValueError('该章节不存在或已经删除')
    blocks=[]
    for lesson in lessons:
        blocks+=s.rows("SELECT * FROM blocks WHERE lesson_id=? AND id NOT IN (SELECT id FROM deleted_records WHERE table_name='blocks') ORDER BY id",(lesson['id'],))
    if kind=='block': blocks=[b for b in blocks if b['id']==p['blockId']]
    records=[('lessons',l['id']) for l in lessons] if kind in {'chapter','lesson'} else [('blocks',b['id']) for b in blocks]
    materials=[];segments=[]
    for lesson in lessons:
        materials+=s.rows('SELECT id,status,hash FROM materials WHERE lesson_id=? ORDER BY id',(lesson['id'],))
        segments+=s.rows('SELECT s.id,s.version,s.reviewed,s.active FROM segments s JOIN materials m ON m.id=s.material_id WHERE m.lesson_id=? ORDER BY s.id',(lesson['id'],))
    signature=hashlib.sha256(json.dumps([lessons,blocks,materials,segments],sort_keys=True,ensure_ascii=False).encode()).hexdigest()
    return dict(kind=kind,title=title,lessons=len(lessons),blocks=len(blocks),materials=len(materials),signature=signature,records=records)

def delete(s,p,commit=True):
    value=target(s,p)
    if value['signature']!=p.get('signature'): raise ValueError('资料或笔记已变化，请重新查看删除范围')
    if not value['records']: raise ValueError('没有可删除的内容')
    batch=uid()
    from contextlib import nullcontext
    with (s.db if commit else nullcontext()):
        s.db.execute('INSERT INTO trash_items(id,kind,title,payload,created) VALUES(?,?,?,?,?)',(batch,value['kind'],value['title'],json.dumps(value['records']),stamp()))
        for table,item in value['records']: s.db.execute('INSERT INTO deleted_records VALUES(?,?,?)',(table,item,batch))
        if value['kind']=='material':
            spans={r['id'] for table,item in value['records'] for r in s.rows('SELECT id FROM segments WHERE material_id=?',(item,))}
            for block in s.rows('SELECT id,sources FROM blocks'):
                if spans & {ref['segmentId'] for ref in json.loads(block['sources'])}:
                    s.db.execute('UPDATE blocks SET source_stale=1,updated=? WHERE id=?',(stamp(),block['id']))
            for table,item in value['records']:
                s.db.execute('INSERT INTO trash_pipeline_state SELECT ?,material_id,state,error FROM material_pipeline WHERE material_id=?',(batch,item))
                s.db.execute("UPDATE material_pipeline SET state='deleted',error='资料已移入回收站',updated=? WHERE material_id=?",(stamp(),item))
    return {'id':batch}

def restore_trash(s,item):
    row=s.db.execute('SELECT * FROM trash_items WHERE id=? AND restored=0',(item,)).fetchone()
    if not row: raise ValueError('此记录已经恢复或不存在')
    for table,value in json.loads(row['payload']):
        if table=='blocks':
            block=s.db.execute('SELECT lesson_id FROM blocks WHERE id=?',(value,)).fetchone()
            s.exists('lessons',block['lesson_id'])
        if table=='materials':
            material=s.db.execute('SELECT lesson_id FROM materials WHERE id=?',(value,)).fetchone()
            s.exists('lessons',material['lesson_id'])
    with s.db:
        s.db.execute('DELETE FROM deleted_records WHERE batch_id=?',(item,))
        s.db.execute('UPDATE trash_items SET restored=1 WHERE id=?',(item,))
        for table,value in json.loads(row['payload']):
            if table=='materials':
                # Restoration never silently starts another paid request.
                previous=s.db.execute('SELECT state,error FROM trash_pipeline_state WHERE batch_id=? AND material_id=?',(item,value)).fetchone()
                state=previous['state'] if previous and previous['state'] in {'ready','awaiting_review','blocked','failed','interrupted'} else 'blocked'
                error=previous['error'] if previous and state in {'ready','awaiting_review'} else '资料已恢复，请核对处理记录后选择继续自动处理'
                s.db.execute("UPDATE material_pipeline SET state=?,error=?,updated=? WHERE material_id=? AND state='deleted'",(state,error,stamp(),value))
    return True

def create_version(s,lesson_id,title,commit=True):
    data=s.lesson(lesson_id)
    blocks=[{**b,'content':s.focus_store.strip_marks(b['content'])} for b in data['blocks']]
    value={'blocks':blocks}
    key=uid()
    s.db.execute('INSERT INTO note_versions VALUES(?,?,?,?,?)',(key,lesson_id,str(title).strip()[:200] or '笔记快照',json.dumps(value,ensure_ascii=False),stamp()))
    if commit:s.db.commit()
    return {'id':key}

def restore_version(s,p):
    lesson=s.exists('lessons',p['lessonId'])
    row=s.db.execute('SELECT * FROM note_versions WHERE id=? AND lesson_id=?',(p['id'],lesson['id'])).fetchone()
    if not row: raise ValueError('笔记版本不存在')
    current=s.lesson(lesson['id'])
    versions={b['id']:b['version'] for b in current['blocks']}
    if versions!=p.get('expectedVersions'):raise ValueError('笔记已变化，请刷新版本页面再恢复')
    wanted=json.loads(row['snapshot'])['blocks'];ids={b['id'] for b in wanted}
    with s.db:
        create_version(s,lesson['id'],'恢复前自动保存：'+row['title'],commit=False)
        extra=[('blocks',b['id']) for b in current['blocks'] if b['id'] not in ids]
        if extra:
            batch=uid();s.db.execute('INSERT INTO trash_items(id,kind,title,payload,created) VALUES(?,?,?,?,?)',(batch,'notes','恢复版本时移出的笔记',json.dumps(extra),stamp()))
            for table,item in extra:s.db.execute('INSERT INTO deleted_records VALUES(?,?,?)',(table,item,batch))
        for position,b in enumerate(wanted):
            old=s.db.execute('SELECT * FROM blocks WHERE id=? AND lesson_id=?',(b['id'],lesson['id'])).fetchone()
            if not old:raise ValueError('版本中的知识块不存在')
            stale=False
            for ref in b['sources']:
                try:
                    source=s.exists('segments',ref['segmentId'])
                    stale=stale or not source['active'] or not source['reviewed'] or source['version']!=ref['version']
                except ValueError:stale=True
            old=dict(old)
            flag=s.db.execute('SELECT important,note FROM block_flags WHERE block_id=?',(b['id'],)).fetchone()
            old.update(important=flag['important'] if flag else 0,importance_note=flag['note'] if flag else '')
            s.db.execute('INSERT INTO revisions VALUES(?,?,?,?)',(uid(),b['id'],json.dumps(old,ensure_ascii=False),stamp()))
            s.db.execute("DELETE FROM deleted_records WHERE table_name='blocks' AND id=?",(b['id'],))
            content=s.focus_store.strip_marks(b['content'])
            s.db.execute('UPDATE blocks SET title=?,kind=?,content=?,sources=?,position=?,version=version+1,source_stale=?,updated=? WHERE id=?',(b['title'],b['kind'],json.dumps(content,ensure_ascii=False),json.dumps(b['sources']),position,int(stale),stamp(),b['id']))
            important=1 if int(b.get('important') or 0)==1 else 0
            s.db.execute('INSERT OR REPLACE INTO block_flags VALUES(?,?,?,?)',(b['id'],important,b.get('importance_note','') if important else '',stamp()))
            s.focus_store.prune(s,b['id'],content)
        s.db.execute('UPDATE trash_items SET restored=1 WHERE restored=0 AND id NOT IN (SELECT batch_id FROM deleted_records)')
    return s.lesson(lesson['id'])

def flags(s,p):
    block=s.exists('blocks',p['blockId'])
    if block['version']!=p['expectedVersion']:raise ValueError('笔记版本已变化，请刷新后标注')
    important=int(bool(p['important']))
    content=json.loads(block['content'])
    def mark(node):
        if node.get('type')=='text':
            remove={'aiHighlight','highlight'} if important or block['important']==1 else {'aiHighlight'}
            node['marks']=[m for m in node.get('marks',[]) if m['type'] not in remove]
            if important:node['marks'].append({'type':'highlight'})
        for child in node.get('content',[]):mark(child)
    mark(content)
    sources=json.loads(block['sources'] or '[]')
    content,_=s.card_blocks.prepare(content,block['id'],sources,block['version']+1)
    with s.db:
        s.db.execute('INSERT INTO revisions VALUES(?,?,?,?)',(uid(),block['id'],json.dumps(block,ensure_ascii=False),stamp()))
        s.db.execute('INSERT OR REPLACE INTO block_flags VALUES(?,?,?,?)',(block['id'],important,str(p.get('note',block.get('importance_note','')))[:3000] if important else '',stamp()))
        s.db.execute('UPDATE blocks SET content=?,version=version+1,updated=? WHERE id=?',(json.dumps(content,ensure_ascii=False),stamp(),block['id']))
        s.card_blocks.rebuild(s,block['id'],content,block['version']+1,sources)
    return s.lesson(block['lesson_id'])

def adopt_items(s,job,snap,result):
    field='assignments' if snap['action']=='assignments' else 'focus'
    refs={x['id']:x['version'] for x in snap['evidence']}
    for item in result[field]:
        sources=[{'segmentId':key,'version':refs[key]} for key in dict.fromkeys(item['sourceIds'])]
        key=hashlib.sha256(json.dumps([snap['target'],field,item['quote'],sorted(item['sourceIds'])],ensure_ascii=False).encode()).hexdigest()[:32]
        s.db.execute('INSERT OR IGNORE INTO study_items(id,lesson_id,kind,title,text,quote,detail,sources,job_id,created) VALUES(?,?,?,?,?,?,?,?,?,?)',(key,snap['target'],field,item['title'],item['text'],item['quote'],item['detail'],json.dumps(sources),job['id'],stamp()))
    if field=='focus':
        # A focus job only records exact text spans on existing cards. It never
        # inserts a block and never writes block_flags, so automatic focus can no
        # longer look like personal content to generated_blocks.owned().
        s.focus_store.replace_for_lesson(s,snap['target'],result.get('highlights') or [],job['id'])

def study_list(s,lesson_id):
    s.exists('lessons',lesson_id)
    items=s.rows('SELECT * FROM study_items WHERE lesson_id=? ORDER BY created DESC,id',(lesson_id,))
    job_sources={};purposes={}
    for item in items:
        if item['job_id'] not in job_sources:
            snapshot=json.loads(s.cloud_store.job(s,item['job_id'])['snapshot'])
            job_sources[item['job_id']]={e['id']:e for e in snapshot.get('evidence',[])}
        item['sources']=json.loads(item['sources']);item['stale']=False
        for ref in item['sources']:
            try:
                source=s.exists('segments',ref['segmentId']);material=s.exists('materials',source['material_id'])
                ref['location']=material['name']+' / '+source['page']
                item['stale']=item['stale'] or source['version']!=ref['version'] or not source['reviewed'] or not source['active']
                if material['id'] not in purposes:purposes[material['id']]=s.material_roles.purpose(s,material)
                expected=job_sources[item['job_id']].get(source['id'],{})
                purpose=purposes[material['id']]
                item['stale']=item['stale'] or bool(expected.get('role') and expected['role']!=purpose['role']) or ('roleVersion' in expected and expected['roleVersion']!=purpose['scopeVersion'])
            except ValueError:item['stale']=True;ref['location']='出处需重新确认'
    return items

def backup(s):
    root=s.root/'backups';root.mkdir(exist_ok=True)
    directory=root/('before-upgrade-'+datetime.now().strftime('%Y%m%d-%H%M%S')+'-'+uid()[:6]);directory.mkdir()
    with closing(sqlite3.connect(directory/'courses.sqlite3')) as destination:s.db.backup(destination)
    import shutil
    for folder in ('materials','temporary-images','note-images'):
        if (s.root/folder).exists():shutil.copytree(s.root/folder,directory/folder)
    (directory/'backup-info.json').write_text(json.dumps({'created':stamp(),'schemaVersion':s.db.execute('PRAGMA user_version').fetchone()[0],'containsApiKey':False},ensure_ascii=False),encoding='utf-8')
    return {'path':str(directory)}

def dispatch(s,method,p):
    if method=='trash.preview':return {k:v for k,v in target(s,p).items() if k!='records'}
    if method=='trash.delete':return delete(s,p)
    if method=='trash.list':return s.rows('SELECT id,kind,title,created FROM trash_items WHERE restored=0 ORDER BY created DESC LIMIT 200')
    if method=='trash.restore':return restore_trash(s,p['id'])
    if method=='block.flag':return flags(s,p)
    if method=='versions.create':return create_version(s,p['lessonId'],p.get('title',''))
    if method=='versions.list':
        s.exists('lessons',p['lessonId'])
        rows=s.rows('SELECT * FROM note_versions WHERE lesson_id=? ORDER BY created DESC',(p['lessonId'],))
        for row in rows:row['snapshot']=json.loads(row['snapshot'])
        return rows
    if method=='versions.restore':return restore_version(s,p)
    if method=='study.list':
        if p.get('courseId'):
            s.exists('courses',p['courseId'])
            lessons=next(c['lessons'] for c in s.overview()['courses'] if c['id']==p['courseId'])
            return [{**item,'lessonTitle':lesson['title']} for lesson in lessons for item in study_list(s,lesson['id']) if item['kind']=='assignments' and not item['done']]
        return study_list(s,p['lessonId'])
    if method=='study.save':
        row=s.db.execute('SELECT * FROM study_items WHERE id=?',(p['id'],)).fetchone()
        if not row:raise ValueError('作业或重点不存在')
        s.exists('lessons',row['lesson_id'])
        if row['version']!=p['expectedVersion']:raise ValueError('记录已变化，请刷新后重试')
        with s.db:s.db.execute('UPDATE study_items SET done=?,important=?,version=version+1 WHERE id=?',(int(bool(p.get('done',row['done']))),int(bool(p.get('important',row['important']))),row['id']))
        return study_list(s,row['lesson_id'])
    if method=='library.backup':return backup(s)
    raise ValueError('不支持的学习记录操作')
