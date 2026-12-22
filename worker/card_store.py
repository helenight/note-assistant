"""Persistent knowledge-card identity, associations, personal annotations and maps."""
import hashlib
import json
import re
import uuid
from datetime import datetime, timezone, timedelta
from xml.etree import ElementTree as ET
try:
    from . import note_document, title_text
except ImportError:
    import note_document, title_text

def stamp():return datetime.now(timezone.utc).isoformat()
def stamp_after(previous):return max(datetime.now(timezone.utc),datetime.fromisoformat(previous)+timedelta(microseconds=1)).isoformat()

def normalize_priority(value):
    """Card significance is 1/2/3; anything else (bool, str, 0, 4) is normalized to 2."""
    return value if type(value) is int and 1<=value<=3 else 2

def initialize(s):
    s.db.executescript('''
    CREATE TABLE IF NOT EXISTS card_metadata(block_id TEXT PRIMARY KEY REFERENCES blocks(id),section TEXT NOT NULL,topic_key TEXT NOT NULL,textbook_section TEXT NOT NULL DEFAULT '',priority INTEGER NOT NULL DEFAULT 2);
    CREATE TABLE IF NOT EXISTS card_annotations(id TEXT PRIMARY KEY,block_id TEXT NOT NULL REFERENCES blocks(id),text TEXT NOT NULL,created TEXT NOT NULL,updated TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS card_links(id TEXT PRIMARY KEY,source_id TEXT NOT NULL REFERENCES blocks(id),target_id TEXT NOT NULL REFERENCES blocks(id),label TEXT NOT NULL,created TEXT NOT NULL,UNIQUE(source_id,target_id));
    CREATE TABLE IF NOT EXISTS card_aliases(old_id TEXT PRIMARY KEY,new_id TEXT NOT NULL REFERENCES blocks(id));
    CREATE TABLE IF NOT EXISTS card_link_origins(link_id TEXT PRIMARY KEY,origin TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS card_link_suppressions(source_id TEXT NOT NULL,target_id TEXT NOT NULL,PRIMARY KEY(source_id,target_id));
    ''')
    # Databases created before block-level hierarchy keep the short UI label in
    # `section`; the full textbook path lives separately for maps and coverage.
    columns = {row['name'] for row in s.db.execute('PRAGMA table_info(card_metadata)').fetchall()}
    if 'textbook_section' not in columns:
        s.db.execute("ALTER TABLE card_metadata ADD COLUMN textbook_section TEXT NOT NULL DEFAULT ''")
    if 'priority' not in columns:
        s.db.execute('ALTER TABLE card_metadata ADD COLUMN priority INTEGER NOT NULL DEFAULT 2')
    # Older regeneration copied an automatic edge without its provenance.
    # Recover only edges proved by an archived source alias and exact attributes.
    s.db.execute('''INSERT OR IGNORE INTO card_link_origins(link_id,origin)
      SELECT copy.id,'automatic' FROM card_links copy
      JOIN card_aliases source_alias ON source_alias.new_id=copy.source_id
      JOIN card_links old ON old.source_id=source_alias.old_id AND old.created=copy.created AND old.label=copy.label
      JOIN card_link_origins origin ON origin.link_id=old.id AND origin.origin='automatic'
      LEFT JOIN card_aliases target_alias ON target_alias.old_id=old.target_id
      WHERE copy.target_id=old.target_id OR copy.target_id=target_alias.new_id''')
    s.db.commit()

def location(s,key):
    if not isinstance(key,str) or not re.fullmatch('[a-f0-9]{32}',key):raise ValueError('知识卡片链接无效')
    visited=set()
    while key not in visited:
        visited.add(key)
        try:
            block=s.exists('blocks',key);lesson=s.exists('lessons',block['lesson_id'])
            return dict(blockId=key,lessonId=lesson['id'],courseId=lesson['course_id'],title=block['title'])
        except ValueError:
            alias=s.db.execute('SELECT new_id FROM card_aliases WHERE old_id=?',(key,)).fetchone()
            if not alias:raise ValueError('此知识卡片已归档或删除，可在回收站或笔记版本中查看')
            key=alias['new_id']
    raise ValueError('知识卡片链接循环无效')

