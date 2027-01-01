"""Opt-in review assistance. Preview first, retain evidence and reversible editions."""
import copy
import hashlib
import json
import re
import math
try:from . import local_review
except ImportError:import local_review


def initialize(store):
    store.db.executescript('''
    CREATE TABLE IF NOT EXISTS review_assist_runs(job_id TEXT PRIMARY KEY, material_id TEXT NOT NULL, parent_id TEXT NOT NULL, before_data TEXT NOT NULL, after_data TEXT NOT NULL, undone INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS review_audio_evidence(job_id TEXT PRIMARY KEY, segment_id TEXT NOT NULL, version INTEGER NOT NULL, audio_id TEXT NOT NULL, start REAL NOT NULL, end REAL NOT NULL, text TEXT NOT NULL);
    ''')


def clip_range(store,snap,sid):
    row=store.exists('segments',sid)
    mid=snap['materialId'];audio=snap['audioId']
    if sid in blocked_segments(store,mid):raise ValueError('此段已标记为需人工回听，不能重发')
    if row['material_id']!=mid or not row['active'] or row['reviewed']:raise ValueError('只能重听当前未确认的课堂片段')
    if mid!=audio and not store.db.execute('SELECT 1 FROM material_audio WHERE material_id=? AND audio_id=?',(mid,audio)).fetchone():raise ValueError('绑定录音已变化')
    t=store.db.execute('SELECT start,end FROM segment_times WHERE segment_id=?',(sid,)).fetchone()
    if not t or not all(math.isfinite(n) for n in t) or not 0<=t[0]<t[1] or t[1]-t[0]>95:raise ValueError('请先设置有效的片段起止时间（最长 95 秒）')
    return dict(segmentId=sid,version=row['version'],start=max(0,t[0]-2),end=t[1]+2,page=row['page'])


def signature(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True).encode()).hexdigest()


def current_review(store, mid):
    data=store.review_store.listing(store,mid)
    if not data:raise ValueError('请先完成并采用 AI 预校对')
    return data


def memory(store, mid):
    """Only actual accepted term decisions on a still manually confirmed edition."""
    m=store.exists('materials',mid);course=store.exists('lessons',m['lesson_id'])['course_id']
    rows=store.rows('''SELECT e.detail,s.id,s.material_id,s.text,s.version,r.version AS review_version,j.id AS job_id
        FROM proofread_edits e JOIN proofread_reviews r ON r.job_id=e.job_id AND r.segment_id=e.segment_id
        JOIN segments s ON s.id=e.segment_id JOIN segment_review_mode mode ON mode.segment_id=s.id
        JOIN materials m ON m.id=s.material_id JOIN lessons l ON l.id=m.lesson_id
        JOIN cloud_jobs j ON j.id=e.job_id
        WHERE e.state='accepted' AND s.active=1 AND s.reviewed=1 AND mode.mode='manual'
          AND j.adopted=1 AND l.course_id=? ORDER BY j.created DESC,e.rowid DESC''',(course,))
    pairs={};latest={}
    for j in store.rows("SELECT j.id,j.material_id FROM cloud_jobs j WHERE j.adopted=1 AND j.action='proofread' AND EXISTS(SELECT 1 FROM proofread_reviews r WHERE r.job_id=j.id) ORDER BY j.created DESC"):
        latest.setdefault(j['material_id'],j['id'])
    for row in rows:
        try:store.exists('segments',row['id'])
        except ValueError:continue
        edit=json.loads(row['detail'])
        # Assisted/automatic decisions never train themselves as human decisions.
        if edit.get('assisted') or edit.get('automaticDecision') or row['version']!=row['review_version']:continue
        before,after=edit.get('before',''),edit.get('after','')
        if edit.get('kind')!='术语' or not (2<=len(before)<=40 and 2<=len(after)<=40) or before==after or after not in row['text']:continue
        mid=row['material_id']
        if mid not in latest:continue
        if latest[mid]!=row['job_id']:continue
        key=(before,after)
        pairs.setdefault(key,dict(before=before,after=after,examples=[]))['examples'].append(dict(segmentId=row['id'],version=row['version'],text=row['text'][:700]))
    conflicts={a for a,b in pairs if len({bb for aa,bb in pairs if aa==a})>1}
    return [v for (a,b),v in pairs.items() if a not in conflicts][:200]


def blocked_segments(store,mid):
    # Never resubmit areas explicitly withheld by the provider in a later draft.
    blocked=set()
    for row in store.rows("SELECT result FROM cloud_jobs WHERE material_id=? AND action='proofread' AND result IS NOT NULL AND result LIKE '%未通过百炼内容检查%'",(mid,)):
        for span in json.loads(row['result']).get('segments',[]):
            if any('未通过百炼内容检查' in e.get('reason','') for e in span.get('edits',[])):blocked.add(span['segmentId'])
    return blocked


def evidence(store,mid,row):
    entries=store.rows('SELECT job_id,audio_id,start,end,text FROM review_audio_evidence WHERE segment_id=? AND version=? ORDER BY rowid DESC LIMIT 1',(row['id'],row['version']))
    if not entries:return []
    e=entries[0]
    try:
        store.exists('materials',e['audio_id'])
        span=clip_range(store,dict(materialId=mid,audioId=e['audio_id']),row['id'])
    except ValueError:return []
    return entries if (span['start'],span['end'])==(e['start'],e['end']) else []


