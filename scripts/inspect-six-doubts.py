import json
from pathlib import Path

root = Path(__file__).resolve().parent.parent
out = root / 'verification/real-lesson-v0319'
snap = json.loads((out / 'generation-snapshot.json').read_text(encoding='utf-8'))
notes = json.loads((root / 'output/real-lesson-v0319/notes-result.json').read_text(encoding='utf-8'))
audio = json.loads((root / 'output/real-lesson-v0319/audio-transcription.json').read_text(encoding='utf-8'))
terms = {'topic-02': ['配体', '膜外侧'], 'topic-04': ['肌浆网', '内质网', '肌肉收缩'], 'topic-07': ['天冬', '天门冬', '酰胺', '正电'], 'topic-14': ['氰化', '乌本', '乌苯'], 'topic-21': ['发动', 'dynamin'], 'topic-24': ['胰岛', '胰腺']}
pages = {'topic-02': [17,18], 'topic-04': [20,21,22], 'topic-07': [25,26,27], 'topic-14': [44,45,46], 'topic-21': [68,69], 'topic-24': [81,82,83]}
data = []
for key, words in terms.items():
    data.append({'key': key, 'card': next(b for b in notes['blocks'] if b['key'] == key), 'recording': [s for s in audio['segments'] if any(w in s['text'] for w in words)], 'slides': [e for e in snap['notesPlan']['modelEvidence'] if e['id'] in ['R'+str(p+17).zfill(3) for p in pages[key]]], 'lecture': [e for e in snap['notesPlan']['modelEvidence'] if e.get('role') == 'lecture' and any(w in e['text'] for w in words)]})
(out / 'six-doubts-source-context.json').write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding='utf-8')
for item in data:
    print('\n'+item['key'])
    for s in item['recording']:
        print(s['page'], s['text'])
    for e in item['slides']:
        print(e['id'], 'NATIVE', e.get('nativeText', ''), '\nOCR', e['text'][:1800])
