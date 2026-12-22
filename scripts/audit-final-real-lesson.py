"""Read the completed lesson and audit receipts without changing app data."""
import os
import json
import sqlite3
import hashlib
import re
from pathlib import Path

root = Path(__file__).resolve().parents[1]
out = root / 'output/real-lesson-20261015'
audit = root / 'verification/real-lesson-20261015'
notes = json.loads((out / 'notes-result.json').read_text(encoding='utf8'))
evidence = json.loads((audit / 'structural-evidence.json').read_text(encoding='utf8'))
location = json.loads((out / 'run-location.json').read_text(encoding='utf8'))
db = sqlite3.connect(Path(location['library'], 'courses.sqlite3').as_uri() + '?mode=ro', uri=True)
db.row_factory = sqlite3.Row
receipts = db.execute('SELECT * FROM notes_receipts ORDER BY stage').fetchall()
receipt_info = []
for row in receipts:
    response = json.loads(row['response']) if row['response'] else {}
    (audit / f'notes-stage-{row["stage"]}-raw.json').write_text(json.dumps(response, ensure_ascii=False, indent=2), encoding='utf8')
    choice = (response.get('choices') or [{}])[0]
    content = choice.get('message', {}).get('content', '')
    (audit / f'notes-stage-{row["stage"]}-content.txt').write_text(content if isinstance(content, str) else json.dumps(content, ensure_ascii=False), encoding='utf8')
    receipt_info.append({'stage': row['stage'], 'state': row['state'], 'finishReason': choice.get('finish_reason'), 'length': len(content)})
db.close()
quality = {k: v for k, v in notes.get('quality', {}).items() if k != 'scope'}
summary = [{'number': i+1, 'title': s['title'], 'characters': len(s['text']), 'ending': s['text'][-60:]} for i, s in enumerate(notes['summary'])]
result = {'cards': len(evidence['cards']), 'cardCharacters': sum(b['characters'] for b in evidence['cards']),
          'humanConfirmed': evidence['humanConfirmedSegments'], 'classroomCards': sum(b['hasClassroomSource'] for b in evidence['cards']),
          'invalidSources': sum(len(b['invalidSourceIds']) for b in evidence['cards']), 'links': sum(len(b['links']) for b in evidence['cards']),
          'missingLinkTargets': sum(not l['targetExists'] for b in evidence['cards'] for l in b['links']),
          'quotes': len(evidence['sourceQuotes']), 'quotesNotInFrozenSource': sum(not q['verbatimInFrozenSource'] for q in evidence['sourceQuotes']),
          'quality': quality, 'summary': summary, 'receipts': receipt_info}
snapshot = json.loads((audit / 'generation-source-snapshot.json').read_text(encoding='utf8'))
lecture_text = '\n'.join(s['text'] for s in snapshot if s.get('role') == 'lecture')
result['inputBoundary'] = {'lectureCharacters': len(lecture_text), 'inlineSuggestionMarkers': len(re.findall(r'AI\s*建议', lecture_text)),
                          'note': 'The frozen lecture text includes inline AI review logs, not just the original transcript.'}
manifest = json.loads((audit / 'source-inspection/manifest.json').read_text(encoding='utf8'))
sources = Path(os.environ.get('NOTE_ASSISTANT_TEST_FILES', str(Path.home() / 'Desktop' / '笔记测试资料')))
result['originalFilesUnchanged'] = all(hashlib.sha256((sources / f['name']).read_bytes()).hexdigest() == f['sha256'] for f in manifest)
report = json.loads((out / 'generation-report.json').read_text(encoding='utf8'))
result['billing'] = {k: report[k] for k in ['knownJobStandardPriceEstimate', 'unpricedJobs', 'providerInvoiceQueried']}
(audit / 'final-audit-metrics.json').write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf8')
print(json.dumps({k: v for k, v in result.items() if k != 'quality'}, ensure_ascii=False, indent=2))