def selected_pages(store,snap):
    parent=json.loads(store.cloud_store.job(store,snap['assistParent'])['snapshot'])
    # The original selection is broader than the excerpts used by the first
    # model. Search only unchanged pages still permitted in both selections.
    original=allowed_refs(dict(referenceEvidence=parent.get('referenceEvidence',[])))
    selected={sid:r['text'] for sid,r in original.items()}
    return [r for r in allowed_refs(snap).values() if selected.get(r['id'])==r['text']]


def single_anchor(span,current):
    pending=[e for e in span['edits'] if e['state']=='pending']
    if len(pending)!=1 or any(e['state']=='flagged' for e in span['edits']):return None
    e=pending[0]
    if e.get('localSeedSources') or not anchored(span['baseText'],e):return None
    candidate=e.get('suggestedAfter') or e['after']
    if not isinstance(candidate,str) or not candidate.strip() or candidate==e['before'] or len(candidate)>200:return None
    # The original offsets are immutable. Earlier accepted edits may have
    # changed the visible offset, including when the same word occurs twice.
    start=e['start']+sum(len(x['after'])-len(x['before']) for x in span['edits']
                         if x['state']=='accepted' and x['end']<=e['start'])
    if start<0 or current[start:start+len(e['before'])]!=e['before']:return None
    return start


def snapshot(store, snap, *, independent=False, reduce_only=False):
    mid=snap['materialId'];data=current_review(store,mid)
    source={s['segmentId']:s for s in data['segments']}
    rows=store.rows('SELECT * FROM segments WHERE material_id=? AND active=1 ORDER BY position,id',(mid,))
    targets=[];blocked=blocked_segments(store,mid)
    for i,row in enumerate(rows):
        span=source.get(row['id'])
        if row['reviewed'] or row['id'] in blocked or not span or span['stale']:continue
        edits=[copy.deepcopy(e) for e in span['edits'] if e['state']=='pending']
        if not edits:continue
        start=single_anchor(span,row['text'])
        if independent:
            if start is None or '〔?〕' in row['text'] or '待确认' in row['text']:continue
        for e in edits:
            pair=(local_review.independent_pair(e) if independent else None) or term_pair(e,row['text'])
            if pair:e['citationTerm']=pair[1]
        targets.append(dict(id=row['id'],baseText=span['baseText'],flagged=('〔?〕' in row['text'] or '待确认' in row['text'] or any(e['state']=='flagged' for e in span['edits'])),text=row['text'],page=row['page'],version=row['version'],edits=edits,
                            previous=rows[i-1]['text'][-600:] if i and rows[i-1]['id'] not in blocked else '',following=rows[i+1]['text'][:600] if i+1<len(rows) and rows[i+1]['id'] not in blocked else '',
                            audio=evidence(store,mid,row)))
        if start is not None:targets[-1]['currentStart']=start
    if independent and not targets:raise ValueError('没有仅剩一条明确替换建议的可复核段落，未提交请求')
    if not targets:raise ValueError('当前没有可复核的未确认建议；已人工确认、需人工回听或已失效的段落保持不动')
    # source_view is appropriate for ordinary proofreading. Assistance needs
    # the actual current text and the exact adopted decision states.
    snap.update(assistVersion=1,assistRules=4,assistParent=data['jobId'],assistSignature=signature(data),assistTargets=targets,termMemory=memory(store,mid),sourceViewVersion=0)
    if independent or reduce_only:snap['referenceEvidence']=selected_pages(store,snap)
    if independent:snap['independentReview']=1
    if reduce_only:
        snap['assistTargets']=paid_targets(snap,independent,reviewed_targets(store,snap))
        if not snap['assistTargets']:raise ValueError('不需要付费：没有能通过整段核验的候选。请先使用免费筛查或逐句对照。')
        snap['reduceOnly']=True
    snap['materialSegments']=[{k:r[k] for k in ('id','version','text','reviewed','page')} for r in rows]
    return snap


def check(store,snap):
    data=current_review(store,snap['materialId'])
    for span in snap['assistTargets']:
        if span.get('audio',[])!=evidence(store,snap['materialId'],span):raise ValueError('重听依据已变化，请重新预览')
    for pair in snap.get('termMemory',[]):
        for sample in pair['examples']:
            row=store.exists('segments',sample['segmentId'])
            if not row['active'] or not row['reviewed'] or row['version']!=sample['version']:raise ValueError('术语记忆已变化，请重新预览')
    if blocked_segments(store,snap['materialId']).intersection(s['id'] for s in snap['assistTargets']):
        raise ValueError('部分片段已改为人工回听，请重新预览')
    if data['jobId']!=snap['assistParent'] or signature(data)!=snap['assistSignature']:
        raise ValueError('校对建议已处理或参考资料发生变化，请重新预览复核')


def _spacing(text):
    # Never join two Latin tokens, numbers, or formula components.
    return re.sub(r'(?<=[\u4e00-\u9fff，。])[ \t]+|[ \t]+(?=[\u4e00-\u9fff，。])','',text).strip(' \t')


def _repeat(a,b):
    # Only consume the repeated unit and its own pause. Never strip arbitrary
    # punctuation from both sentences to make an unrelated rewrite match.
    if len(a)<=len(b):return False
    for start in range(len(b)):
        if a[:start]!=b[:start]:break
        for n in range(1,min(16,len(b)-start,len(a)-len(b))+1):
            unit=b[start:start+n]
            if not re.fullmatch(r'[\u4e00-\u9fff]{1,16}',unit):continue
            if n==1 and unit not in '我你他它她这那被就都':
                if not (unit=='当' and b[start:].startswith('当然') and a[start:].startswith('当当当')):continue
            if n>1 and (len(set(unit))==1 or unit in ('各自','一一','反复','先后')
                        or re.search(r'[零二三四五六七八九十百千万两]',unit)):continue
            rest=a[start:]
            for _ in range(5):
                if not rest.startswith(unit):break
                rest=rest[n:]
                if n>1 and rest.startswith(('，','、','。')):rest=rest[1:]
                if rest==b[start:]:return True
    return False


