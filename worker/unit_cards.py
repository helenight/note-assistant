"""Stable automatic-unit adoption. Personal bodies, annotations and links survive."""
import json
import uuid
from datetime import datetime, timezone
try:from . import generated_blocks
except ImportError:import generated_blocks

def stamp():return datetime.now(timezone.utc).isoformat()
# One signature definition for both adoption units and cross-workflow retirement.
signature=generated_blocks.signature

def initialize(s):
    s.db.execute('''CREATE TABLE IF NOT EXISTS generated_units(
      lesson_id TEXT NOT NULL,unit_key TEXT NOT NULL,block_id TEXT NOT NULL,
      generated_signature TEXT NOT NULL,PRIMARY KEY(lesson_id,unit_key))''')

def save(s,item,snap,result):
    """Within cloud adoption's transaction; do not commit here."""
    lesson_id=item['target'];refs={x['id']:x['version'] for x in snap['evidence']}
    old={r['unit_key']:r for r in s.rows('SELECT * FROM generated_units WHERE lesson_id=?',(lesson_id,))}
    blocks=[];retired=[];protected=[]
    if s.db.execute("SELECT 1 FROM blocks WHERE lesson_id=? AND id NOT IN (SELECT id FROM deleted_records WHERE table_name='blocks') LIMIT 1",(lesson_id,)).fetchone():s.features_store.create_version(s,lesson_id,'增量更新知识卡片前',commit=False)
    # Blocks reused through the unit map are handled by the unit loop below.
    # Everything else the replaced edition still owns — including a set written
    # by the other workflow — is retired here.
    retired=s.generated_blocks.retire(s,lesson_id,snap,exclude={r['block_id'] for r in old.values()})
    position=s.db.execute('SELECT COALESCE(MAX(position),-1)+1 FROM blocks WHERE lesson_id=?',(lesson_id,)).fetchone()[0]
    for index,card in enumerate(result['blocks']):
        unit=card.get('key') or 'unkeyed-'+str(index);mapped=old.get(unit)
        row=s.db.execute('SELECT * FROM blocks WHERE id=? AND lesson_id=?',(mapped['block_id'],lesson_id)).fetchone() if mapped else None
        if row and s.features_store.is_deleted(s,'blocks',row['id']):row=None
        if row and signature(row)!=mapped['generated_signature']:
            # Keep the user's edited body as a personal card. Never replace or
            # redirect it; annotations and personal links still target that ID.
            protected.append(row['id'])
            s.db.execute("UPDATE card_metadata SET section='我的补充（原卡片）' WHERE block_id=?",(row['id'],))
            row=None
        key=row['id'] if row else uuid.uuid4().hex
        sources=[dict(segmentId=x,version=refs[x]) for x in dict.fromkeys(card['sourceIds'])]
        content=s.card_presentation.document(s,card,lesson_id,enabled=snap.get('cardReadabilityVersion',0)>=1,rich=bool(snap.get('richCardVersion')))
        content,_=s.card_blocks.prepare(content,key,sources,1)
        generated=dict(title=card['title'],kind=card['kind'],content=content)
        digest=signature(generated)
        if row:
            changed=signature(row)!=digest or json.loads(row['sources'])!=sources or row['source_stale']
            if changed:
                s.db.execute('INSERT INTO revisions VALUES(?,?,?,?)',(uuid.uuid4().hex,key,json.dumps(dict(row),ensure_ascii=False),stamp()))
                s.db.execute('UPDATE blocks SET title=?,kind=?,content=?,sources=?,version=version+1,source_stale=0,updated=? WHERE id=?',
                  (card['title'],card['kind'],json.dumps(content,ensure_ascii=False),json.dumps(sources),stamp(),key))
                s.note_times.generated(s,key,item)
            version=row['version']+int(bool(changed))
        else:
            version=1
            s.db.execute('INSERT INTO blocks VALUES(?,?,?,?,?,?,?,1,0,?)',(key,lesson_id,card['title'],card['kind'],json.dumps(content,ensure_ascii=False),json.dumps(sources),position+index,stamp()))
            s.note_times.generated(s,key,item)
        s.card_blocks.rebuild(s,key,content,version,sources,generated=True)
        blocks.append(dict(id=key,version=version))
        if card.get('important'):
            flag=s.db.execute('SELECT important FROM block_flags WHERE block_id=?',(key,)).fetchone()
            if not flag or not flag['important']:
                s.db.execute('INSERT OR REPLACE INTO generated_flags VALUES(?,?,?,?)',
                             (key,int(card['important']),str(card.get('importance_note') or '')[:3000],stamp()))
        s.db.execute('INSERT OR REPLACE INTO generated_units VALUES(?,?,?,?)',(lesson_id,unit,key,digest))
        s.generated_blocks.record(s,lesson_id,item['id'],key,generated)
    current={c.get('key') or 'unkeyed-'+str(i) for i,c in enumerate(result['blocks'])}
    for unit,mapped in old.items():
        if unit in current:continue
        row=s.db.execute('SELECT * FROM blocks WHERE id=?',(mapped['block_id'],)).fetchone()
        if row and not s.features_store.is_deleted(s,'blocks',row['id']) and signature(row)==mapped['generated_signature'] and not s.card_store.has_personal_content(s,row['id']):
            target=dict(kind='block',blockId=row['id']);target['signature']=s.features_store.target(s,target)['signature'];s.features_store.delete(s,target,commit=False);retired.append(row['id'])
        s.db.execute('DELETE FROM generated_units WHERE lesson_id=? AND unit_key=?',(lesson_id,unit))
    # Rebuild only machine associations. Personal relationships and explicit
    # removals persist through an incremental update.
    for b in blocks:
        for link in s.rows("SELECT l.id FROM card_links l JOIN card_link_origins o ON o.link_id=l.id WHERE l.source_id=? AND o.origin='automatic'",(b['id'],)):
            s.db.execute('DELETE FROM card_links WHERE id=?',(link['id'],));s.db.execute('DELETE FROM card_link_origins WHERE link_id=?',(link['id'],))
    s.card_store.generated(s,result['blocks'],blocks,retired,same_topics=True)
    snap['blocks']+=blocks;snap['generatedBlockIds']=[b['id'] for b in blocks]
    snap['incrementalAdoption']=dict(stableIds=True,protectedPersonalCopies=protected)
    s.db.execute('UPDATE cloud_jobs SET snapshot=? WHERE id=?',(json.dumps(snap,ensure_ascii=False),item['id']))

