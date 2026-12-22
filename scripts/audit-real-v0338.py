"""Independent structural and targeted checks, never a generation input."""
import hashlib
import json
import re
import sqlite3
import sys
from pathlib import Path
root=Path(__file__).resolve().parents[1];sys.path.insert(0,str(root/'worker'))
from main import document_text
from note_finalizer import card_hash,safe_summary_quote
out=root/'output/real-lesson-v0337';audit=root/'verification/real-lesson-v0337'
lesson=json.loads((out/'lesson.json').read_text(encoding='utf8'));notes=json.loads((out/'notes-result.json').read_text(encoding='utf8'));snap=json.loads((audit/'generation-snapshot.json').read_text(encoding='utf8'))
cards=[dict(number=i+1,id=b['id'],title=b['title'],text=document_text(b['content']),sourceCount=len(b['sources']),links=b.get('links',[])) for i,b in enumerate(lesson['blocks'])]
(audit/'cards-for-review.txt').write_text('\n\n'.join(f"CARD {b['number']:02} {b['title']}\n{b['text']}" for b in cards),encoding='utf8')
frozen={s['id']:s for s in snap['evidence']};ids={b['id'] for b in cards}
summary_checks=[]
for card in notes['blocks']:
    item=next((s for s in notes['summary'] if s.get('cardKeys')==[card['key']]),None)
    payload=(item or {}).get('text','').removeprefix(card['title']+'：')
    notice=payload=='本卡片仍有未核实的资料疑点，原文保留，暂不提取确定结论。'
    summary_checks.append(dict(title=card['title'],exists=bool(item),hashMatches=bool(item and item.get('cardHash')==card_hash(card)),verbatim=bool(item and (notice or all(p in card['text'] for p in payload.split('\n\n')))),noFlaggedAssertions=bool(item and (notice or all(safe_summary_quote(card,p) for p in payload.split('\n\n')))),characters=len(item['text']) if item else 0,wholeCardFallback=payload==card['text'],doubtOnlyNotice=notice,untrackedDoubtInSummary=not notice and bool(re.search(r'资料疑点|待确认',payload))))
body='\n'.join(c['text'] for c in cards)
def matching(pattern):return[c['number'] for c in cards if re.search(pattern,c['text'],re.I)]
targets={
 'GLUT_axes':matching(r'横轴[\s\S]{0,150}纵轴|纵轴[\s\S]{0,150}横轴'),
 'GLUT1_and_GLUT2':[c['number'] for c in cards if all(term in c['text'] for term in ['GLUT1','GLUT2'])],
 'GLUT_saturation':matching(r'饱和|平台|V.?max'),
 'Notch_force':[c['number'] for c in cards if 'Notch' in c['text'] and re.search(r'机械|拉力|牵拉|应力',c['text'])],
 'Notch_gamma':[c['number'] for c in cards if 'Notch' in c['text'] and re.search(r'γ|伽马|gamma',c['text'])],
 'Notch_sites':[c['number'] for c in cards if 'S2' in c['text'] and 'S3' in c['text']],
 'microtubules':matching(r'微管|microtubule'),
 'AQP7_8':[c['number'] for c in cards if all(term in c['text'] for term in ['AQP7','AQP8','尿素','甘油'])],
 'mouse_example':[c['number'] for c in cards if '母鼠' in c['text'] and '乳鼠' in c['text']],
 'old_unsupported_myelin':matching(r'神经末梢.{0,8}髓鞘|髓鞘.{0,8}神经末梢'),
 'old_reference_expansions':matching(r'囊性纤维化|化疗|肿瘤细胞|P\s*=\s*K\s*D\s*/\s*t'),
 'check_simple_diffusion_flat_claim':matching(r'(?:Simple diffusion|简单扩散)[\s\S]{0,100}(?:基本不变|不随.{0,10}变化|完全水平)'),
}
location=json.loads((out/'run-location.json').read_text(encoding='utf8'))
db=sqlite3.connect(Path(location['library'],'courses.sqlite3').as_uri()+'?mode=ro',uri=True);modes=dict(db.execute('SELECT mode,COUNT(*) FROM segment_review_mode GROUP BY mode').fetchall())
for row in db.execute('SELECT stage,state,response FROM notes_receipts WHERE task_id=? ORDER BY stage',(snap['notesTaskId'],)):
    (audit/f'notes-stage-{row[0]}-raw.json').write_text(row[2] or '{}',encoding='utf8')
    response=json.loads(row[2] or '{}');content=(response.get('choices') or [{}])[0].get('message',{}).get('content','')
    (audit/f'notes-stage-{row[0]}-content.txt').write_text(content,encoding='utf8')
db.close()
checks=dict(cards=len(cards),summaryItems=len(notes['summary']),manualReviewCount=modes.get('manual',0),reviewModes=modes,
 classroomCards=sum(any(frozen.get(s['segmentId'],{}).get('role')=='lecture' for s in b['sources']) for b in lesson['blocks']),
 invalidSources=[s['segmentId'] for b in lesson['blocks'] for s in b['sources'] if s['segmentId'] not in frozen],
 links=sum(len(c['links']) for c in cards),missingLinkTargets=[l['targetId'] for c in cards for l in c['links'] if l['targetId'] not in ids],
 classroomCharacters=sum(len(s['text']) for s in frozen.values() if s['role']=='lecture'),
 inlineAILogs=sum(len(re.findall(r'\[待确认[：:]AI\s*建议',s['text'])) for s in frozen.values() if s['role']=='lecture'),
 recordingWitnesses=len(snap.get('recordingWitnesses',[])),summaryChecks=summary_checks,targetedChecks=targets,
 quality=notes.get('quality'),sourceQuoteMismatches=[q for b in notes['blocks'] for q in b.get('evidenceQuotes',[]) if q['quote'] not in frozen.get(q['sourceId'],{}).get('text','')],
 originalExportHashes={f.name:hashlib.sha256(f.read_bytes()).hexdigest() for f in out.glob('跨膜运输·应用自动生成原稿.*')},
 professionalVerification=notes.get('professionalVerification'),prewrittenVerificationPacket=bool(snap.get('verifiedDoubts')),priorNoteBodyInput=bool(snap.get('refinement')),
 verdict='Targeted presence checks are aids, not a semantic accuracy verdict; review full cards and original figures.')
(audit/'independent-checks.json').write_text(json.dumps(checks,ensure_ascii=False,indent=2),encoding='utf8')
from note_document import document
from main import render_html
(audit/'rendered-summaries.json').write_text(json.dumps([render_html(document(s['text'])) for s in notes['summary']],ensure_ascii=False),encoding='utf8')
print(json.dumps({k:v for k,v in checks.items() if k not in ['quality','summaryChecks','originalExportHashes']},ensure_ascii=False,indent=2))