def decorate(s,b):
    meta=s.db.execute('SELECT * FROM card_metadata WHERE block_id=?',(b['id'],)).fetchone()
    b['section']=meta['section'] if meta else '课堂知识'
    b['textbookSection']=meta['textbook_section'] if meta else ''
    b['priority']=int(meta['priority']) if meta else 2
    b['annotations']=s.rows('SELECT * FROM card_annotations WHERE block_id=? ORDER BY created,rowid',(b['id'],))
    b['links']=[];seen_links={}
    for link in s.rows('SELECT * FROM card_links WHERE source_id=? ORDER BY created,rowid',(b['id'],)):
        try:target=location(s,link['target_id'])
        except ValueError:continue
        if target['blockId']==b['id']:continue
        if target['blockId'] in seen_links:
            if link['label'] and not seen_links[target['blockId']]['label']:seen_links[target['blockId']]['label']=link['label']
            continue
        b['links'].append(dict(id=link['id'],targetId=target['blockId'],title=target['title'],label=link['label'],lessonId=target['lessonId'],courseId=target['courseId']))
        seen_links[target['blockId']]=b['links'][-1]

def remove_links(s,source_id,target_id):
    # Display can merge several retired target IDs into one current card.
    # Remove that same visible association, without rewriting archive records.
    for link in s.rows('SELECT id,target_id FROM card_links WHERE source_id=?',(source_id,)):
        try:resolved=location(s,link['target_id'])['blockId']
        except ValueError:continue
        if resolved!=target_id:continue
        s.db.execute('DELETE FROM card_links WHERE id=?',(link['id'],))
        s.db.execute('DELETE FROM card_link_origins WHERE link_id=?',(link['id'],))


def generated(s,items,blocks,previous_ids=(),same_topics=False):
    keys={(item.get('key') if isinstance(item.get('key'),str) else 'card-'+str(i+1)):block['id'] for i,(item,block) in enumerate(zip(items,blocks))}
    for item,block in zip(items,blocks):
        s.db.execute('INSERT OR REPLACE INTO card_metadata(block_id,section,topic_key,textbook_section,priority) VALUES(?,?,?,?,?)',(block['id'],str(item.get('section') or '课堂知识')[:120],str(item.get('key') or block['id'])[:80],str(item.get('textbookSection') or '')[:240],normalize_priority(item.get('priority'))))
    for item,block in zip(items,blocks):
        for key in item.get('relatedKeys',[]) if isinstance(item.get('relatedKeys'),list) else []:
            if not isinstance(key,str):continue
            target=keys.get(key)
            if target and target!=block['id']:
                for source,destination in [(block['id'],target),(target,block['id'])]:
                    if s.db.execute('SELECT 1 FROM card_link_suppressions WHERE source_id=? AND target_id=?',(source,destination)).fetchone():continue
                    key=uuid.uuid4().hex
                    inserted=s.db.execute('INSERT OR IGNORE INTO card_links VALUES(?,?,?,?,?)',(key,source,destination,'',stamp()))
                    if inserted.rowcount:s.db.execute("INSERT INTO card_link_origins VALUES(?,'automatic')",(key,))
    # Only retired, untouched automatic cards are redirected. Human-edited
    # cards remain their own identity. Archive copies retain the old annotations.
    normalize=lambda t:re.sub(r'[\W_]+','',t).casefold()
    new_titles={normalize(item['title']):block['id'] for item,block in zip(items,blocks)}
    for old in previous_ids:
        row=s.db.execute('SELECT title FROM blocks WHERE id=?',(old,)).fetchone()
        target=new_titles.get(normalize(row['title'])) if row else None
        # A cached audit keeps its original topic keys even when it corrects a
        # title. Fresh generations may reorder keys, so never match them there.
        if same_topics and not target:
            meta=s.db.execute('SELECT topic_key FROM card_metadata WHERE block_id=?',(old,)).fetchone()
            target=keys.get(meta['topic_key']) if meta else None
        if not target or not s.features_store.is_deleted(s,'blocks',old):continue
        s.db.execute('INSERT OR REPLACE INTO card_aliases VALUES(?,?)',(old,target))
        for annotation in s.rows('SELECT * FROM card_annotations WHERE block_id=?',(old,)):
            s.db.execute('INSERT INTO card_annotations VALUES(?,?,?,?,?)',(uuid.uuid4().hex,target,annotation['text'],annotation['created'],annotation['updated']))
        for link in s.rows('SELECT * FROM card_links WHERE source_id=?',(old,)):
            if link['target_id']!=target:
                key=uuid.uuid4().hex;inserted=s.db.execute('INSERT OR IGNORE INTO card_links VALUES(?,?,?,?,?)',(key,target,link['target_id'],link['label'],link['created']))
                origin=s.db.execute('SELECT origin FROM card_link_origins WHERE link_id=?',(link['id'],)).fetchone()
                if inserted.rowcount and origin:s.db.execute('INSERT INTO card_link_origins VALUES(?,?)',(key,origin['origin']))
    # Canonicalize only the new edition. Old archive records stay recoverable.
    # Several past target IDs can resolve to one current card after regeneration.
    for block in blocks:
        links={}
        for link in s.rows('SELECT * FROM card_links WHERE source_id=? ORDER BY created,rowid',(block['id'],)):
            try:target=location(s,link['target_id'])['blockId']
            except ValueError:continue
            if target==block['id']:continue
            if target not in links:links[target]=link
            elif link['label'] and not links[target]['label']:links[target]['label']=link['label']
        s.db.execute('DELETE FROM card_links WHERE source_id=?',(block['id'],))
        for target,link in links.items():s.db.execute('INSERT INTO card_links VALUES(?,?,?,?,?)',(link['id'],block['id'],target,link['label'],link['created']))


