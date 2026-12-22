"""Durable derived evidence. This module never dispatches model or web requests."""
import hashlib
import json
import re
from datetime import datetime, timezone

def digest(value):
    return hashlib.sha256(value.encode('utf8')).hexdigest()

def initialize(s):
    s.db.executescript('''
    CREATE TABLE IF NOT EXISTS evidence_artifacts(
      key TEXT PRIMARY KEY,kind TEXT NOT NULL,dependencies TEXT NOT NULL,
      value TEXT NOT NULL,created TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS page_evidence(
      page_key TEXT PRIMARY KEY,material_hash TEXT NOT NULL,position INTEGER NOT NULL,
      text TEXT NOT NULL,value TEXT NOT NULL,origin_job TEXT NOT NULL);
    ''')
    s.db.commit()

def current(s, dependencies):
    if not isinstance(dependencies,list) or len(dependencies)>1000:
        return False
    for item in dependencies:
        if not isinstance(item,dict) or not isinstance(item.get('id'),str) or not re.fullmatch('[a-f0-9]{64}',item.get('hash','')):
            return False
        row=s.db.execute('SELECT g.* FROM segments g JOIN materials m ON m.id=g.material_id WHERE g.id=? AND g.active=1 AND m.id NOT IN (SELECT id FROM deleted_records WHERE table_name="materials")',(item['id'],)).fetchone()
        if not row:
            return False
        text=s.review_store.source_view(s,dict(row))
        excerpt=item.get('excerpt')
        if excerpt is not None:
            if not isinstance(excerpt,str) or not excerpt or len(excerpt)>10000 or digest(excerpt)!=item['hash'] or excerpt not in text:return False
        elif digest(text)!=item['hash']:return False
    return True

def page_key(s, material_id, position):
    material=s.exists('materials',material_id)
    return digest(material['hash']+':'+str(position)), material['hash']

def save_page(s, material_id, position, text, value, origin_job):
    if not isinstance(value,dict) or value.get('version')!=1 or not value.get('complete'):
        return
    encoded=json.dumps(value,ensure_ascii=False)
    if len(encoded)>200000 or not isinstance(text,str) or not text.strip():
        return
    key,source_hash=page_key(s,material_id,position)
    s.db.execute('INSERT OR REPLACE INTO page_evidence VALUES(?,?,?,?,?,?)',(key,source_hash,position,text,encoded,origin_job))

def page(s, material_id, position, model=None):
    key,_=page_key(s,material_id,position)
    row=s.db.execute('SELECT * FROM page_evidence WHERE page_key=?',(key,)).fetchone()
    if not row:return None
    value=json.loads(row['value'])
    if value.get('version')!=1 or not value.get('complete') or model and value.get('model')!=model:return None
    return dict(text=row['text'],pageEvidence=value,originJob=row['origin_job'])

def checkpoint(s,material,pages):
    result=[];origins=set()
    for p in pages:
        found=page(s,material['id'],p['position'],(s.setting('provider_config') or {}).get('visionModel'))
        if found:
            result.append(dict(segmentId=p['id'],page=p['page'],text=found['text'],pageEvidence=found['pageEvidence']))
            origins.add(found['originJob'])
    return dict(segments=result,jobIds=sorted(origins))

def dispatch(s,method,p):
    if method=='evidence.figure_receipts':
        source_id=p.get('sourceId')
        if not isinstance(source_id,str):raise ValueError('图示来源无效')
        segment=s.exists('segments',source_id)
        s.exists('materials',segment['material_id'])
        found=[]
        for row in s.rows("SELECT * FROM evidence_artifacts WHERE kind IN ('figure-observation','verified-figure','courseware-observation') AND EXISTS(SELECT 1 FROM json_each(dependencies) d WHERE json_extract(d.value,'$.id')=?) ORDER BY created DESC,key",(source_id,)):
            deps=json.loads(row['dependencies'])
            if not current(s,deps):continue
            value=json.loads(row['value'])
            if not isinstance(value,dict) or value.get('outputIncomplete'):continue
            complete=value.get('observationComplete') is True or value.get('checked') is True and not value.get('partial') and not value.get('unreadable')
            if not complete or not isinstance(value.get('facts'),list) or not value['facts']:continue
            found.append(dict(facts=value['facts'],unreadable=value.get('unreadable',[]),topicHints=value.get('topicHints',[]),observationComplete=True,originalReceipt=value.get('originalReceipt') or row['key'],artifactKey=row['key'],originKind=row['kind']))
        return found
    key=p.get('key')
    if not isinstance(key,str) or not re.fullmatch('[a-f0-9]{64}',key):
        raise ValueError('证据记录标识无效')
    if method=='evidence.read':
        row=s.db.execute('SELECT * FROM evidence_artifacts WHERE key=?',(key,)).fetchone()
        if not row:return None
        dependencies=json.loads(row['dependencies'])
        if dependencies!=p.get('dependencies') or row['kind']!=p.get('kind') or not current(s,dependencies):
            return None
        return json.loads(row['value'])
    if method=='evidence.write':
        if not current(s,p.get('dependencies')):return dict(saved=False,reason='source_changed')
        kind=p.get('kind','')
        if not isinstance(kind,str) or not re.fullmatch('[a-z0-9-]{1,80}',kind):
            raise ValueError('证据记录类型无效')
        value=json.dumps(p.get('value'),ensure_ascii=False)
        if len(value)>2000000:raise ValueError('证据记录过长')
        with s.db:
            s.db.execute('INSERT OR REPLACE INTO evidence_artifacts VALUES(?,?,?,?,?)',(key,kind,json.dumps(p['dependencies'],ensure_ascii=False),value,datetime.now(timezone.utc).isoformat()))
        return dict(saved=True)
    raise ValueError('未知证据操作')