def mechanical(edit):
    if edit.get('confidence')!='较确定' or edit.get('kind') not in {'文字','标点'}:return False
    before,after=edit['before'],edit['after']
    if not after.strip() or before==after or len(before)>200 or store_guard(edit):return False
    if re.search(r'[^\u4e00-\u9fffA-Za-z \t，。、….,]',before+after):return False
    a,b=_spacing(before),_spacing(after)
    if a==b:return bool(re.search(r'[\u4e00-\u9fff]',a))
    if edit['kind']=='标点':
        # A pause in an unfinished clause or a break inside a phrase. Do not
        # reinterpret questions, lists, or the punctuation of a formula.
        if re.search(r'会。(?=就|$)',a) and a.replace('会。','会……',1)==b:return True
        if re.fullmatch(r'[\u4e00-\u9fff，。]+',a):
            for m in re.finditer(r'(?<=[\u4e00-\u9fff])。(?=[\u4e00-\u9fff])',a):
                if any(a[:m.start()]+join+a[m.end():]==b for join in ('','，')):return True
        if re.fullmatch(r'[a-z]{3,}\. +(?:they|the|a|an|it)(?: [a-z]+)*',before):
            return re.sub(r'\. +([a-z])',lambda m:'. '+m[1].upper(),before)==after
    # When a recording was split mid-word the ASR sometimes restarts at
    # the preceding syllable. Require the complete word on the right.
    for cut in re.finditer(r'([\u4e00-\u9fff])。(?=培养|表面|导致|还有|然后)',a):
        if a[cut.start()]==a[cut.end()] and a[:cut.start()]+a[cut.end():]==b:return True
    if _repeat(a,b):return True
    # 呃逆 is a medical term. Only drop isolated hesitation in running speech.
    return ('呃' in a and '呃逆' not in a and '呃' not in b and
            re.sub(r'(?<=[\u4e00-\u9fff。])呃，?(?=[\u4e00-\u9fff])','',a)==b)


def anchored(text,edit):
    a,b=edit.get('start'),edit.get('end')
    return type(a) is int and type(b) is int and 0<=a<b<=len(text) and text[a:b]==edit.get('before') and isinstance(edit.get('after'),str) and len(edit['after'])<=200


def local_plan(snap):
    refs=allowed_refs(snap)
    def vote(span,edit):
        decision,reason,quotes=local_decision(snap,span,edit,refs)
        return dict(editId=edit['id'],decision=decision,reason=reason,evidence=quotes)
    return dict(local=True,decisions=[dict(segmentId=s['id'],reason='本地核验',edits=[vote(s,e) for e in s['edits']]) for s in snap['assistTargets']])


def allowed_refs(snap):
    used=set(snap['referenceUsedIds']) if 'referenceUsedIds' in snap else None
    return {s['id']:s for s in snap.get('referenceEvidence',[]) if s.get('useTerms') is not False
            and s.get('role') not in ('ignore','lecture') and (used is None or s['id'] in used)}


def local_decision(snap,span,edit,refs):
    manual=('manual','保留人工核对',[])
    if not anchored(span.get('baseText',span['text']),edit) or edit.get('localSeedSources'):return manual
    if snap.get('localRules')==3:
        if span.get('flagged') or edit.get('separateReview') or edit.get('suggestedAfter'):return manual
        if (not edit.get('sourceIds') and not edit.get('evidenceNotice')
                and not re.search('回听|待核|未完整|不确定|疑为|疑似',edit.get('reason',''))
                and local_review.restart_only(edit)):
            return 'accept','仅删除重复起句，原句其余内容不变',[]
        if not snap.get('speechOnly'):
            if edit.get('formatOnly') and not edit.get('evidenceNotice'):
                return 'accept','沿用预校对的规范写法核验',[]
            speech=local_decision(dict(snap,speechOnly=True),span,edit,refs)
            if speech[0]!='manual':return speech
            if edit['kind'] in ('文字','标点'):return manual
            return local_review.spelling(span,edit,refs,snap.get('termMemory',[])) or manual
    if snap.get('speechOnly'):
        if (span.get('flagged') or edit.get('suggestedAfter') or edit.get('evidenceNotice')
            or edit.get('separateReview') or edit.get('sourceIds') or store_guard(edit)
            or re.search(r'需回听|请回听|未完整|待核|不确定|疑为|疑似',edit.get('reason',''))):return manual
        if '呃逆' in span['text'] or re.search(r'[\d０-９]|否|非|两两|并非|除外',edit['before']+edit['after']):return manual
        if local_review.spoken_form(span,edit):return 'accept','只整理口语句式、语气词或重复起句',[]
        if mechanical(edit) or local_review.speech(span,edit):return 'accept','仅处理空格、断句、口吃或停顿',[]
        return manual
    if mechanical(edit):return 'accept','仅处理空格、断句、口语重复或填充词',[]
    if not snap.get('assistLocal') or snap.get('localRules')!=2 or span.get('flagged'):return manual
    if local_review.speech(span,edit):return 'accept','仅整理空格、口吃或语气停顿',[]
    return local_review.spelling(span,edit,refs,snap.get('termMemory',[])) or manual