def has_personal_content(s,key):
    if s.rows('SELECT 1 FROM card_annotations WHERE block_id=?',(key,)):return True
    # Only the user's own star is personal. Legacy important=2 rows came from
    # the automatic focus route and must not block retirement.
    if s.rows("SELECT 1 FROM block_flags WHERE block_id=? AND important=1",(key,)):return True
    # Old links have no provenance: preserve them rather than guess who added them.
    return bool(s.rows("SELECT 1 FROM card_links l LEFT JOIN card_link_origins o ON o.link_id=l.id WHERE (l.source_id=? OR l.target_id=?) AND COALESCE(o.origin,'personal')<>'automatic'",(key,key)))

def listing(s,course_id=None):
    result=[]
    for course in s.overview()['courses']:
        if course_id and course['id']!=course_id:continue
        for lesson in course['lessons']:
            for block in s.lesson(lesson['id'])['blocks']:result.append(dict(blockId=block['id'],title=block['title'],lessonId=lesson['id'],lessonTitle=lesson['title'],courseId=course['id'],courseName=course['name']))
    return result

def section_parts(path):
    parts=[]
    for part in re.split(r'\s*/\s*',str(path or '')):
        part=re.sub(r'\s*·\s*第\s*\d+\s*段\s*$','',part).strip()
        part=re.sub(r'\s+',' ',part)
        if part and (not parts or part!=parts[-1]):parts.append(part[:80])
    return parts[:6]


def textbook_sections(s,block):
    """Return the cited textbook path as short map levels, without touching card titles."""
    try:
        raw=block.get('sources') or []
        refs=raw if isinstance(raw,list) else json.loads(raw)
        if not isinstance(refs,list):refs=[]
    except (TypeError,ValueError):refs=[]
    counts={};order=[]
    for ref in refs:
        segment_id=ref.get('segmentId') if isinstance(ref,dict) else None
        if not segment_id:continue
        row=s.db.execute('SELECT section_title FROM segment_sections WHERE segment_id=?',(segment_id,)).fetchone()
        path=(row['section_title'] or '').strip() if row else ''
        if not path:continue
        if path not in counts:order.append(path)
        counts[path]=counts.get(path,0)+1
    if not counts:return []
    path=max(order,key=lambda value:counts[value])
    return section_parts(path)


