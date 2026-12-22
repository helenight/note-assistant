"""Export a lesson's saved cards and lecture transcript for blind review.

Read-only: no model call, no write. The same converter the scoring packet uses
keeps note details out, so both editions are rendered the same way.
"""
import argparse, json, sys
from pathlib import Path
root = Path(__file__).resolve().parents[1]; sys.path.insert(0, str(root))
from worker.main import Store


def text_of(node):
    if not isinstance(node, dict): return ''
    if node.get('type') == 'noteDetails': return ''
    if node.get('type') == 'text': return str(node.get('text') or '')
    return ''.join(text_of(child) for child in node.get('content') or [])


def lecture_text(lesson):
    for material in lesson['materials']:
        role = (material.get('materialRole') or {}).get('role')
        spans = [span for span in material['segments'] if str(span.get('text') or '').strip()]
        if role == 'lecture' and spans: return material.get('name') or '', '\n'.join(span['text'] for span in spans)
    for material in lesson['materials']:
        spans = [span for span in material['segments'] if str(span.get('text') or '').strip()]
        if material['kind'] == 'text' and spans: return material.get('name') or '', '\n'.join(span['text'] for span in spans)
    return '', ''


p = argparse.ArgumentParser()
p.add_argument('--library', required=True)
p.add_argument('--lessons', required=True, help='逗号分隔的课次 ID')
p.add_argument('--out', required=True)
p.add_argument('--label', default='')
a = p.parse_args()
s = Store(Path(a.library))
result = {'label': a.label, 'lessons': {}}
for lesson_id in [value.strip() for value in a.lessons.split(',') if value.strip()]:
    data = s.lesson(lesson_id)
    name, lecture = lecture_text(data)
    cards = [{'title': block['title'], 'kind': block['kind'], 'text': text_of(block['content'])} for block in data['blocks']]
    result['lessons'][lesson_id] = {'title': data['lesson']['title'], 'lectureName': name, 'lecture': lecture, 'cards': cards}
Path(a.out).write_text(json.dumps(result, ensure_ascii=False, indent=1), encoding='utf8')
print(json.dumps({item['title']: len(item['cards']) for item in result['lessons'].values()}, ensure_ascii=False))
s.db.close()