# These are spelling candidates, never global replacements. Every change in
# the suggestion must be explained by the same context-bound substitution.
_SPELLINGS = (
    (r'突出(?=前细胞|后细胞|信号传递|前膜|后膜|间隙)','突触'),
    (r'细胞脂膜','细胞质膜'),
    (r'机动蛋白','肌动蛋白'),
    (r'细胞外机制','细胞外基质'),
    (r'(?<=特定的)积蓄','基序'),
    (r'(?<![A-Za-z0-9_])(?:acting|Acting)(?![A-Za-z0-9_])','actin'),
    (r'(?<![A-Za-z0-9_])(?:CAMP|camp)(?![A-Za-z0-9_])','cAMP'),
    (r'(?<![A-Za-z0-9_])(?:CGMP|cgmp)(?![A-Za-z0-9_])','cGMP'),
)


def term_pair(edit,context):
    if edit.get('kind')!='术语' or store_guard(edit):return None
    a,b=edit['before'],edit['after']
    if a==b or len(a)>200 or re.search(r'[^\u4e00-\u9fffA-Za-z ，。、]',a+b):return None
    for pattern,to in _SPELLINGS:
        match=re.search(pattern,a)
        if not match or re.sub(pattern,to,a)!=b:continue
        if to=='actin' and not re.search(r'肌动蛋白|微丝|filament|结合位点',context,re.I):continue
        if to=='actin' and re.search(r'[A-Za-z0-9_]acting|acting[A-Za-z0-9_]',context,re.I):continue
        if to=='actin' and re.search(r'acting\s+(?:as|on|like|through|to)\b',context,re.I):continue
        if to in ('cAMP','cGMP') and not re.search(r'环|浓度|第二信使|腺苷|鸟苷|催化|GTP|ATP',context):continue
        if to=='基序' and not re.search(r'结合|结构域|识别|蛋白',context):continue
        return match[0],to
    return None


def contains_term(text,term):
    if term.isascii():
        return bool(re.search(r'(?<![A-Za-z0-9_])'+re.escape(term)+r'(?![A-Za-z0-9_])',text))
    return term in text


def term_quotes(quotes,refs,term):
    # The provider may quote just "actin" from "interacting". A literal
    # substring alone is insufficient for Latin tokens, even on a real page.
    def matches(q):
        if not contains_term(q['quote'],term):return False
        if not term.isascii():return True
        text=refs[q['sourceId']]['text']
        for hit in re.finditer(re.escape(q['quote']),text):
            for word in re.finditer(re.escape(term),q['quote']):
                start=hit.start()+word.start()
                if contains_term(text[max(0,start-1):start+len(term)+1],term):return True
        return False
    return [q for q in quotes if matches(q)]


def share_key(span,edit):
    """A specific occurrence, not a paragraph-wide keyword match."""
    base=span.get('baseText',span['text'])
    if span.get('flagged') or not anchored(base,edit) or edit.get('kind')!='术语':return None
    start,end=edit['start'],edit['end']
    context=base[max(0,start-32):end+32]
    pair=term_pair(edit,context)
    if not pair:return None
    old,new=pair
    if new=='肌动蛋白' and not re.search(r'微丝|肌动蛋白|机动蛋白(?:单体|丝)|actin\b',context,re.I):return None
    if new=='actin':
        if not re.search(r'肌动蛋白|微丝|filament|结合位点',context,re.I):return None
        if re.search(r'\bacting\s+(?!filament\b)[a-z]',context,re.I):return None
    if new=='细胞外基质' and not re.search(r'分泌|胶原|黏附|粘附|纤维|基底膜',context):return None
    if new=='细胞质膜' and not re.search(r'受体|信号|相邻细胞|膜蛋白',context):return None
    return old.casefold(),new


def unique_votes(proposed):
    votes={}
    for v in proposed.get('edits',[]) if isinstance(proposed.get('edits'),list) else []:
        if not isinstance(v,dict) or not isinstance(v.get('editId'),str):continue
        key=v['editId']
        votes[key]={} if key in votes else v
    return votes


def lesson_quotes(targets,votes,refs):
    """Index original citations once per job, never propagate borrowed ones."""
    pool={}
    for sid,span in targets.items():
        for edit in span['edits']:
            v=votes[sid].get(edit['id'],{})
            if v.get('modelDecision',v.get('decision'))!='accept':continue
            key=share_key(span,edit)
            if not key:continue
            own=term_quotes(valid_quotes(v,refs),refs,key[1])
            if not any(q['sourceId'] in edit.get('sourceIds',[]) for q in own):continue
            for q in own:
                if not refs[q['sourceId']].get('materialId'):continue
                pool.setdefault(key,[]).append(dict(q,borrowedFrom=edit['id'],sourceSegment=sid,sourcePage=span.get('page','')))
    return pool