def section_parent(nodes,seen,lesson_id,parts):
    parent=lesson_id
    for index,part in enumerate(parts):
        key=' / '.join(parts[:index+1])
        section_id=lesson_id+':section:'+hashlib.sha256(key.encode()).hexdigest()[:16]
        if section_id not in seen:
            nodes.append(dict(id=section_id,parentId=parent,title=part,text='',blockId=None));seen.add(section_id)
        parent=section_id
    return parent


def map_blocks(s,lesson_id):
    """Read only what a map/export needs, without decorating a whole lesson.

    A course map used to call `lesson()` once per node, which rebuilt every
    material and segment for every card. This query keeps the same card fields
    and normalization while touching only blocks and annotations.
    """
    rows=s.rows('''SELECT b.id,b.title,b.content,b.sources,m.section,m.textbook_section
        FROM blocks b LEFT JOIN card_metadata m ON m.block_id=b.id
        WHERE b.lesson_id=? AND b.id NOT IN (SELECT id FROM deleted_records WHERE table_name='blocks')
        ORDER BY b.position,b.id''',(lesson_id,))
    annotations={}
    for item in s.rows('''SELECT a.* FROM card_annotations a JOIN blocks b ON b.id=a.block_id
        WHERE b.lesson_id=? ORDER BY a.created,a.rowid''',(lesson_id,)):
        annotations.setdefault(item['block_id'],[]).append(item)
    for row in rows:
        row['title']=title_text.short_title(row['title']) or row['title']
        row['section']=row['section'] or '课堂知识'
        row['textbookSection']=row.pop('textbook_section') or ''
        row['content']=note_document.normalize_content(json.loads(row['content']))
        row['sources']=json.loads(row['sources'])
        row['annotations']=annotations.get(row['id'],[])
    return rows


def course_map(s,course_id):
    course=s.exists('courses',course_id);nodes=[dict(id=course_id,parentId=None,title=course['name'],text='',blockId=None)];seen=set()
    for lesson in s.overview()['courses']:
        if lesson['id']!=course_id:continue
        for item in lesson['lessons']:
            blocks=map_blocks(s,item['id'])
            if not blocks:continue
            chapter='chapter:'+hashlib.sha256(item['chapter'].encode()).hexdigest()[:20]
            if chapter not in seen:nodes.append(dict(id=chapter,parentId=course_id,title=item['chapter'],text='',blockId=None));seen.add(chapter)
            lid='lesson:'+item['id'];nodes.append(dict(id=lid,parentId=chapter,title=item['title'],text='',blockId=None))
            for b in blocks:
                # Stored hierarchy is authoritative; older cards fall back to the
                # cited segment's textbook path, then to the short UI label.
                parts=section_parts(b.get('textbookSection')) or textbook_sections(s,b) or [str(b.get('section') or '课堂知识')[:80]]
                parent=section_parent(nodes,seen,lid,parts)
                nodes.append(dict(id=b['id'],parentId=parent,title=b['title'],text=s.card_blocks.outline_text(b['content']),blockId=b['id'],lessonId=item['id'],sourceIds=[r['segmentId'] for r in b['sources']]))
    return dict(courseId=course_id,nodes=nodes)

