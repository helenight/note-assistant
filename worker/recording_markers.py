"""User-entered recording cues, kept independently of imported transcripts."""
import math
import re
import uuid
from bisect import bisect_right
from datetime import datetime, timezone


def stamp():return datetime.now(timezone.utc).isoformat()


def initialize(store):
    store.db.execute('''CREATE TABLE IF NOT EXISTS recording_markers(
      id TEXT PRIMARY KEY,audio_id TEXT NOT NULL,time REAL NOT NULL,label TEXT NOT NULL,
      kind TEXT NOT NULL,reference_id TEXT,page INTEGER,anchor_segment_id TEXT,
      created TEXT NOT NULL,updated TEXT NOT NULL,version INTEGER NOT NULL DEFAULT 1)''')
    store.db.execute('CREATE INDEX IF NOT EXISTS recording_markers_audio_time ON recording_markers(audio_id,time)')
    store.db.commit()


def listing(store, audio_id):
    audio=store.exists('materials',audio_id)
    if audio['kind']!='audio':raise ValueError('请选择录音添加时间标记')
    rows=store.rows('SELECT * FROM recording_markers WHERE audio_id=? ORDER BY time,created,id',(audio_id,))
    times=sorted({row['time'] for row in rows});slide_times=sorted({row['time'] for row in rows if row['kind']=='课件'})
    for row in rows:
        row.update(referenceName=None,referenceLocation=None,referenceAvailable=False,anchorPage=None,anchorMaterialId=None,anchorPosition=None,anchorAvailable=False)
        if row['reference_id']:
            try:
                ref=store.exists('materials',row['reference_id'])
                available=store.db.execute('SELECT page FROM segments WHERE material_id=? AND active=1 AND position=?',(ref['id'],row['page']-1)).fetchone()
                row.update(referenceName=ref['name'],referenceLocation=ref['name']+' / '+available['page'] if available else None,referenceAvailable=bool(available))
            except ValueError:pass
        if row['anchor_segment_id']:
            try:
                anchor=store.exists('segments',row['anchor_segment_id']);material=store.exists('materials',anchor['material_id'])
                bound=material['id']==audio_id or store.db.execute('SELECT 1 FROM material_audio WHERE material_id=? AND audio_id=?',(material['id'],audio_id)).fetchone()
                row.update(anchorPage=anchor['page'],anchorMaterialId=material['id'],anchorPosition=anchor['position'],anchorAvailable=bool(anchor['active'] and bound))
            except ValueError:pass
        ordered=slide_times if row['kind']=='课件' else times;next_index=bisect_right(ordered,row['time'])
        row['end']=ordered[next_index] if next_index<len(ordered) else None
    return rows


def normalize(store,audio,p):
    try:from .review_store import clock
    except ImportError:from review_store import clock
    value=clock(p['time']) if isinstance(p.get('time'),str) else p.get('time')
    if type(value) not in (int,float) or not math.isfinite(value) or not 0<=value<=43200:raise ValueError('标记时间应在 00:00 至 12:00:00 之间')
    label=p.get('label','').strip() if isinstance(p.get('label'),str) else ''
    if not label or len(label)>200:raise ValueError('请填写不超过200字的标记名称')
    kind=p.get('kind','其他')
    if kind not in {'课件','重点','作业','其他'}:raise ValueError('标记类型无效')
    page=p.get('page');reference_id=p.get('referenceId') or None;anchor_id=p.get('anchorSegmentId') or None
    if kind=='课件' and page is None:
        match=re.match(r'^第?\s*(\d+)\s*页',label)
        if match:page=int(match[1])
    if page is not None and (type(page) is not int or not 1<=page<=10000):raise ValueError('课件页码应为正整数')
    if reference_id:
        ref=store.exists('materials',reference_id)
        if ref['lesson_id']!=audio['lesson_id'] or ref['kind'] not in {'slides','pdf'}:raise ValueError('请选择本课的课件或PDF')
        if page is None or not store.db.execute('SELECT 1 FROM segments WHERE material_id=? AND active=1 AND position=?',(ref['id'],page-1)).fetchone():raise ValueError('所选资料没有这一页，请检查页码')
    if anchor_id:
        anchor=store.exists('segments',anchor_id);material=store.exists('materials',anchor['material_id'])
        linked=store.db.execute('SELECT 1 FROM material_audio WHERE material_id=? AND audio_id=?',(material['id'],audio['id'])).fetchone()
        if not anchor['active'] or material['lesson_id']!=audio['lesson_id'] or material['id']!=audio['id'] and not linked:raise ValueError('请选择与这份录音关联的有效文字段落')
    return dict(time=round(float(value),6),label=label,kind=kind,reference_id=reference_id,page=page,anchor_segment_id=anchor_id)


def audio_for(store,material):
    if material['kind']=='audio':return material['id']
    row=store.db.execute('SELECT audio_id FROM material_audio WHERE material_id=?',(material['id'],)).fetchone()
    return row['audio_id'] if row else None


