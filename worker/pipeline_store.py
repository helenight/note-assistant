"""Persistent automatic proofreading/organization with conservative human exceptions."""
import difflib
import hashlib
import json
import re
import unicodedata
from datetime import datetime, timezone


def stamp(): return datetime.now(timezone.utc).isoformat()


def initialize(store):
    store.db.executescript('''
    CREATE TABLE IF NOT EXISTS material_pipeline(material_id TEXT PRIMARY KEY, state TEXT NOT NULL, proof_job TEXT, organize_job TEXT, applied INTEGER NOT NULL DEFAULT 0, error TEXT, updated TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS segment_review_mode(segment_id TEXT PRIMARY KEY, mode TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS lesson_notes_pipeline(lesson_id TEXT PRIMARY KEY,state TEXT NOT NULL,fingerprint TEXT NOT NULL,job_id TEXT,error TEXT,updated TEXT NOT NULL);
    ''');store.db.commit()
    if 'recognition_job' not in {row[1] for row in store.db.execute('PRAGMA table_info(material_pipeline)')}:
        store.db.execute('ALTER TABLE material_pipeline ADD COLUMN recognition_job TEXT');store.db.commit()


def listing(store, lesson_id=None):
    rows=store.rows("SELECT p.*,m.lesson_id,m.name FROM material_pipeline p JOIN materials m ON m.id=p.material_id WHERE m.status<>'failed' AND m.id NOT IN (SELECT id FROM deleted_records WHERE table_name='materials') AND m.lesson_id NOT IN (SELECT id FROM deleted_records WHERE table_name='lessons') ORDER BY p.updated")
    return [row for row in rows if not lesson_id or row['lesson_id']==lesson_id]


def unprocessed_imports(store, lesson_id, materials):
    candidates=[m['id'] for m in materials if m['status'] not in {'failed','importing'} and m['kind']!='audio' and not m.get('pipeline') and
        (any(not s['reviewed'] and s['text'].strip() for s in m['segments']) or m['kind']=='image' and any(not s['reviewed'] for s in m['segments']) or
         (m.get('pdfInfo') or m.get('visualInfo') or {}).get('needsRecognition'))]
    if not candidates:return []
    # An old incomplete batch never reached the AI queue. Do not mistake an
    # existing manual/ambiguous paid request for such an unprocessed import.
    attempted={json.loads(row['snapshot']).get('materialId') for row in store.rows("SELECT snapshot FROM cloud_jobs WHERE target=? AND action IN ('proofread','organize','image','audio')",(lesson_id,))}
    return [key for key in candidates if key not in attempted]


def notes_segments(store, lesson_id):
    store.exists('lessons',lesson_id)
    return store.rows("SELECT s.id,s.version,s.reviewed,s.text FROM segments s JOIN materials m ON m.id=s.material_id WHERE m.lesson_id=? AND s.active=1 AND m.id NOT IN (SELECT id FROM deleted_records WHERE table_name='materials') ORDER BY m.created,m.id,s.position,s.id",(lesson_id,))


def notes_fingerprint(store, lesson_id):
    rows=notes_segments(store,lesson_id)
    return store.material_roles.fingerprint(store,lesson_id,rows)


def baseline_notes(store):
    if store.db.execute("SELECT 1 FROM settings WHERE key='automatic_notes_v037'").fetchone():return
    with store.db:
        for key in {r['lesson_id'] for r in listing(store)}:
            store.db.execute("INSERT OR IGNORE INTO lesson_notes_pipeline VALUES(?,'baseline',?,NULL,NULL,?)",(key,notes_fingerprint(store,key),stamp()))
        store.db.execute("INSERT INTO settings VALUES('automatic_notes_v037','true')")


