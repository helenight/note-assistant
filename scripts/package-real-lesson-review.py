"""Package read-only audit artifacts and verify original exports remain unchanged."""
import hashlib
import html
import json
import sys
from pathlib import Path
from zipfile import ZipFile
import xml.etree.ElementTree as ET

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root / 'worker'))
import note_document
from main import render_html

out = root / 'output/real-lesson-20261015'
audit = root / 'verification/real-lesson-20261015'
metrics = json.loads((audit / 'final-audit-metrics.json').read_text(encoding='utf8'))
structural = json.loads((audit / 'structural-evidence.json').read_text(encoding='utf8'))
assert metrics['originalFilesUnchanged']
for filename, expected in structural['fileHashes'].items():
    assert hashlib.sha256((out / filename).read_bytes()).hexdigest() == expected, filename
with ZipFile(out / '跨膜运输·应用自动生成原稿.docx') as file:
    document = ET.fromstring(file.read('word/document.xml'))
    docx = {'tables': len(document.findall('.//{http://schemas.openxmlformats.org/wordprocessingml/2006/main}tbl')),
            'equations': len(document.findall('.//{http://schemas.openxmlformats.org/officeDocument/2006/math}oMath'))}
map_document = ET.parse(out / '课程导图·跳转到本次卡片.mm')
map_ids = {node.attrib.get('LINK', '').split('#card-')[-1] for node in map_document.iter('node') if '#card-' in node.attrib.get('LINK', '')}
assert map_ids == {card['id'] for card in structural['cards']}
reading = json.loads((audit / 'reading-ui.json').read_text(encoding='utf8'))
assert not reading['errors'] and not reading['limitations'] and reading['cloudCalls'] == 0
report = (out / '笔记内容核查报告.md').read_text(encoding='utf8')
review_html = '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>原课自动笔记核查</title><style>body{max-width:1050px;margin:32px auto;padding:0 26px 60px;background:#f7f8fb;color:#263443;font:16px/1.9 "Microsoft YaHei",sans-serif}h1{font-size:29px}h2{font-size:22px;margin-top:36px}table{width:100%;border-collapse:collapse;background:white;font-size:14px}th,td{border:1px solid #c8d0dc;padding:9px 12px;text-align:left;vertical-align:top}th{background:#ece9f4}a{color:#62449b}code{background:#e9edf2;padding:2px 5px;overflow-wrap:anywhere}li{margin-bottom:9px}strong{color:#463666}nav{padding:12px 18px;background:#eeeaf5;border-radius:9px}</style><nav><a href="笔记预览.html">返回23张知识卡片预览</a></nav>' + render_html(note_document.document(report)) + '</html>'
(out / '笔记内容核查报告.html').write_text(review_html, encoding='utf8')
(audit / '笔记内容核查报告.md').write_text(report, encoding='utf8')
release = root / 'verification/v0.3.18'
release.mkdir(exist_ok=True)
result = {'version': '0.3.18', 'installer': str(root / 'release/v0.3.18/NoteAssistant-0.3.18-Setup.exe'),
          'installerSha256': hashlib.sha256((root / 'release/v0.3.18/NoteAssistant-0.3.18-Setup.exe').read_bytes()).hexdigest(),
          'installerExecuted': False, 'actualPackagedAppTested': True,
          'checks': {'python': 211, 'node': 95, 'packagedPdfRecovery': 3, 'combinedMockWorkflow': 10, 'realSavedLessonReading': len(reading['checks'])},
          'realLesson': {'sourceFiles': 4, 'cards': metrics['cards'], 'manualConfirmations': 0, 'manualContentEdits': 0, 'workflowCompleted': True, 'contentAcceptance': 'failed',
                         'originalFilesUnchanged': True, 'originalExportHashesUnchanged': True, 'formalLibraryWritten': False},
          'docxStructure': docx, 'previewLinkedMindMapCards': len(map_ids), 'report': str(out / '笔记内容核查报告.html'),
          'newlyFixed': ['PDF page receipts persist across network failure and restart; only missing pages are requested.'],
          'unresolved': ['Truncated, incomplete, stale summary fallback', 'Unconfirmed AI suggestions embedded in classroom evidence', 'Visual detail omissions and over-strict removal of spoken terms', 'Small reference-only expansions and professional wording issues'],
          'billing': 'Not an invoice; five jobs have missing usage or interrupted billing state.',
          'browserStateCleanup': 'Optional deletion rejected by automatic approval; file retained. Read-only verification completed without deletion.'}
(release / 'report.json').write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf8')
(audit / 'delivery-checks.json').write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf8')
print(json.dumps({'originalsAndExportsUnchanged': True, 'docx': docx, 'mapCards': len(map_ids), 'readingChecks': len(reading['checks']), 'contentAcceptance': 'failed'}, ensure_ascii=False))
