"""Score saved pilot outputs offline, without submitting or adopting anything."""
import argparse
import json
from collections import Counter, defaultdict
from pathlib import Path

if __package__:
    from .review_history import assist,load_lesson,read_only,recheck_terms,rendered,term_coverage
else:
    from review_history import assist,load_lesson,read_only,recheck_terms,rendered,term_coverage


def can_reconstruct(source, gold, edits):
    """Match gold by choosing zero or more non-overlapping, anchored edits.

    A path never applies overlapping alternatives or invents a third spelling.
    This is an oracle coverage metric, NOT an automatic confirmation decision.
    """
    options=defaultdict(set)
    for edit in edits:
        if not assist.anchored(source,edit):
            raise ValueError('候选锚点与历史原文不符')
        for key in ('after','suggestedAfter'):
            word=edit.get(key)
            if isinstance(word,str) and word!=edit['before']:
                options[edit['start']].add((edit['end'],word))
    offsets=defaultdict(set)
    offsets[0].add(0)
    for i,char in enumerate(source):
        for offset in offsets[i]:
            if gold.startswith(char,offset):
                offsets[i+1].add(offset+1)
            for end,word in options[i]:
                if gold.startswith(word,offset):
                    offsets[end].add(offset+len(word))
    return len(gold) in offsets[len(source)]


def all_edits(source,edits):
    last=0
    ordered=sorted(edits,key=lambda e:e['start'])
    for e in ordered:
        if not assist.anchored(source,e) or e['start']<last:
            raise ValueError('单轮建议重叠或锚点失效')
        last=e['end']
    return rendered(source,[dict(e,state='accepted') for e in ordered])


def score(parent,snap,spans,gold,run,refresh=False):
    if (run['parent']!=parent or run['status']!='completed' or run['usage']['incompleteCount']
            or len(run['segments'])!=run['sourceCount'] or len(run['raw'])!=run['sourceCount']):
        raise ValueError('版本不符或试验未完成，不能把缺答算作正确')
    indexed={s['page']:s for s in spans}
    if len(indexed)!=len(spans):raise ValueError('时间标签不唯一')
    if refresh:
        updated,_,_=recheck_terms(snap,spans)
        indexed={s['page']:s for s in updated}
    totals=defaultdict(Counter)
    rows=defaultdict(list)
    seen=set()
    for i,(raw,final) in enumerate(zip(run['raw'],run['segments'],strict=True)):
        page=final['page']
        if page in seen or raw['page']!=page or raw['segmentId']!=final['segmentId'] or final['segmentId']!='s'+str(i):
            raise ValueError('重复或错位的样本')
        seen.add(page)
        s=indexed[page]
        source=s['text']
        truth=gold[s['id']]
        old=s['edits']
        new=final['edits']
        group='原文无需改' if source==truth else '旧建议可还原' if can_reconstruct(source,truth,old) else '旧建议不足'
        values=dict(old=old,model=raw['edits'],final=new)
        counts={}
        for label,edits in values.items():
            rows[label].append(dict(s,edits=edits))
            counts[label+'_edits']=len(edits)
            counts[label+'_exact']=int(all_edits(source,edits)==truth)
            counts[label+'_possible']=int(can_reconstruct(source,truth,edits))
        counts['combined_possible']=int(can_reconstruct(source,truth,old+new))
        counts['n']=1
        for label in (group,'全部'):
            totals[label].update(counts)
        print(page,group,'整段可还原（旧/模型/处理后/合并）',
              *(counts[k+'_possible'] for k in ('old','model','final','combined')))
    for label,stats in totals.items():print(label,dict(stats))
    for old,new in [('机动蛋白','肌动蛋白'),('acting','actin'),('总和','种核')]:
        print(old,'→',new,{key:term_coverage(value,old,new) for key,value in rows.items()})
    return totals


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source',type=Path)
    parser.add_argument('pilot',type=Path)
    parser.add_argument('--refresh',action='store_true',help='先按当前版本重新做免费的本地术语处理')
    args=parser.parse_args()
    with read_only(args.source) as db:
        lesson=load_lesson(db,'细胞骨架')
    score(*lesson,json.loads(args.pilot.read_text(encoding='utf-8')),args.refresh)