def notes_next(store, lesson_id=None):
    for lesson in store.rows("SELECT id FROM lessons WHERE id NOT IN (SELECT id FROM deleted_records WHERE table_name='lessons') ORDER BY created,id"):
        key=lesson['id']
        if lesson_id and key!=lesson_id:continue
        rows=listing(store,key)
        if not rows or any(r['state']!='ready' for r in rows):continue
        materials=store.rows("SELECT * FROM materials WHERE lesson_id=? AND id NOT IN (SELECT id FROM deleted_records WHERE table_name='materials')",(key,))
        sources=[m for m in materials if m['status']!='failed' and (m['kind']!='audio' or not store.db.execute('SELECT 1 FROM material_audio WHERE audio_id=?',(m['id'],)).fetchone())]
        if any(not store.db.execute("SELECT 1 FROM segments WHERE material_id=? AND active=1 AND reviewed=1 AND TRIM(text)<>''",(m['id'],)).fetchone() or store.db.execute('SELECT 1 FROM segments WHERE material_id=? AND active=1 AND reviewed=0',(m['id'],)).fetchone() for m in sources):continue
        row=store.db.execute('SELECT * FROM lesson_notes_pipeline WHERE lesson_id=?',(key,)).fetchone();fingerprint=notes_fingerprint(store,key)
        # Existing manually generated notes are never replaced or charged again
        # merely because the app was upgraded.
        if not row and store.db.execute("SELECT 1 FROM blocks WHERE lesson_id=? AND id NOT IN (SELECT id FROM deleted_records WHERE table_name='blocks')",(key,)).fetchone():continue
        if row and (row['state'] in {'running','failed','interrupted','blocked'} or row['fingerprint']==fingerprint and row['state'] in {'ready','baseline'}):continue
        previous=row['job_id'] if row and row['state']=='ready' else None
        if row and row['job_id'] and not previous:previous=json.loads(store.cloud_store.job(store,row['job_id'])['snapshot']).get('replaceJobId')
        return dict(lessonId=key,fingerprint=fingerprint,state=row['state'] if row else 'queued',jobId=row['job_id'] if row else None,replaceJobId=previous)
    return None


def references(store, material, reference_ids=None, *, terms_only=False):
    result=[];unavailable=[];size=0
    for other in store.rows("SELECT * FROM materials WHERE lesson_id=? AND id<>? AND id NOT IN (SELECT id FROM deleted_records WHERE table_name='materials') ORDER BY created,rowid",(material['lesson_id'],material['id'])):
        if other['kind']=='audio': continue
        if reference_ids is not None and other['id'] not in reference_ids:continue
        purpose=store.material_roles.purpose(store,other)
        role=purpose['role']
        if role=='ignore':continue
        if terms_only and (not purpose['use']['terms'] or other['kind'] not in {'pdf','slides','image','text'}):continue
        spans=store.rows('SELECT * FROM segments WHERE material_id=? AND active=1 ORDER BY position,id',(other['id'],))
        found=False
        for span in spans:
            if not store.cloud_store.segment_in_scope(span,purpose):continue
            # Unchecked references use immutable extraction; later automatic edits
            # cannot invalidate another queued document's source anchors.
            mode=store.db.execute('SELECT mode FROM segment_review_mode WHERE segment_id=?',(span['id'],)).fetchone()
            human=bool(span['reviewed']) and (not mode or mode['mode']!='automatic')
            basis='text' if human else 'original'
            if other['kind'] in {'pdf','slides'}:
                table='pdf_pages' if other['kind']=='pdf' else 'slide_pages'
                recognized=store.db.execute(f'SELECT recognized FROM {table} WHERE segment_id=?',(span['id'],)).fetchone()
                if recognized and recognized['recognized']:basis='text'
            text=store.review_store.source_view(store,span) if basis=='text' else span[basis]
            if not text.strip(): continue
            found=True
            if size+len(text)>1200000:
                unavailable.append(other['name']+'（超出检索范围）');continue
            result.append(dict(id=span['id'],materialId=other['id'],version=span['version'],reviewed=human,sourceReviewed=bool(span['reviewed']),basis=basis,text=text,sourceViewVersion=1,location=other['name']+' / '+span['page'],kind=other['kind'],role=role))
            if not purpose['use']['terms']:result[-1]['useTerms']=False
            size+=len(text)
        if not found: unavailable.append(other['name']+'（尚无识别文字）')
    return result,list(dict.fromkeys(unavailable))


def check_references(store, snap):
    for ref in snap.get('referenceEvidence',[]):
        if 'referenceUsedIds' in snap and ref['id'] not in snap['referenceUsedIds']:continue
        current=store.exists('segments',ref['id'])
        # Automatic confirmation promotes identical recognized text; it does
        # not invalidate a transcript that already used that exact edition.
        lost_confirmation=ref.get('sourceReviewed',bool(ref['reviewed'])) and not current['reviewed']
        text=store.review_store.source_view(store,current) if ref.get('sourceViewVersion') and ref['basis']=='text' else current[ref['basis']]
        if not current['active'] or text!=ref['text'] or ref['basis']=='text' and (current['version']!=ref['version'] or lost_confirmation):
            raise ValueError('参考资料已变化，请重新自动处理')


def numeric_tokens(text):
    # Keyboard '-' and compatibility forms (－, ﹣) are mathematical signs too.
    # This guard applies even when the model labels a formula edit as a word.
    return re.findall(r'\d+(?:[.,]\d+)*|[+\-−–=<>%±℃]',unicodedata.normalize('NFKC',text))


