"""Offline historical proofreading benchmark. No Store, migrations or provider calls."""
import argparse
import difflib
import json
import re
import sqlite3
import subprocess
import sys
from collections import Counter
from contextlib import closing
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from worker import review_assist as assist
from worker.review_store import automatic_state, rendered


def read_only(path):
    db = sqlite3.connect(path.resolve().as_uri() + '?mode=ro', uri=True)
    db.row_factory = sqlite3.Row
    db.execute('PRAGMA query_only=ON')
    db.execute('BEGIN')
    return closing(db)


def load_lesson(db, title):
    rows = db.execute("""SELECT j.id,j.material_id,j.snapshot,j.result FROM cloud_jobs j
        JOIN materials m ON j.material_id=m.id JOIN lessons l ON m.lesson_id=l.id
        WHERE l.title=? AND m.kind='audio' AND j.action='proofread' AND j.adopted
        AND json_extract(j.snapshot,'$.assistVersion') IS NULL ORDER BY j.created DESC""", (title,)).fetchall()
    if len({r['material_id'] for r in rows}) != 1:
        raise ValueError('缺少已采用的录音校对记录或同名课次不唯一')
    job = rows[0]
    snap, result = json.loads(job['snapshot']), json.loads(job['result'])
    originals = {s['id']: s for s in snap['materialSegments']}
    initial = {s['segmentId']: s['edits'] for s in result['segments']}
    if len(initial) != len(result['segments']) or set(initial) != set(originals):
        raise ValueError('初校返回不完整或段落重复')
    # Copy archived inputs and actual saved manual editions separately. Never use
    # mutable proofread_edits, final text or lesson-derived memory for predictions.
    gold = dict(db.execute("""SELECT s.id,s.text FROM segments s
        JOIN segment_review_mode m ON m.segment_id=s.id
        WHERE s.active AND s.reviewed AND m.mode='manual' AND s.material_id=?""", (job['material_id'],)))
    spans = []
    for sid, original in originals.items():
        if sid not in gold:
            continue
        text = original['text']
        edits = [dict(e,id=str(i),state='pending') for i,e in enumerate(initial[sid])]
        if any(not assist.anchored(text,e) for e in edits) or any(
                a['end'] > b['start'] for a,b in zip(edits,edits[1:])):
            raise ValueError('历史锚点失效或重叠')
        spans.append(dict(id=sid,text=text,baseText=text,page=original['page'],edits=edits,
                          flagged='〔?〕' in text or '待确认' in text))
    if not spans:
        raise ValueError('没有对应的人工确认稿')
    return job['id'], snap, spans, gold


def archived(db, parent, spans):
    jobs = db.execute("""SELECT snapshot,result FROM cloud_jobs WHERE action='proofread'
        AND status='completed' AND json_extract(snapshot,'$.assistVersion')=1
        AND json_extract(snapshot,'$.assistParent')=?
        AND json_extract(snapshot,'$.independentReview') IS NULL
        AND json_extract(snapshot,'$.assistLocal') IS NULL""", (parent,)).fetchall()
    if len(jobs) != 1:
        raise ValueError('旧版复核记录缺失或不唯一')
    snap, result = map(json.loads, jobs[0])
    if snap.get('termMemory'):
        raise ValueError('旧版复核使用了个人记忆，不纳入无记忆对比')
    targets = {s['id']:s for s in spans if s['edits']}
    if len(snap['assistTargets']) != len(targets) or {s['id'] for s in snap['assistTargets']} != targets.keys():
        raise ValueError('两次任务的段落范围不同')
    votes = {}
    for s in snap['assistTargets']:
        original = targets[s['id']]
        if s['text'] != original['text'] or s['baseText'] != original['baseText'] or len(s['edits']) != len(original['edits']):
            raise ValueError('旧版复核的段落版本不同')
        for e,old in zip(original['edits'], s['edits']):
            if any(e.get(k) != old.get(k) for k in ('start','end','before','after','suggestedAfter','kind','confidence','sourceIds')):
                raise ValueError('旧版复核的疑点不同')
    raw = []
    for d in result['decisions']:
        proposed = []
        for v in d['edits']:
            if 'modelDecision' not in v:
                raise ValueError('旧版未保存原始投票')
            proposed.append(dict(editId=v['editId'],decision=v['modelDecision'],reason=v.get('modelReason',''),
                                 evidence=[q for q in v.get('evidence',[]) if 'borrowedFrom' not in q]))
        raw.append(dict(segmentId=d['segmentId'],edits=proposed))
    plan = assist.assess(dict(snap,assistRules=3),dict(decisions=raw))
    for t,d in zip(snap['assistTargets'],plan['decisions']):
        votes[t['id']] = [(v['modelDecision'],v['decision']) for v in d['edits']]
    return votes


