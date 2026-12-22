"""Import reviewed picture selections without importing or composing note prose."""
import copy,hashlib,json,uuid
from datetime import datetime,timezone

def body_hash(doc):
    def clean(node):
        item=copy.deepcopy(node)
        if item.get('type')=='text' and item.get('marks'):
            marks=[m for m in item['marks'] if m.get('type')!='aiHighlight']
            if marks:item['marks']=marks
            else:item.pop('marks',None)
        if 'content' in item:item['content']=[clean(c) for c in item['content'] if c['type']!='noteFigure']
        return item
    return hashlib.sha256(json.dumps(clean(doc),ensure_ascii=False,sort_keys=True,separators=(',',':')).encode()).hexdigest()

def apply(s,p):
    lesson_id=p['lessonId'];s.exists('lessons',lesson_id);plan=p.get('plan')
    if not isinstance(plan,dict) or plan.get('format')!='note-figure-audit-v1' or plan.get('lessonId')!=lesson_id:raise ValueError('配图方案不属于当前课次')
    rows=plan.get('rows')
    if not isinstance(rows,list) or not 1<=len(rows)<=200 or len(json.dumps(plan,ensure_ascii=False))>500000:raise ValueError('配图方案格式或大小无效')
    if not all(isinstance(r,dict) and isinstance(r.get('cardId'),str) for r in rows) or len({r['cardId'] for r in rows})!=len(rows):raise ValueError('配图方案存在重复或无效卡片')
    cards={b['id']:b for b in s.lesson(lesson_id)['blocks']};ready=[];skipped=[]
    for r in rows:
        b=cards.get(r['cardId'])
        if not b or b['title']!=r.get('title') or body_hash(b['content'])!=r.get('bodyHash'):
            skipped.append(dict(cardId=r['cardId'],reason='卡片已编辑、删除或不属于当前课次'));continue
        materials=s.rows("SELECT * FROM materials WHERE lesson_id=? AND hash=? AND kind='pdf' AND id NOT IN (SELECT id FROM deleted_records WHERE table_name='materials')",(lesson_id,r.get('sourceHash')))
        page=r.get('page');caption=r.get('caption');region=r.get('region')
        if type(page)!=int or page<1 or not isinstance(caption,str) or len(caption)>500:raise ValueError('配图页码或图注无效')
        if not isinstance(region,list) or len(region)!=4 or not all(type(n) in {int,float} and 0<=n<=1 for n in region) or region[0]>=region[2] or region[1]>=region[3]:raise ValueError('配图截图区域无效')
        matches=[span for m in materials for span in s.rows('SELECT id FROM segments WHERE material_id=? AND position=? AND active=1',(m['id'],page-1))]
        if not matches:skipped.append(dict(cardId=b['id'],reason='原课件已删除、替换或页码不存在'));continue
        def figures(n):return ([n] if n['type']=='noteFigure' else [])+sum((figures(c) for c in n.get('content',[])),[])
        existing=figures(b['content'])
        # Replace the known automatic image, or exactly reapply this selection.
        # A personally inserted/reframed figure must survive a stale import.
        manual=False
        for n in existing:
            asset=s.note_images.asset(s,n['attrs']['imageId'])
            exact=asset['segment_id']==matches[0]['id'] and json.loads(asset['crop'])==region and n['attrs'].get('caption')==caption
            automatic=n['attrs'].get('caption') in {b['title']+' · 资料原图',b['title']+' · 课件图表'}
            if not exact and not automatic:manual=True
        if len(existing)>1 or manual:
            skipped.append(dict(cardId=b['id'],reason='保留你添加或修改的配图'));continue
        ready.append((b,r,matches[0]['id']))
    changed=0
    with s.db:
        for b,r,segment_id in ready:
            result=s.note_images.create(s,dict(lessonId=lesson_id,segmentId=segment_id,region=r['region']))
            node=dict(type='noteFigure',attrs=dict(imageId=result['imageId'],caption=r['caption'],sourceLabel=result['sourceLabel']))
            doc=copy.deepcopy(s.focus_store.strip_marks(b['content']));replaced=False
            def replace(n):
                nonlocal replaced
                if n['type']=='noteFigure':replaced=True;return copy.deepcopy(node)
                if 'content' in n:n['content']=[replace(c) for c in n['content']]
                return n
            doc=replace(doc)
            if not replaced:
                at=next((i+1 for i,n in enumerate(doc['content']) if n['type'] in {'paragraph','bulletList','orderedList','table'}),0)
                doc['content'].insert(at,node)
            original=s.exists('blocks',b['id']);untouched=s.generated_blocks.owned(s,b['id'],b)
            sources=json.loads(original['sources'] or '[]')
            # Compare after block metadata is restored: a re-applied plan builds
            # the same figure node without its stable ID until this step.
            doc,_=s.card_blocks.prepare(doc,b['id'],sources,original['version']+1)
            base=s.focus_store.strip_marks(b['content'])
            if doc==base:continue
            s.db.execute('INSERT INTO revisions VALUES(?,?,?,?)',(uuid.uuid4().hex,b['id'],json.dumps(original,ensure_ascii=False),datetime.now(timezone.utc).isoformat()))
            s.db.execute('UPDATE blocks SET content=?,version=version+1 WHERE id=?',(json.dumps(doc,ensure_ascii=False),b['id']))
            s.card_blocks.rebuild(s,b['id'],doc,original['version']+1,sources)
            s.focus_store.prune(s,b['id'],doc)
            if untouched:
                s.db.execute('UPDATE generated_units SET generated_signature=? WHERE lesson_id=? AND block_id=?',(s.unit_cards.signature({**b,'content':doc}),lesson_id,b['id']))
                s.generated_blocks.refresh(s,b['id'],{**b,'content':doc})
            changed+=1
    return dict(data=s.lesson(lesson_id),report=dict(changedCards=changed,matchedCards=len(ready),skipped=skipped,newModelCalls=0,rewrittenSentences=0))