def verified_term(edit,span,quotes,refs,memory,pool=None):
    pair=term_pair(edit,span['text'])
    if not pair:return []
    old,new=pair
    # A competing spelling in the course materials or manual memory requires
    # human judgement. Ordinary uses of 突出 outside neural terms are unrelated.
    competing=[old] if new!='突触' else re.findall(r'突出(?:前细胞|后细胞|信号传递|前膜|后膜|间隙)',edit['before'])
    if any(contains_term(r['text'],word) for word in competing for r in refs.values()):return []
    learned=False
    for m in memory:
        if m['before'] in (old,edit['before']):
            if (m['before'],m['after']) not in (pair,(edit['before'],edit['after'])):return []
            learned=True
    valid=term_quotes(quotes,refs,new)
    sources=edit.get('sourceIds',[])
    direct=any(q['sourceId'] in sources for q in valid)
    independent={refs[q['sourceId']].get('materialId') for q in valid}-{None,''}
    if direct and (learned or len(independent)>=2):
        return valid if covers_context(edit,new,valid) else []
    if not pool:return []
    key=share_key(span,edit)
    if not key or key not in pool:return []
    # Even if a different page supplied the quote, the first-round source
    # for THIS occurrence must itself contain the exact corrected spelling.
    exact=any(k in refs and contains_term(refs[k]['text'],new) for k in sources)
    if not exact:
        # A Chinese-only first-round page cannot establish the English name
        # on its own. Require a literal bilingual definition from the same
        # lesson, plus an independent quote at this occurrence.
        if new!='actin' or not valid or not any(k in refs and '肌动蛋白' in refs[k]['text'] for k in sources):return []
        bilingual=[q for q in pool[key] if re.search(r'肌动蛋白\s*[（(]\s*actin\s*[）)]',q['quote'])]
        for q in bilingual:
            if q['sourceSegment']==span['id'] and q['borrowedFrom']==edit['id']:continue
            if independent-{refs[q['sourceId']]['materialId']}:return valid+[q]
        return []
    if not covers_context(edit,new,valid):return []
    for q in pool[key]:
        if q['sourceSegment']==span['id'] and q['borrowedFrom']==edit['id']:continue
        material=refs[q['sourceId']]['materialId']
        if material in independent and (direct or q['sourceId'] not in sources):continue
        valid.append(q)
        independent.add(material)
        direct=direct or q['sourceId'] in sources
        if len(independent)>=2:break
    if len(independent)<2 or not any('borrowedFrom' in q for q in valid):return []
    return valid


def covers_context(edit,new,valid):
    if new=='突触':
        for suffix in re.findall(r'突出(前|后|信号传递|间隙)',edit['before']):
            if not any(new+suffix in q['quote'] for q in valid):return False
    return True


def valid_quotes(vote,refs):
    quotes=vote.get('evidence')
    if not isinstance(quotes,list):return []
    return [q for q in quotes if isinstance(q,dict) and 'borrowedFrom' not in q and isinstance(q.get('sourceId'),str)
            and q['sourceId'] in refs and isinstance(q.get('quote'),str) and 2<=len(q['quote'])<=500
            and q['quote'] in refs[q['sourceId']]['text']]


def independent_speech(edit):
    if edit['kind']!='文字' or edit.get('evidenceNotice'):return False
    a,b=edit['before'],edit['after']
    if not b or len(a)<=len(b) or re.search(r'[^\u4e00-\u9fff，。 、]|呃逆|没有|禁止|避免',a+b):return False
    # Keep every other character, including punctuation. No removal of
    # isolated words: require an immediate restart or a delimited hesitation.
    if re.sub(r'(?<=，)呃，(?=[\u4e00-\u9fff])','',a)==b:return True
    if re.sub(r'([最这那就]) *呃，? *\1',r'\1',a)==b:return True
    return _repeat(a,b) and not re.search('各个|人人|常常|往往|反复|先后',a)


def confirmed_spelling(span,edit,quotes,refs,memory):
    start=span.get('currentStart')
    if (len(span['edits'])!=1 or span.get('flagged') or type(start)!=int or start<0
            or span['text'][start:start+len(edit['before'])]!=edit['before']
            or edit.get('separateReview') or edit.get('suggestedAfter') or store_guard(edit)
            or re.search(r'[非否\d零一二三四五六七八九十百千万两%±=+−]',edit['before']+edit['after'])):
        return []
    return local_review.independent_spelling(span,edit,quotes,refs,memory)


def target_key(span):
    return (span['id'],span['version'],tuple(e['id'] for e in span['edits']),
            tuple(a['job_id'] for a in span.get('audio',[])),span.get('previous'),span.get('following'))


def reviewed_targets(store,snap):
    # A different button is not new evidence. Do not bill twice for the
    # same pending edits, including completed drafts not yet adopted.
    seen=set()
    for row in store.rows("""SELECT snapshot FROM cloud_jobs WHERE material_id=? AND action='proofread'
            AND status IN ('running','completed') AND json_extract(snapshot,'$.assistParent')=?
            AND json_extract(snapshot,'$.assistLocal') IS NOT 1""",(snap['materialId'],snap['assistParent'])):
        prior=json.loads(row['snapshot'])
        seen.update(target_key(t) for t in prior['assistTargets'])
    return seen


def paid_targets(snap,independent,seen=()):
    """Upper bound only: local quotations are never a provider vote or saved evidence."""
    refs=allowed_refs(snap)
    memory=snap.get('termMemory',[])
    free=dict(snap,assistLocal=True,localRules=3,speechOnly=False)
    def possible(span,e):
        if (e.get('localSeedSources') or e.get('separateReview') or e.get('suggestedAfter')
                or not anchored(span.get('baseText',span['text']),e)
                or local_decision(free,span,e,refs)[0]!='manual'):return False
        if not independent and e['kind']!='术语':return False
        if independent and (store_guard(e) or re.search(r'[非否\d零一二三四五六七八九十百千万两%±=+−]',e['before']+e['after'])):return False
        if independent and independent_speech(e) and not e.get('evidenceNotice'):return True
        pair=local_review.independent_pair(e) or term_pair(e,span['text'])
        if not pair:return False
        # Use actual, permitted passages to determine whether the evidence
        # threshold is even reachable, before requesting a paid opinion.
        quotes=[]
        for sid,ref in refs.items():
            hit=re.search(local_review._pattern(pair[1]),ref['text'])
            if hit:quotes.append(dict(sourceId=sid,quote=ref['text'][max(0,hit.start()-45):hit.end()+45]))
        if confirmed_spelling(span,e,quotes,refs,memory):return True
        if independent:
            key=share_key(span,e)
            current=dict(e,start=span['currentStart'],end=span['currentStart']+len(e['before']))
            if not key or key!=share_key(dict(span,baseText=span['text']),current):return False
        return bool(verified_term(e,span,quotes,refs,memory))
    return [t for t in snap['assistTargets'] if not t.get('flagged') and t['edits']
            and (not seen or target_key(t) not in seen)
            and (not independent or (len(t['edits'])==1 and 'currentStart' in t))
            and all(possible(t,e) for e in t['edits'])]