def hints(store,material,span,markers):
    timing=store.db.execute('SELECT start,end FROM segment_times WHERE segment_id=?',(span['id'],)).fetchone()
    if not timing and material['kind']=='audio':
        try:
            try:from .review_store import clock,timing as validate_timing
            except ImportError:from review_store import clock,timing as validate_timing
            start,end=map(clock,re.split('[–—]',span['page']));validate_timing(start,end);timing=dict(start=start,end=end)
        except (ValueError,TypeError):pass
    result=[]
    for mark in markers:
        match=bool(timing and timing['end']>mark['time'] and (mark['end'] is None or timing['start']<mark['end']))
        basis='转写时间戳区间'
        if not match and not timing and mark['anchorAvailable'] and mark['anchorMaterialId']==material['id']:
            next_anchor=next((m for m in markers if m['time']>mark['time'] and (mark['kind']!='课件' or m['kind']=='课件') and m['anchorAvailable'] and m['anchorMaterialId']==material['id'] and m['anchorPosition']>mark['anchorPosition']),None)
            match=mark['anchorPosition']<=span['position']<next_anchor['anchorPosition'] if next_anchor else span['position']==mark['anchorPosition']
            basis='用户手动关联段落（区间定位）'
        if match:
            result.append(dict(time=mark['time'],end=mark['end'],label=mark['label'],kind=mark['kind'],basis=basis,
                               referenceMaterialId=mark['reference_id'] if mark['referenceAvailable'] else None,
                               referenceLocation=mark['referenceLocation'] if mark['referenceAvailable'] else None,page=mark['page']))
    return result


def timeline(store,material):
    audio_id=audio_for(store,material)
    if not audio_id:return []
    try:return listing(store,audio_id)
    except ValueError:return []


def dispatch(store,method,p):
    audio=store.exists('materials',p['audioId'])
    if audio['kind']!='audio':raise ValueError('请选择录音添加时间标记')
    if method=='review.markers':return listing(store,audio['id'])
    if method=='review.marker_delete':
        row=store.db.execute('SELECT * FROM recording_markers WHERE id=? AND audio_id=?',(p['id'],audio['id'])).fetchone()
        if not row or row['version']!=p.get('expectedVersion'):raise ValueError('标记已变化，请刷新后再删除')
        with store.db:store.db.execute('DELETE FROM recording_markers WHERE id=?',(row['id'],))
        return store.lesson(audio['lesson_id'])
    if method=='review.marker_save':
        value=normalize(store,audio,p);row=None
        if p.get('id'):
            row=store.db.execute('SELECT * FROM recording_markers WHERE id=? AND audio_id=?',(p['id'],audio['id'])).fetchone()
            if not row or row['version']!=p.get('expectedVersion'):raise ValueError('标记已变化，请刷新后再修改')
        elif store.db.execute('SELECT 1 FROM recording_markers WHERE audio_id=? AND time=? AND label=? AND kind=? AND reference_id IS ? AND page IS ? AND anchor_segment_id IS ?',(audio['id'],*value.values())).fetchone():
            return store.lesson(audio['lesson_id'])
        stamp_value=stamp()
        with store.db:
            if row:store.db.execute('UPDATE recording_markers SET time=?,label=?,kind=?,reference_id=?,page=?,anchor_segment_id=?,updated=?,version=version+1 WHERE id=?',(*value.values(),stamp_value,row['id']))
            else:store.db.execute('INSERT INTO recording_markers VALUES(?,?,?,?,?,?,?,?,?,?,1)',(uuid.uuid4().hex,audio['id'],*value.values(),stamp_value,stamp_value))
        return store.lesson(audio['lesson_id'])
    if method=='review.marker_batch':
        lines=p.get('text')
        if not isinstance(lines,str) or not lines.strip() or len(lines)>200000:raise ValueError('请每行填写一个时间标记，例如 00:08 第5页')
        lines=[line.strip() for line in lines.splitlines() if line.strip()]
        if len(lines)>2000:raise ValueError('一次最多录入2000个标记')
        values=[]
        for index,line in enumerate(lines):
            found=re.fullmatch(r'\[?(\d{1,3}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?)\]?\s*(?:[|｜,，]\s*|\s+)(.+)',line)
            if not found:raise ValueError('第'+str(index+1)+'行格式不正确，请使用“00:08 第5页”')
            time,label=found.groups();page=re.match(r'^第?\s*(\d+)\s*页',label)
            kind='课件' if page else '重点' if label.startswith('重点') else '作业' if label.startswith('作业') else '其他'
            values.append(normalize(store,audio,dict(time=time,label=label,kind=kind,page=int(page[1]) if page else None,referenceId=p.get('referenceId') if page else None)))
        existing={tuple(row[k] for k in ('time','label','kind','reference_id','page','anchor_segment_id')) for row in listing(store,audio['id'])};added=0;stamp_value=stamp()
        with store.db:
            for value in values:
                key=tuple(value.values())
                if key in existing:continue
                store.db.execute('INSERT INTO recording_markers VALUES(?,?,?,?,?,?,?,?,?,?,1)',(uuid.uuid4().hex,audio['id'],*key,stamp_value,stamp_value));existing.add(key);added+=1
        return dict(data=store.lesson(audio['lesson_id']),added=added)
    raise ValueError('不支持的录音标记操作')