def possible(span, gold, include_hints=False):
    """All exact paths to the saved sentence, not fuzzy substring matching.

    At each (edit index, output offset), merge the feasible choices. A third
    spelling, edits outside the anchor or no unique attribution are not errors.
    """
    base = span['text']
    paths = {0: []}
    cursor = 0
    for e in span['edits']:
        next_paths = {}
        gap = base[cursor:e['start']]
        for offset, history in paths.items():
            options = [('keep', e['before']), ('accept', e['after'])]
            if include_hints and e.get('suggestedAfter'):
                options.append(('hint',e['suggestedAfter']))
            for name, word in options:
                if name == 'accept' and e['after'] == e['before']:
                    continue
                if not gold.startswith(gap+word, offset):
                    continue
                end = offset+len(gap)+len(word)
                choices = history + [{name}]
                if end in next_paths:
                    choices = [a|b for a,b in zip(choices,next_paths[end])]
                next_paths[end] = choices
        paths = next_paths
        cursor = e['end']
    suffix = base[cursor:]
    return paths.get(len(gold)-len(suffix)) if gold.endswith(suffix) else None


def recheck_terms(snap,spans):
    # Re-run only offline postprocessing on frozen suggestions. No new ASR
    # or LLM output, no user glossary, API configuration or saved answers.
    data = dict(action='proofread',materialSegments=snap['materialSegments'],evidence=[],
                referenceEvidence=snap.get('referenceEvidence',[]),
                referenceUsedIds=snap.get('referenceUsedIds',[]),
                segments=[dict(segmentId=s['id'],edits=s['edits']) for s in spans])
    js = """
    const snap=JSON.parse(require('node:fs').readFileSync(0,'utf8'));
    const {createCloud}=require('./desktop/cloud.cjs');
    const prepare=createCloud({readKey:async()=>'offline',fetchImpl:()=>{throw Error('Offline only')},
      request:async(method)=>{
        if(method==='cloud.snapshot')return snap;
        if(method==='cloud.list')return [];
        if(method==='cloud.quote')return {id:'offline'};
        if(method==='settings.get'||method==='cloud.budget')return {};
        throw Error('Unexpected request: '+method);
      }});
    prepare.prepare({action:'proofread'}).then(()=>{
    const segments=new Map(snap.segments.map(s=>[s.segmentId,s]));
    require('./desktop/term-review.cjs').reviewTerminology(snap,segments);
    process.stdout.write(JSON.stringify({segments:snap.segments,terms:snap.lessonTerms.map(t=>t.text),refs:snap.referenceUsedIds}));
    }).catch(e=>{console.error(e.message);process.exitCode=1});
    """
    proc=subprocess.run(['node','-e',js],input=json.dumps(data,ensure_ascii=False).encode('utf8'),
                        cwd=Path(__file__).resolve().parents[1],stdout=subprocess.PIPE,check=True,timeout=150)
    result=json.loads(proc.stdout)
    updated=[]
    for s,row in zip(spans,result['segments'],strict=True):
        edits=[dict(e,id=str(i)) for i,e in enumerate(row['edits'])]
        if row['segmentId']!=s['id'] or any(not assist.anchored(s['text'],e) for e in edits):
            raise ValueError('术语回测段落或锚点不一致')
        updated.append(dict(s,edits=edits))
    return updated,result['terms'],result['refs']


def term_coverage(spans,old,new):
    def matches(text,term):
        pat=r'(?<![a-z0-9_])'+term+r'(?![a-z0-9_])' if term.isascii() else term
        return list(re.finditer(pat,text,re.I))
    found=total=0
    for s in spans:
        text=s['text']
        occurrences=matches(text,old)
        total+=len(occurrences)
        if not occurrences:continue
        covered=set()
        for e in s['edits']:
            start,end=e['start'],e['end']
            affected={m.start() for m in occurrences if m.start()<end and m.end()>start}
            if not affected:continue
            after=e.get('suggestedAfter') or e['after']
            # Rebuild the sentence: a partial edit like 机动 → 肌动 also
            # corrects the entire word. Don't count pre-existing target words.
            changed=text[:start]+after+text[end:]
            paired=min(len(occurrences)-len(matches(changed,old)),len(matches(changed,new))-len(matches(text,new)))
            if paired>0:
                covered.update(sorted(affected)[:paired])
        found+=len(covered)
    return found,total


def compare_terms(snap,spans,gold):
    updated,terms,refs=recheck_terms(snap,spans)
    print('资料提取词条数',len(terms))
    for a,b in [('机动蛋白','肌动蛋白'),('acting','actin'),('总和','种核')]:
        pages={p['id'] for p in snap['referenceEvidence'] if b in p['text']}
        print(a,'→',b,'资料含目标词',b.lower() in {t.lower() for t in terms},
              '历史候选',term_coverage(spans,a,b),'重跑候选',term_coverage(updated,a,b),
              '相关页入选数',len(pages.intersection(snap.get('referenceUsedIds',[]))),'→',len(pages.intersection(refs)))
    def reachable(rows):
        return {s['id'] for s in rows if possible(s,gold[s['id']],True) is not None}
    before,after=map(reachable,(spans,updated))
    print('含待确认候选、可还原终稿的段数（全课）',len(before),'→',len(after))
    for label,ids in [('新增可还原',after-before),('不再可还原',before-after)]:
        print(label,[s['page'] for s in spans if s['id'] in ids])
    print('术语后处理前后建议数',sum(len(s['edits']) for s in spans),sum(len(s['edits']) for s in updated))
    local=[(s,p['本地单独']) for s,p in policies(snap,updated,{}) if 'manual' not in p['本地单独'] and not s['flagged']]
    print('重跑后仅本地可完成',len(local),'逐字一致',sum(rendered(s['text'],[
        dict(e,state='accepted' if v=='accept' else 'ignored') for e,v in zip(s['edits'],vs)
    ])==gold[s['id']] for s,vs in local))
    for s,t in zip(spans,updated):
        if s['id'] in before-after:
            print('需检查候选',s['page'],[(e['before'],e['after']) for e in t['edits']])