def independent_decision(span,edit,vote,refs,memory):
    """A second transcription guess is evidence, not permission to rewrite."""
    answer=vote.get('independentText')
    manual='manual'
    if not isinstance(answer,str) or not answer.strip() or answer.strip().lower()=='null' or len(answer)>200:
        return manual,'独立复核没有给出唯一明确的文字',[]
    quotes=valid_quotes(vote,refs)
    candidate=edit.get('suggestedAfter') or edit['after']
    if answer!=candidate:
        return manual,'独立复核倾向保留原文' if answer==edit['before'] else '两轮写法不同，请对照原句或回听',quotes
    start=span.get('currentStart')
    if (len(span['edits'])!=1 or span.get('flagged') or type(start)!=int or start<0
        or span['text'][start:start+len(edit['before'])]!=edit['before']
        or answer!=edit['after'] or answer==edit['before']
        or edit['kind'] in ('待确认','符号公式') or edit.get('separateReview')
        or store_guard(edit) or re.search(r'[非否\d零一二三四五六七八九十百千万两%±=+−]',edit['before']+answer)):
        return manual,'两轮文字一致，仍需人工核对',quotes
    if vote.get('decision')!='accept':
        return manual,'两轮文字一致，但依据不足以自动确认',quotes
    if mechanical(edit) or local_review.speech(span,edit) or independent_speech(edit):
        return 'accept','两轮逐字一致，仅处理可核验的口语重复、停顿或空格',[]
    current=dict(edit,start=start,end=start+len(edit['before']))
    key=share_key(span,edit)
    if key and key==share_key(dict(span,baseText=span['text']),current):
        verified=verified_term(edit,span,quotes,refs,memory)
        if verified:return 'accept','独立写法一致，已核对原引文及另一份资料或人工术语记忆',verified
    # For a new spelling, require two literal citations in the actual reply,
    # not merely two pages retrieved elsewhere in the job.
    verified=local_review.independent_spelling(span,edit,quotes,refs,memory)
    if verified:return 'accept','两轮逐字一致，已核对本句语境及两份不同资料中的完整术语',verified
    return manual,'两轮文字一致，但依据不足以自动确认',quotes


def assess(snap,result):
    """Treat provider confidence as an input, never as permission to confirm."""
    if not isinstance(result,dict) or not isinstance(result.get('decisions'),list):raise ValueError('复核结果结构无效')
    targets={s['id']:s for s in snap['assistTargets']};supplied={}
    for d in result['decisions']:
        if not isinstance(d,dict) or d.get('segmentId') not in targets or d['segmentId'] in supplied:raise ValueError('复核段落重复或无效')
        supplied[d['segmentId']]=d
    refs=allowed_refs(snap)
    local=bool(snap.get('assistLocal') or result.get('local'))
    votes={sid:unique_votes(supplied.get(sid,{})) for sid in targets}
    independent=snap.get('independentReview')==1
    pool=lesson_quotes(targets,votes,refs) if not local and not independent and snap.get('assistRules') in (3,4) else {}
    output=[]
    for sid,span in targets.items():
        decisions=votes[sid]
        edits=[]
        for original in span['edits']:
            edit=copy.deepcopy(original);vote=decisions.get(edit['id'],{})
            outcome='manual';why='两轮意见或证据不足，保留人工核对'
            # Only the displayed decision authorizes adoption. Original votes
            # are audit data; never reconstruct a missing vote from a reason.
            raw=vote.get('modelDecision') if 'modelReason' in vote else vote.get('decision')
            if local or raw not in ('accept','keep','manual'):raw=None
            quotes=valid_quotes(vote,refs)
            if not anchored(span.get('baseText',span['text']),edit):why='本轮文字与原建议锚点不一致，保留原文'
            elif edit.get('localSeedSources'):why='本地资料提示：“总和”可能是“种核”，请人工核对，不自动替换'
            elif independent:
                outcome,why,proof=independent_decision(span,edit,vote,refs,snap.get('termMemory',[]))
                vote=dict(vote,evidence=proof)
            elif snap.get('assistLocal') and snap.get('localRules') in (2,3):
                proposed,reason,proof=local_decision(snap,span,edit,refs)
                if proposed==vote.get('decision') and proposed!='manual':
                    outcome,why=proposed,reason
                    vote=dict(vote,evidence=proof)
            elif vote.get('decision')=='accept' and mechanical(edit):outcome='accept';why='仅处理空格、断句、口语重复或填充词'
            elif not local and vote.get('decision')=='accept' and edit['kind']=='术语':
                valid=verified_term(edit,span,quotes,refs,snap.get('termMemory',[]),pool)
                if not valid and snap.get('assistRules')==4 and 'currentStart' in span:
                    valid=confirmed_spelling(span,edit,quotes,refs,snap.get('termMemory',[]))
                if valid:
                    outcome='accept';why='两轮一致，已核实引文及人工术语记忆或两份独立资料'
                    shared=[q for q in valid if 'borrowedFrom' in q]
                    if shared:
                        pages='、'.join(dict.fromkeys(q['sourcePage'] for q in shared if q['sourcePage']))
                        why='本处两轮一致，已核对上下文和两份独立资料；复用本课'+pages+'的同术语引文'
                    vote=dict(vote,evidence=valid)
            elif not local and vote.get('decision')=='keep':
                reason=edit.get('reason','')
                style=any(x in reason for x in ('文字风格','标点风格'))
                cited='无需改动' in reason and any(q['sourceId'] in edit.get('sourceIds',[]) and edit['before'] in q['quote'] for q in quotes)
                if edit['kind']=='待确认' and edit['before']==edit['after'] and (style or cited) and not store_guard(edit) and not re.search(r'[0-9０-９]',edit['before']) and not any(x in reason for x in ('无法','未完整','没有准确引用','未通过','疑','识别错误','机制','数值','不一致','回听')):
                    outcome='keep';why='第二轮确认仅涉及表达风格或已核实原词，原文保持不变'
            edits.append(dict(before=edit['before'],after=edit['after'],editId=edit['id'],decision=outcome,reason=why,modelDecision=raw,modelReason=str(vote.get('modelReason',vote.get('reason','')))[:600],evidence=vote.get('evidence',[]) if isinstance(vote.get('evidence',[]),list) else []))
            if independent:
                answer=vote.get('independentText')
                edits[-1].update(firstProposal=edit.get('suggestedAfter') or edit['after'],
                                 independentText=answer if isinstance(answer,str) and len(answer)<=200 else None)
        output.append(dict(segmentId=sid,page=span.get("page",""),text=span["text"],edits=edits,confirm=not span.get("flagged") and bool(edits) and all(e['decision']!='manual' for e in edits)))
    counts=dict(accepted=sum(e['decision']=='accept' for d in output for e in d['edits']),kept=sum(e['decision']=='keep' for d in output for e in d['edits']),manual=sum(e['decision']=='manual' for d in output for e in d['edits']),confirmed=sum(d['confirm'] for d in output))
    return dict(decisions=output,counts=counts)