def math_canonical(text):
    text=unicodedata.normalize('NFKC',text)
    text=re.sub(r'\\(?:mathrm|mathbf|text|left|right)', '', text)
    text=text.replace('\\(','').replace('\\)','').replace('\\[','').replace('\\]','')
    return re.sub(r'[\s${}^_]', '', text)


def existing_scripts(text):
    supers='⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ⁿ'
    subs='₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎'
    text=re.sub('['+supers+']+',lambda m:'^{'+unicodedata.normalize('NFKC',m.group())+'}',text)
    text=re.sub('['+subs+']+',lambda m:'_{'+unicodedata.normalize('NFKC',m.group())+'}',text)
    return [(mark,group or single) for mark,group,single in re.findall(r'([_^])(?:\{([^{}]+)\}|([^\s{}]))',text)]


def protected_math_change(before, after):
    if numeric_tokens(before)!=numeric_tokens(after):return True
    normalized=[unicodedata.normalize('NFKC',value) for value in (before,after)]
    if not any(sign in ''.join(normalized) for sign in '-−–'):return False
    # Counting signs alone misses 10^-3 -> 10-3 or -ab -> a-b. Preserve the
    # complete mathematical term that contains each minus, independently of
    # surrounding Chinese prose. Formula formatting has its own stricter path.
    def signed_terms(value):
        return [term for term in re.findall(r'[A-Za-z0-9\u0370-\u03ff_{}^()\[\]./+*=<>%±\-−–]+',value) if any(sign in term for sign in '-−–')]
    return signed_terms(normalized[0])!=signed_terms(normalized[1]) or existing_scripts(before)!=existing_scripts(after)