def policies(snap, spans, votes):
    targets = [s for s in spans if s['edits']]
    local = dict(assistTargets=targets, assistLocal=True, localRules=2, termMemory=[],
                 referenceEvidence=snap.get('referenceEvidence',[]))
    plan = assist.assess(local,assist.local_plan(local))
    sources = {r['id']:''.join(r['text'].split()).casefold()
               for r in snap.get('evidence',[])+snap.get('referenceEvidence',[])}
    for s,d in zip(targets,plan['decisions']):
        first = [dict(accepted='accept',ignored='keep',pending='manual')[automatic_state(e,sources)] for e in s['edits']]
        checks = [v['decision'] for v in d['edits']]
        def merge(a,b):
            return [x if x!='manual' else y for x,y in zip(a,b)]
        variants = {'初校自动规则':first, '本地单独':checks, '初校后补本地':merge(first,checks)}
        if votes:
            old = [decision for _,decision in votes[s['id']]]
            agreement = [v if v in ('accept','keep') and e['kind']!='待确认' and e['before']!=e['after']
                         else 'manual' for e,(v,_) in zip(s['edits'],votes[s['id']])]
            variants.update({'旧复核重判':old,'本地加旧复核':merge(checks,old),'仅凭旧复核票（对照）':agreement})
        yield s, variants


def differences(a,b):
    return '；'.join(f'{a[i:j]!r}→{b[k:l]!r}' for tag,i,j,k,l in
                    difflib.SequenceMatcher(None,a,b,autojunk=False).get_opcodes() if tag!='equal')


def score(snap,spans,gold,votes,verbose=False):
    totals = {}
    unresolved = Counter()
    candidates = sum(bool(s['edits']) for s in spans)
    print('人工稿',len(spans),'有建议',candidates,'建议数',sum(len(s['edits']) for s in spans),
          '人工改过的段落',sum(s['text']!=gold[s['id']] for s in spans))
    for s in spans:
        text = gold[s['id']]
        if not s['edits'] and s['text']!=text:
            print('初校无建议但终稿有改动',s['page'],differences(s['text'],text))
        if s['edits'] and possible(s,text) is None:
            unresolved['只接受或保留无法还原终稿']+=1
            if verbose: print('另有手改',s['page'],differences(s['text'],text))
    for s,variants in policies(snap,spans,votes):
        truth = gold[s['id']]
        path = possible(s,truth)
        for name,decisions in variants.items():
            c = totals.setdefault(name,Counter())
            if len(decisions)!=len(s['edits']):raise ValueError('复核条目数不匹配')
            for i,(e,v) in enumerate(zip(s['edits'],decisions)):
                if v!='accept':continue
                c['采用']+=1
                if path is None or len(path[i])!=1:c['无法归因']+=1
                elif v in path[i]:c['可归因且一致']+=1
                else:
                    c['与终稿冲突']+=1
                    if verbose:print('单项冲突',name,s['page'],e['before'],'→',e['after'])
            if 'manual' in decisions or s['flagged']:continue
            output=rendered(s['text'],[dict(e,state='accepted' if v=='accept' else 'ignored')
                                       for e,v in zip(s['edits'],decisions)])
            c['全部有结论']+=1
            if output==truth:c['整段一致']+=1
            else:
                c['整段不一致']+=1
                if verbose:print('段落差异',name,s['page'],differences(output,truth))
    print(dict(unresolved))
    for name,c in totals.items():print(name,dict(c))
    for term in ('机动蛋白','肌动蛋白','acting','actin','总和','种核'):
        pattern = re.compile(r'(?<![a-z0-9_])'+term+r'(?![a-z0-9_])' if term.isascii() else term,re.I)
        print(term,'初稿→终稿',sum(len(pattern.findall(s['text'])) for s in spans),
              sum(len(pattern.findall(gold[s['id']])) for s in spans))
    return totals


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source',type=Path)
    parser.add_argument('--pilot',type=Path)
    parser.add_argument('--lesson',default='细胞骨架')
    parser.add_argument('--verbose',action='store_true')
    parser.add_argument('--terms',action='store_true',help='重跑本地术语处理，需要 Node.js 和项目依赖')
    args=parser.parse_args()
    with read_only(args.source) as db:
        parent,snap,spans,gold=load_lesson(db,args.lesson)
    votes={}
    if args.pilot:
        with read_only(args.pilot) as db:votes=archived(db,parent,spans)
    score(snap,spans,gold,votes,args.verbose)
    if args.terms:compare_terms(snap,spans,gold)