def export_map(s,course_id):
    data=course_map(s,course_id)
    if not any(n['blockId'] for n in data['nodes']):return None
    root=ET.Element('map',version='1.0.1');elements={};blocks={}
    for node in data['nodes']:
        parent=elements.get(node['parentId'],root)
        attrs=dict(ID='ID_'+node['id'].replace(':','_'),TEXT=node['title'])
        if node['blockId']:attrs['LINK']='note-assistant://card/'+node['blockId']
        element=ET.SubElement(parent,'node',attrs);elements[node['id']]=element
        if node['blockId']:
            lesson_id=node['lessonId']
            if lesson_id not in blocks:blocks[lesson_id]={b['id']:b for b in map_blocks(s,lesson_id)}
            block=blocks[lesson_id].get(node['blockId'])
            if block:
                rich=ET.SubElement(element,'richcontent',TYPE='NOTE');html=ET.SubElement(rich,'html');ET.SubElement(html,'head');body=ET.SubElement(html,'body')
                for text in [node['text'],'出处：'+s.citation_text(block)]+['我的批注（'+a['created']+'）：'+a['text'] for a in block['annotations']]:ET.SubElement(body,'p').text=text
    # Knowledge links are block-graph edges, not guesses from titles. Only
    # draw an edge when both endpoint cards are present in this course map.
    seen=set()
    for link in s.rows('SELECT source_id,target_id FROM card_links ORDER BY created,rowid'):
        source,target=link['source_id'],link['target_id']
        if source==target or source not in elements or target not in elements or (source,target) in seen:continue
        seen.add((source,target))
        ET.SubElement(elements[source],'arrowlink',DESTINATION='ID_'+target,COLOR='#7c6fae')
    return dict(content=ET.tostring(root,encoding='unicode'),title=data['nodes'][0]['title'])

def dispatch(s,method,p):
    if method=='card.location':return location(s,p['blockId'])
    if method=='card.list':return listing(s,p.get('courseId'))
    if method=='card.map':return course_map(s,p['courseId'])
    if method in {'card.annotation_add','card.annotation_save','card.annotation_delete'}:
        block=s.exists('blocks',p['blockId'])
        if method!='card.annotation_add':
            existing=s.db.execute('SELECT * FROM card_annotations WHERE id=? AND block_id=?',(p['id'],block['id'])).fetchone()
            if not existing:raise ValueError('批注不存在')
            if p.get('expectedUpdated')!=existing['updated']:raise ValueError('批注已变化，请刷新后编辑')
        with s.db:
            if method=='card.annotation_delete':s.db.execute('DELETE FROM card_annotations WHERE id=?',(p['id'],))
            else:
                text=str(p.get('text') or '').strip()
                if not text or len(text)>50000:raise ValueError('请输入批注内容，单条最多五万字')
                if method=='card.annotation_add':
                    created=stamp();s.db.execute('INSERT INTO card_annotations VALUES(?,?,?,?,?)',(uuid.uuid4().hex,block['id'],text,created,created))
                else:s.db.execute('UPDATE card_annotations SET text=?,updated=? WHERE id=?',(text,stamp_after(existing['updated']),p['id']))
        return s.lesson(block['lesson_id'])
    if method in {'card.link_add','card.link_remove'}:
        source=s.exists('blocks',p['blockId']);target=location(s,p['targetId'])
        if source['id']==target['blockId']:raise ValueError('请选择其他卡片')
        with s.db:
            pairs=[(source['id'],target['blockId'])]
            if p.get('bidirectional',True):pairs.append((target['blockId'],source['id']))
            for a,b in pairs:
                if method=='card.link_remove':
                    remove_links(s,a,b)
                    s.db.execute('INSERT OR IGNORE INTO card_link_suppressions VALUES(?,?)',(a,b))
                else:
                    s.db.execute('DELETE FROM card_link_suppressions WHERE source_id=? AND target_id=?',(a,b))
                    s.db.execute('INSERT INTO card_links VALUES(?,?,?,?,?) ON CONFLICT(source_id,target_id) DO UPDATE SET label=excluded.label',(uuid.uuid4().hex,a,b,str(p.get('label') or '')[:200],stamp()))
                    saved=s.db.execute('SELECT id FROM card_links WHERE source_id=? AND target_id=?',(a,b)).fetchone()
                    s.db.execute("INSERT OR REPLACE INTO card_link_origins VALUES(?,'personal')",(saved['id'],))
        return s.lesson(source['lesson_id'])
    raise ValueError('不支持的知识卡片操作')