def store_guard(edit):
    try:from . import pipeline_store
    except ImportError:import pipeline_store
    return pipeline_store.protected_math_change(edit['before'],edit['after']) or any(x in edit['before']+edit['after'] for x in ('不','无','未','抑制','兴奋','增加','减少','升高','降低','促进','阻断','正比','反比'))


def apply(store,item,snap,result):
    """Merge approved decisions into the current edition. Never reset all spans."""
    check(store,snap)
    data=current_review(store,snap['materialId']);plan=assess(snap,result);parent=data['jobId']
    spans={s['segmentId']:s for s in data['segments']};before=[];after=[]
    for decision in plan['decisions']:
        sid=decision['segmentId'];span=spans[sid];current=store.exists('segments',sid)
        if current['reviewed'] or span['stale']:raise ValueError('该段已人工处理，请重新预览')
        changes={e['editId']:e for e in decision['edits'] if e['decision']!='manual'}
        if not changes:continue
        mode=store.db.execute('SELECT mode FROM segment_review_mode WHERE segment_id=?',(sid,)).fetchone()
        before.append(dict(segment=current,mode=mode['mode'] if mode else None,edits=store.rows('SELECT id,detail,state FROM proofread_edits WHERE job_id=? AND segment_id=?',(parent,sid))))
        for edit in span['edits']:
            change=changes.get(edit['id'])
            if not change:continue
            edit['state']='accepted' if change['decision']=='accept' else 'ignored'
            detail={k:v for k,v in edit.items() if k not in {'id','state'}}
            detail['assisted']=True
            store.db.execute('UPDATE proofread_edits SET state=?,detail=? WHERE id=?',(edit['state'],json.dumps(detail,ensure_ascii=False),edit['id']))
        confirm=decision['confirm'] and not any(e['state'] in {'pending','flagged'} for e in span['edits'])
        store.review_store.write_review_spans(store,parent,snap['materialId'],{sid:span},confirm=confirm)
        if confirm:store.db.execute("INSERT OR REPLACE INTO segment_review_mode VALUES(?,'automatic')",(sid,))
        after.append(dict(mode='automatic' if confirm else (mode['mode'] if mode else None),segment=store.exists('segments',sid),edits=store.rows('SELECT id,detail,state FROM proofread_edits WHERE job_id=? AND segment_id=?',(parent,sid))))
    if before:store.db.execute('INSERT INTO review_assist_runs VALUES(?,?,?,?,?,0)',(item['id'],snap['materialId'],parent,json.dumps(before,ensure_ascii=False),json.dumps(after,ensure_ascii=False)))
    # This job is an auditable decision run, not a replacement proofreading
    # edition. listing() must continue using the original adopted review.
    store.db.execute('UPDATE cloud_jobs SET adopted=1 WHERE id=?',(item['id'],))
    update_status(store,snap['materialId'])
    return plan


def update_status(store,mid):
    pending=store.db.execute('SELECT 1 FROM segments WHERE material_id=? AND active=1 AND reviewed=0',(mid,)).fetchone()
    store.db.execute('UPDATE materials SET status=? WHERE id=?',('review' if pending else 'confirmed',mid))
    if pending:store.db.execute("UPDATE material_pipeline SET state='awaiting_review' WHERE material_id=? AND state IN ('ready','queued_organize')",(mid,))
    store.pipeline_store.after_review(store,mid)


