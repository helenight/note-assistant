"""Reuse complete source-analysis receipts, never a prior note draft or bill."""
import json,math

def source_prefix(store,snapshot,model):
    plan=snapshot.get('notesPlan') or {}
    if plan.get('workflow')!='grounded_cards_v2' or plan.get('policyVersion',0)<3 or not snapshot.get('notesTaskId'):return []
    # These fields define every request in the outline / grounding prefix.
    fields=('batches','modelEvidence','recording','aliases','groundingBatchSize','thinkingBudget')
    candidates=store.db.execute("SELECT * FROM cloud_jobs WHERE target=? AND action='notes' AND model=? ORDER BY created DESC,rowid DESC",(snapshot['target'],model)).fetchall()
    # A later review-only attempt must not hide an identical completed source
    # prefix. Match the exact inputs, never the former candidate note body.
    for previous in candidates:
        retained=_matching_prefix(store,snapshot,plan,previous,fields)
        if retained:return retained
    return []


def _matching_prefix(store,snapshot,plan,previous,fields):
    old=json.loads(previous['snapshot']);old_plan=old.get('notesPlan') or {}
    if old_plan.get('policyVersion',0)<3 or any(old_plan.get(k)!=plan.get(k) for k in fields):return []
    if old_plan.get('sourceReceiptVersion',1)!=plan.get('sourceReceiptVersion',1):return []
    task_id=old.get('notesTaskId');first=store.db.execute("SELECT response FROM notes_receipts WHERE task_id=? AND stage=1 AND state='received'",(task_id,)).fetchone()
    if not first:return []
    try:
        value=json.loads(first['response']);choice=value['choices'][0]
        if choice.get('finish_reason')!='stop':return []
        topics=json.loads(choice['message']['content'])['topics']
        valid_ids={e['id'] for e in plan['modelEvidence'] if e.get('role')=='lecture'}
        # A malformed outline may normalize to a different number of groups.
        if not isinstance(topics,list) or not 1<=len(topics)<=40:return []
        titles=set()
        for t in topics:
            if not isinstance(t.get('title'),str) or not t['title'].strip() or t['title'] in titles or not any(s in valid_ids for s in t.get('lectureSourceIds',[])) or not any(isinstance(d,str) and d.strip() for d in t.get('allowedDetails',[])):return []
            titles.add(t['title'])
        maximum=1+math.ceil(len(topics)/plan['groundingBatchSize'])
        if old_plan.get('stageBudgets',[])[:maximum]!=plan.get('stageBudgets',[])[:maximum]:return []
    except (KeyError,ValueError,TypeError,ZeroDivisionError):return []
    retained=[]
    for stage in range(1,maximum+1):
        row=store.db.execute("SELECT response FROM notes_receipts WHERE task_id=? AND stage=? AND state='received'",(task_id,stage)).fetchone()
        if not row:break
        try:
            response=json.loads(row['response']);choice=response['choices'][0]
            if choice.get('finish_reason')!='stop':break
            content=json.loads(choice['message']['content'])
            if not isinstance(content.get('topics'),list):break
        except (KeyError,ValueError,TypeError):break
        response['_reusedFromJobId']=previous['id']
        retained.append((stage,response))
    return retained