_STANDARD_TERMS = set('ATP ADP AMP GTP GDP GMP cGMP cAMP DNA RNA mRNA tRNA rRNA miRNA siRNA NAD NADH NADP NADPH FAD GPCR PCR EGFR MAPK PI3K actin tubulin myosin'.split())
_WIDTH = str.maketrans({chr(ord(c)+0xfee0):c for c in 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'})


def lesson_spellings(snap):
    # Evidence must agree across distinct course pages. Mixed gene/protein
    # nomenclature is only evidence for an explicit protein context.
    variants = {}
    for ref in snap.get('referenceEvidence',[]):
        if ref.get('useTerms') is False or ref.get('role') in ('ignore','lecture'):
            continue
        for m in re.finditer(r'(?<![A-Za-z0-9_])(ras|raf|smo|smad|akt|ptc|rtk|pkb|mek|erk)(?![A-Za-z0-9_])(?:\s*(蛋白|激酶|受体|通路))?',ref['text'],re.I):
            for context in (False,True) if m[2] else (False,):
                variants.setdefault((m[1].lower(),context),{}).setdefault(m[1],set()).add(ref['id'])
    return {(word,context) for (_,context),choices in variants.items() if len(choices)==1
            for word,pages in choices.items() if len(pages)>=2}


def spelling_rule(edit, base=None, evidence=()):
    """True: known notation; False: case-sensitive lookalike; None: not a case edit."""
    old, new = edit['before'], edit['after']
    plain = old.translate(_WIDTH)
    if old == new or plain.lower() != new.translate(_WIDTH).lower():
        return None
    if (edit.get('kind') not in ('文字','术语') or edit.get('separateReview')
            or edit.get('localSeedSources') or edit.get('suggestedAfter',new) != new
            or protected_math_change(old,new)):
        return False
    if base is not None:
        a,b = edit['start'],edit['end']
        if base[a:b] != old:
            return False
        if re.search('基因|突变|等位|位点|转录本',base[max(0,a-10):b+10]):
            return False
        # Do not normalize a substring of a gene, unit or longer English word.
        if ((re.match('[A-Za-z]',plain) and a and re.match('[a-zA-Z0-9_]',base[a-1].translate(_WIDTH)))
                or (re.search('[A-Za-z]$',plain) and re.match('[a-zA-Z0-9_]',base[b:b+1].translate(_WIDTH)))):
            return False
    normalized = list(old)
    for token in re.finditer(r'(?<![A-Za-z0-9_])[A-Za-z][A-Za-z0-9]*(?![A-Za-z0-9_])',new):
        protein = base is not None and re.match(r'\s*(蛋白|激酶|受体|通路)',base[a+token.end():])
        if (token.group() in _STANDARD_TERMS or (token.group(),False) in evidence
                or (protein and (token.group(),True) in evidence)):
            normalized[token.start():token.end()] = token.group()
    return ''.join(normalized) == new


def automatic_edit(edit, refs):
    # The anchored pass on adoption handles known spellings. Never let a
    # remaining case change through the generic two-character typo rule.
    if spelling_rule(edit) is not None:return False
    if edit['confidence']!='较确定' or edit['kind']=='待确认':return False
    before,after=edit['before'],edit['after']
    if edit['kind']=='符号公式':
        # Formatting can add delimiters/script structure, but cannot invent
        # coefficients, variables, operators or signs.
        scripts=existing_scripts(before)
        return math_canonical(before)==math_canonical(after) and len(after)<=200 and (not scripts or scripts==existing_scripts(after))
    if protected_math_change(before,after): return False
    if any(token in before+after for token in ['抑制','兴奋','增加','减少','升高','降低','促进','阻断','不','无','未','正比','反比']): return False
    if edit['kind']=='标点':
        punctuation=re.compile(r'[\s，。；：！？、,.!?;:“”‘’"\'（）()]')
        return not numeric_tokens(before) and punctuation.sub('',before)==punctuation.sub('',after)
    if edit['kind']=='文字':
        diff=sum(max(a1-a0,b1-b0) for tag,a0,a1,b0,b1 in difflib.SequenceMatcher(a=before,b=after,autojunk=False).get_opcodes() if tag!='equal')
        return max(len(before),len(after))<=60 and diff<=2
    if edit['kind']=='术语':
        matching=[ref for ref in refs if ref['id'] in edit['sourceIds'] and after.strip() in ref['text'] and (ref['reviewed'] or ref['kind'] in {'slides','pdf'})]
        return bool(matching) and len(after.strip())>=2 and difflib.SequenceMatcher(a=before,b=after).ratio()>=.5
    return False


def validate_organization(snap, span):
    original=next(s['text'] for s in snap['materialSegments'] if s['id']==span['segmentId'])
    # Automatic organization adds headings/list layout, retaining original
    # sentences verbatim. A lossy AI answer never silently becomes final text.
    base=re.sub(r'[\s•·]', '', original);result=re.sub(r'[\s•·]', '', span['text'])
    cursor=0
    for char in base:
        cursor=result.find(char,cursor)
        if cursor<0:raise ValueError('自动分点稿遗漏或改写了原句，原校对文字已保留')
        cursor+=1
    if protected_math_change(original,span['text']):raise ValueError('自动分点稿改变了数值或符号，原校对文字已保留')


def resolved(store, material_id):
    data=store.review_store.listing(store,material_id)
    if not data:return False
    for span in data['segments']:
        if span['stale']:
            current=store.exists('segments',span['segmentId']);mode=store.db.execute('SELECT mode FROM segment_review_mode WHERE segment_id=?',(current['id'],)).fetchone()
            if current['active'] and current['reviewed'] and mode and mode['mode']=='manual':continue
            return False
        if any(e['state']=='pending' for e in span['edits']):return False
    return True


def refresh_automatic_references(store, material_id):
    """Recheck a completed automatic review when only its references changed.

    This schedules real proofreading against current sources. It never accepts
    stale suggestions, confirms a user edit, or marks a segment reviewed.
    """
    data=store.review_store.listing(store,material_id)
    if not data or not data['segments']:return False
    job=store.cloud_store.job(store,data['jobId']);snap=json.loads(job['snapshot'])
    if not snap.get('handsFree') or not job['adopted']:return False
    if not any(s['referenceStale'] for s in data['segments']):return False
    if any(s['textStale'] or any(e['state']=='pending' for e in s['edits']) for s in data['segments']):return False
    with store.db:
        store.db.execute("UPDATE material_pipeline SET state='queued_proofread',error=NULL,updated=? WHERE material_id=?",(stamp(),material_id))
    return True


def after_review(store, material_id):
    row=store.db.execute('SELECT * FROM material_pipeline WHERE material_id=?',(material_id,)).fetchone()
    if not row or row['state']!='awaiting_review':return
    if store.db.execute("SELECT 1 FROM segments WHERE material_id=? AND active=1 AND reviewed=0 AND TRIM(text)<>'' LIMIT 1",(material_id,)).fetchone():
        return
    if resolved(store,material_id):
        # Current automatic pre-processing ends at human review. Only the
        # legacy pipeline has an additional organisation step.
        snap=json.loads(store.cloud_store.job(store,row['proof_job'])['snapshot']) if row['proof_job'] else {}
        state='ready' if snap.get('handsFree') else 'queued_organize'
        with store.db:store.db.execute("UPDATE material_pipeline SET state=?,error=NULL,updated=? WHERE material_id=?",(state,stamp(),material_id))


def dispatch(store, method, p):
    if method=='pipeline.audio_needed':
        material=store.exists('materials',p['materialId']);linked=store.db.execute('SELECT audio_id FROM material_audio WHERE material_id=?',(material['id'],)).fetchone()
        if not linked:return False
        for row in store.rows("SELECT snapshot FROM cloud_jobs WHERE action='audio' AND target=?",(material['lesson_id'],)):
            if json.loads(row['snapshot']).get('audioId')==linked['audio_id']:return False
        return True
    if method=='pipeline.list':return listing(store,p.get('lessonId'))
    if method=='pipeline.fallback_proofread':
        key=p['materialId'];row=store.db.execute('SELECT * FROM material_pipeline WHERE material_id=?',(key,)).fetchone()
        if not row or not row['proof_job']:return False
        job=store.cloud_store.job(store,row['proof_job']);snap=json.loads(job['snapshot'])
        if job['status'] not in {'unknown','failed'} or job['action']!='proofread':return False
        if not snap.get('automatic') or not snap.get('handsFree'):return False
        error=job['error'] or ''
        usage=json.loads(job.get('usage') or '{}')
        received=job['cost'] is not None and (usage.get('batchesCompleted',0)>0 or usage.get('prompt_tokens',0)>0)
        legacy_recoverable=any(word in error for word in ['网络请求中断','上次处理被中断','没有变化','不明确的内容','校对建议','返回的结果无法解析'])
        if not received and not legacy_recoverable:return False
        store.cloud_store.check_snapshot(store,snap)
        partial=store.cloud_store.dispatch(store,'cloud.partial',dict(id=job['id'])) or {'segments':[]}
        result=store.review_store.normalize_evidence({**snap,'automatic':True},partial);store.review_store.validate(snap,result)
        notice='本次校对未完整完成，已复用可安全对应原文的结果；其余文字保留原文继续整理，不代表全部校对通过。'
        result['normalizationWarnings']=list(dict.fromkeys(result.get('normalizationWarnings',[])+[notice]))
        with store.db:
            if not job['adopted']:store.review_store.adopt(store,job,snap,result)
            store.db.execute('UPDATE cloud_jobs SET result=?,adopted=1 WHERE id=?',(json.dumps(result,ensure_ascii=False),job['id']))
            store.db.execute("UPDATE material_pipeline SET state='finish_proofread',error=NULL WHERE material_id=?",(key,))
        return dispatch(store,'pipeline.finish_proofread',dict(materialId=key))
    if p.get('materialId'):store.exists('materials',p['materialId'])
    if method=='pipeline.recheck':
        affected=[]
        with store.db:
            for row in listing(store,p['lessonId']):
                if row['state']!='awaiting_review' or not row['proof_job']:continue
                old=json.loads(store.cloud_store.job(store,row['proof_job'])['snapshot'])
                new,_=references(store,store.exists('materials',row['material_id']))
                def signature(refs):return {(r['id'],r['text']) for r in refs}
                if signature(new)!=signature(old.get('referenceEvidence',[])):
                    store.db.execute("UPDATE material_pipeline SET state='queued_proofread',error=NULL,updated=? WHERE material_id=?",(stamp(),row['material_id']));affected.append(row['material_id'])
        return affected
    if method=='pipeline.recover':
        for row in listing(store):
            if row['state']=='blocked' and row['error']=='资料尚未完成校对' and row['proof_job']:
                refresh_automatic_references(store,row['material_id'])
        # Legacy budget failures happened before a paid request was sent. Resume
        # only those; never requeue a running or ambiguous provider response.
        for row in listing(store):
            if row['state'] not in {'blocked','failed'} or '预算' not in (row['error'] or ''):continue
            jobs=[store.cloud_store.job(store,row[key]) for key in ('proof_job','organize_job','recognition_job') if row[key]]
            if all(job['status'] in {'quoted','completed'} for job in jobs) and (row['state']=='blocked' or any(job['status']=='quoted' for job in jobs)):
                dispatch(store,'pipeline.enqueue',dict(materialIds=[row['material_id']],retry=True))
        with store.db:
            for row in store.rows("SELECT * FROM lesson_notes_pipeline WHERE state IN ('failed','blocked')"):
                if '预算' not in (row['error'] or ''):continue
                job=store.cloud_store.job(store,row['job_id']) if row['job_id'] else None
                if not job or job['status']=='quoted':
                    store.db.execute("UPDATE lesson_notes_pipeline SET state='queued',error=NULL,updated=? WHERE lesson_id=?",(stamp(),row['lesson_id']))
            for row in store.rows("SELECT * FROM lesson_notes_pipeline WHERE state='running'"):
                job=store.cloud_store.job(store,row['job_id']) if row['job_id'] else None
                store.db.execute('UPDATE lesson_notes_pipeline SET state=?,error=?,updated=? WHERE lesson_id=?',('finish_notes' if job and job['status']=='completed' else 'interrupted',None if job and job['status']=='completed' else '笔记生成被中断；请查看费用后再继续，不会自动重发',stamp(),row['lesson_id']))
            for row in listing(store):
                if row['state'] in {'proofreading','organizing','recognizing'}:
                    key=row['proof_job'] if row['state']=='proofreading' else row['recognition_job'] if row['state']=='recognizing' else row['organize_job']
                    job=store.cloud_store.job(store,key) if key else None
                    state='finish_proofread' if row['state']=='proofreading' else 'finish_recognize' if row['state']=='recognizing' else 'finish_organize'
                    if not job or job['status']!='completed':state='interrupted'
                    store.db.execute('UPDATE material_pipeline SET state=?,error=?,updated=? WHERE material_id=?',(state,None if state.startswith('finish_') else '处理被中断，请核对任务费用后重试；不会自动重发',stamp(),row['material_id']))
        return listing(store)
    if method=='pipeline.notes_next':return notes_next(store,p.get('lessonId'))
    if method=='pipeline.notes_state':
        store.exists('lessons',p['lessonId']);return store.notes_store.lesson_state(store,p['lessonId'])
    if method=='pipeline.notes_retry':
        store.exists('lessons',p['lessonId'])
        with store.db:store.db.execute("UPDATE lesson_notes_pipeline SET state='queued',error=NULL,updated=? WHERE lesson_id=? AND state IN ('failed','blocked','interrupted')",(stamp(),p['lessonId']))
        return True
    if method=='pipeline.notes_regenerate':
        key=p['lessonId'];store.exists('lessons',key)
        with store.db:
            store.db.execute("INSERT OR IGNORE INTO lesson_notes_pipeline VALUES(?,'ready','',NULL,NULL,?)",(key,stamp()))
            store.db.execute("UPDATE lesson_notes_pipeline SET state=CASE WHEN state IN ('failed','blocked','interrupted') THEN 'queued' ELSE 'ready' END,fingerprint='',error=NULL,updated=? WHERE lesson_id=? AND state IN ('ready','baseline','failed','blocked','interrupted')",(stamp(),key))
        return True
    if method=='pipeline.notes_step':
        key=p['lessonId'];fingerprint=notes_fingerprint(store,key)
        state=p['state']
        if state not in {'running','blocked','failed'}:raise ValueError('笔记生成状态无效')
        if p.get('jobId'):
            job=store.cloud_store.job(store,p['jobId']);snap=json.loads(job['snapshot'])
            if job['target']!=key or job['action']!='notes' or not snap.get('automaticNotes'):raise ValueError('自动笔记任务与课次不匹配')
        if p['fingerprint']!=fingerprint:
            old=store.db.execute('SELECT * FROM lesson_notes_pipeline WHERE lesson_id=?',(key,)).fetchone()
            if state!='failed' or not old or old['fingerprint']!=p['fingerprint']:raise ValueError('资料已变化，等待当前资料处理完成后生成笔记')
            fingerprint=old['fingerprint']
        with store.db:store.db.execute('INSERT OR REPLACE INTO lesson_notes_pipeline VALUES(?,?,?,?,?,?)',(key,state,fingerprint,p.get('jobId'),p.get('error'),stamp()))
        return True
    if method=='pipeline.finish_notes':
        key=p['lessonId'];row=store.db.execute('SELECT * FROM lesson_notes_pipeline WHERE lesson_id=?',(key,)).fetchone()
        if not row or row['state'] not in {'running','finish_notes'}:raise ValueError('笔记生成状态无效')
        job=store.cloud_store.job(store,row['job_id']);snap=json.loads(job['snapshot'])
        if not snap.get('directNotes') and row['fingerprint']!=notes_fingerprint(store,key):raise ValueError('资料已变化，旧笔记草稿未自动采用')
        if job['action']!='notes' or job['target']!=key or not snap.get('automaticNotes'):raise ValueError('自动笔记任务无效')
        with store.db:
            if not job['adopted']:store.cloud_store.adopt(store,job['id'])
            store.db.execute("UPDATE lesson_notes_pipeline SET state='ready',error=NULL,updated=? WHERE lesson_id=?",(stamp(),key))
        return True
    if method=='pipeline.organize_local':
        key=p['materialId'];row=store.db.execute('SELECT * FROM material_pipeline WHERE material_id=?',(key,)).fetchone()
        store.exists('materials',key)
        if not row or row['state']!='queued_organize':raise ValueError('资料尚未完成校对')
        if not resolved(store,key):
            if refresh_automatic_references(store,key):return False
            raise ValueError('资料尚未完成校对')
        # The final notes do semantic organization. Keeping the corrected source
        # verbatim here removes the fragile extra lossless-rewriting AI request.
        with store.db:
            for span in store.rows('SELECT id,text FROM segments WHERE material_id=? AND active=1',(key,)):
                if not span['text'].strip():continue
                store.db.execute('UPDATE segments SET reviewed=1 WHERE id=?',(span['id'],));store.db.execute("INSERT OR REPLACE INTO segment_review_mode VALUES(?,'automatic')",(span['id'],))
            store.db.execute("UPDATE materials SET status='confirmed' WHERE id=?",(key,));store.db.execute("UPDATE material_pipeline SET state='ready',organize_job=NULL,error=NULL,updated=? WHERE material_id=?",(stamp(),key))
        return True
    if method=='pipeline.reference_ready':
        key=p['materialId'];material=store.exists('materials',key)
        if material['kind'] not in {'pdf','slides','image'}:raise ValueError('此操作仅用于已提取的参考资料')
        if material['kind']=='pdf' and store.pdf_material.targets(store,material):raise ValueError('参考资料仍有页面待识别')
        if material['kind']=='slides' and store.slide_material.targets(store,material):raise ValueError('课件仍有图片待识别')
        with store.db:
            store.db.execute('UPDATE segments SET reviewed=1 WHERE material_id=? AND active=1',(key,))
            for span in store.rows('SELECT id FROM segments WHERE material_id=? AND active=1',(key,)):
                store.db.execute("INSERT OR REPLACE INTO segment_review_mode VALUES(?,'automatic')",(span['id'],))
            store.db.execute("UPDATE materials SET status='confirmed' WHERE id=?",(key,))
            store.db.execute("UPDATE material_pipeline SET state='ready',error=NULL,updated=? WHERE material_id=?",(stamp(),key))
        return True
    if method=='pipeline.enqueue':
        ids=list(dict.fromkeys(p['materialIds']));queued=[]
        with store.db:
            for key in ids:
                material=store.exists('materials',key)
                if material['status'] in {'failed','importing'}:continue
                pdf_pending=material['kind']=='pdf' and bool(store.pdf_material.targets(store,material)) or material['kind']=='slides' and bool(store.slide_material.targets(store,material))
                if p.get('recognizeVisuals') and material['kind'] in {'pdf','slides'}:pdf_pending=True
                if material['kind']=='audio' and store.db.execute('SELECT 1 FROM material_audio WHERE audio_id=?',(key,)).fetchone():continue
                has_text=bool(store.db.execute("SELECT 1 FROM segments WHERE material_id=? AND active=1 AND TRIM(text)<>''",(key,)).fetchone())
                if not has_text and material['kind']!='image' and not pdf_pending:continue
                row=store.db.execute('SELECT * FROM material_pipeline WHERE material_id=?',(key,)).fetchone()
                if row and not p.get('retry'):continue
                if row and row['state'] in {'proofreading','organizing','recognizing'}:continue
                if not pdf_pending and row and row['state'] in {'blocked','failed','interrupted'} and row['proof_job'] and resolved(store,key):
                    store.db.execute("UPDATE material_pipeline SET state='queued_organize',error=NULL,updated=? WHERE material_id=?",(stamp(),key))
                else:store.db.execute('INSERT OR REPLACE INTO material_pipeline(material_id,state,updated) VALUES(?,?,?)',(key,'queued_recognize' if pdf_pending or not has_text else 'queued_proofread',stamp()))
                queued.append(key)
        return queued
    if method=='pipeline.step':
        key=p['materialId'];row=store.db.execute('SELECT * FROM material_pipeline WHERE material_id=?',(key,)).fetchone()
        if not row:raise ValueError('自动任务不存在')
        state=p['state'];allowed={'queued_proofread','recognizing','proofreading','organizing','blocked','failed','interrupted','queued_organize','finish_proofread','finish_organize','finish_recognize'}
        if state not in allowed:raise ValueError('自动处理状态无效')
        if p.get('expectedState') and row['state']!=p['expectedState']:raise ValueError('自动处理状态已变化')
        with store.db:
            if state in {'proofreading','organizing','recognizing'}:
                column='proof_job' if state=='proofreading' else 'recognition_job' if state=='recognizing' else 'organize_job'
                job=store.cloud_store.job(store,p['jobId']);expected='proofread' if state=='proofreading' else 'image' if state=='recognizing' else 'organize'
                if job['action']!=expected or json.loads(job['snapshot']).get('materialId')!=key:raise ValueError('自动任务与资料不匹配')
                store.db.execute(f'UPDATE material_pipeline SET {column}=? WHERE material_id=?',(p['jobId'],key))
            store.db.execute('UPDATE material_pipeline SET state=?,error=?,updated=? WHERE material_id=?',(state,str(p.get('error') or '')[:400] or None,stamp(),key))
        return True
    if method=='pipeline.finish_recognize':
        key=p['materialId'];row=store.db.execute('SELECT * FROM material_pipeline WHERE material_id=?',(key,)).fetchone()
        if not row or row['state'] not in {'recognizing','finish_recognize'}:raise ValueError('自动识别状态无效')
        job=store.cloud_store.job(store,row['recognition_job'])
        if not job['adopted']:store.cloud_store.adopt(store,job['id'])
        with store.db:store.db.execute("UPDATE material_pipeline SET state='queued_proofread',error=NULL,updated=? WHERE material_id=?",(stamp(),key))
        return listing(store)
    if method=='pipeline.finish_proofread':
        key=p['materialId'];row=store.db.execute('SELECT * FROM material_pipeline WHERE material_id=?',(key,)).fetchone()
        if not row or row['state'] not in {'proofreading','finish_proofread'}:raise ValueError('自动校对状态无效')
        job=store.cloud_store.job(store,row['proof_job']);snap=json.loads(job['snapshot'])
        with store.db:
            if not job['adopted']:store.cloud_store.adopt(store,job['id'])
            data=store.review_store.listing(store,key)
            choices=[dict(editId=e['id'],decision='accept') for span in data['segments'] for e in span['edits'] if e['state']=='pending' and automatic_edit(e,snap.get('referenceEvidence',[]))]
            if choices:store.review_store.dispatch(store,'proofread.decide',dict(jobId=job['id'],choices=choices,confirm=False,expectedVersions={s['segmentId']:s['expectedVersion'] for s in data['segments']}))
            if snap.get('handsFree'):
                data=store.review_store.listing(store,key);flags=[]
                for span in data['segments']:
                    for edit in span['edits']:
                        if edit['state']!='pending':continue
                        if edit['kind']!='待确认':
                            detail={k:v for k,v in edit.items() if k not in {'id','state'}}
                            # Keep the rejected numeric alternative in the UI
                            # metadata, not in source text used to write notes.
                            reason='此建议涉及数值或正负号变化（包括公式中负号的归属），未自动采用，原文保留。' if protected_math_change(edit['before'],edit['after']) else 'AI 建议将“'+edit['before']+'”改为“'+edit['after']+'”，证据尚不足，原文保留。'+edit['reason']
                            detail.update(kind='待确认',confidence='需确认',after=edit['before'],suggestedAfter=edit['after'],reportedKind=edit['kind'],reason=reason[:600])
                            store.db.execute('UPDATE proofread_edits SET detail=? WHERE id=?',(json.dumps(detail,ensure_ascii=False),edit['id']))
                        flags.append(dict(editId=edit['id'],decision='flag'))
                if flags:store.review_store.dispatch(store,'proofread.decide',dict(jobId=job['id'],choices=flags,confirm=False,expectedVersions={s['segmentId']:s['expectedVersion'] for s in data['segments']}))
            state='queued_organize' if resolved(store,key) else 'awaiting_review'
            store.db.execute('UPDATE material_pipeline SET state=?,applied=applied+?,error=NULL,updated=? WHERE material_id=?',(state,len(choices),stamp(),key))
        return listing(store)
    if method=='pipeline.finish_organize':
        key=p['materialId'];row=store.db.execute('SELECT * FROM material_pipeline WHERE material_id=?',(key,)).fetchone()
        if not row or row['state'] not in {'organizing','finish_organize'}:raise ValueError('自动分点状态无效')
        job=store.cloud_store.job(store,row['organize_job'])
        with store.db:
            if not job['adopted']:store.cloud_store.adopt(store,job['id'])
            for span in store.rows('SELECT * FROM segments WHERE material_id=? AND active=1',(key,)):
                if span['text'].strip():
                    store.db.execute('UPDATE segments SET reviewed=1 WHERE id=?',(span['id'],))
                    store.db.execute("INSERT OR REPLACE INTO segment_review_mode VALUES(?,'automatic')",(span['id'],))
            pending=store.db.execute('SELECT COUNT(*) FROM segments WHERE material_id=? AND active=1 AND reviewed=0',(key,)).fetchone()[0]
            store.db.execute('UPDATE materials SET status=? WHERE id=?',('review' if pending else 'confirmed',key))
            store.db.execute("UPDATE material_pipeline SET state='ready',error=NULL,updated=? WHERE material_id=?",(stamp(),key))
        return listing(store)
    raise ValueError('不支持的自动处理操作')