def undo(store,run_id):
    row=store.db.execute('SELECT * FROM review_assist_runs WHERE job_id=? AND undone=0',(run_id,)).fetchone()
    if not row:raise ValueError('没有可撤销的复核操作')
    if current_review(store,row['material_id'])['jobId']!=row['parent_id']:raise ValueError('已采用新的校对版本，不能覆盖后续工作')
    before,after=json.loads(row['before_data']),json.loads(row['after_data'])
    for entry in after:
        sid=entry['segment']['id'];current=store.exists('segments',sid)
        edits=store.rows('SELECT id,detail,state FROM proofread_edits WHERE job_id=? AND segment_id=?',(row['parent_id'],sid))
        mode=store.db.execute('SELECT mode FROM segment_review_mode WHERE segment_id=?',(sid,)).fetchone()
        if (mode['mode'] if mode else None)!=entry.get('mode'):raise ValueError('复核后已有人工确认，请保留当前结果')
        if any(current[k]!=entry['segment'][k] for k in ('text','version','reviewed','active')) or edits!=entry['edits']:raise ValueError('复核后已有人工修改，请保留当前结果')
    with store.db:
        for entry in before:
            s=entry['segment'];cur=store.exists('segments',s['id']);version=cur['version']+1
            store.db.execute('UPDATE segments SET text=?,reviewed=?,version=? WHERE id=?',(s['text'],s['reviewed'],version,s['id']))
            store.db.execute('UPDATE proofread_reviews SET version=? WHERE job_id=? AND segment_id=?',(version,row['parent_id'],s['id']))
            for e in entry['edits']:store.db.execute('UPDATE proofread_edits SET detail=?,state=? WHERE id=?',(e['detail'],e['state'],e['id']))
            store.db.execute('DELETE FROM segment_review_mode WHERE segment_id=?',(s['id'],))
            if entry['mode'] is not None:store.db.execute('INSERT INTO segment_review_mode VALUES(?,?)',(s['id'],entry['mode']))
        store.review_store.invalidate(store,[e['segment']['id'] for e in before])
        store.db.execute('UPDATE review_assist_runs SET undone=1 WHERE job_id=?',(run_id,))
        update_status(store,row['material_id'])
    return current_review(store,row['material_id'])


def comparison(store,mid,parent):
    """Read-only annotations for pending edits, never new adoption authority."""
    store.exists('materials',mid)
    row=store.db.execute("""SELECT j.snapshot,j.result FROM cloud_jobs j
        LEFT JOIN review_assist_runs r ON r.job_id=j.id
        WHERE j.material_id=? AND j.action='proofread' AND j.adopted=1
        AND j.status='completed' AND COALESCE(r.undone,0)=0
        AND json_extract(j.snapshot,'$.independentReview')=1
        AND json_extract(j.snapshot,'$.assistParent')=? ORDER BY j.rowid DESC LIMIT 1""",(mid,parent)).fetchone()
    if not row:return {}
    targets={t['id']:t for t in json.loads(row['snapshot'])['assistTargets']}
    current={r['id']:r for r in store.rows("""SELECT s.id,s.version,s.text,e.id AS edit_id
        FROM segments s JOIN proofread_edits e ON e.segment_id=s.id
        WHERE s.material_id=? AND s.active AND NOT s.reviewed AND e.job_id=? AND e.state='pending'""",(mid,parent))}
    answers={}
    for d in json.loads(row['result'])['decisions']:
        t=targets.get(d['segmentId']);s=current.get(d['segmentId'])
        if not s or not t or s['version']!=t['version'] or s['text']!=t['text']:continue
        for e in d['edits']:
            if e['decision']=='manual' and e['editId']==s['edit_id']:
                answers[e['editId']]=dict(answer=e.get('independentText'),reason=e.get('modelReason') or e['reason'])
    return answers


def dispatch(store,method,p):
    if method=='review.assist_comparison':return comparison(store,p['materialId'],p['jobId'])
    if method in ('review.assist_preview','review.assist_local'):
        snap=store.cloud_store.snapshot(store,dict(action='proofread',materialId=p['materialId'],assist=True))
        # Local checks may search beyond the old provider's excerpts, but
        # never outside the original selection of permitted, unchanged pages.
        snap['referenceEvidence']=selected_pages(store,snap)
        snap.update(assistLocal=True,localRules=3)
        if p.get('speechOnly') is True:snap['speechOnly']=True
        votes=local_plan(snap)
        preview=assess(snap,votes)
        token=signature([snap,preview])
        if method=='review.assist_preview':
            seen=reviewed_targets(store,snap)
            paid={name:len(paid_targets(snap,independent,seen)) for name,independent in [('independent',True),('second',False)]}
            return dict(**preview,paid=paid,memory=[dict(before=t['before'],after=t['after']) for t in snap['termMemory']],signature=token)
        if token!=p.get('signature'):raise ValueError('资料或建议已变化，请重新预览')
        q=store.cloud_store.dispatch(store,'cloud.quote',dict(snapshot=snap,model='local-review-rules',reserved=0))
        store.cloud_store.dispatch(store,'cloud.claim',dict(id=q['id']))
        store.cloud_store.dispatch(store,'cloud.finish',dict(id=q['id'],result=votes,cost=0,usage={}))
        store.cloud_store.adopt(store,q['id'])
        return dict(jobId=q['id'],counts=preview['counts'])
    if method=='review.assist_undo':return undo(store,p['jobId'])
    if method=='review.assist_history':
        store.exists('materials',p['materialId'])
        return store.rows('SELECT job_id,undone FROM review_assist_runs WHERE material_id=? ORDER BY rowid DESC LIMIT 10',(p['materialId'],))
    raise ValueError('不支持的复核操作')
