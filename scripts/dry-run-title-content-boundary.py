"""Dry-run the textbook-title boundary/title gate without touching the library.

The real database is copied to a temporary directory, the transcript alignment
is re-run there, and every existing note card is checked against the new
section labels. No model call, no note write, no change to the live library.
"""
import json
import re
import sqlite3
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'worker'))

import main  # noqa: E402
import syllabus  # noqa: E402
import transcript_sections  # noqa: E402

LIBRARY = Path.home() / 'AppData' / 'Roaming' / '学习笔记助手' / 'library'
DATABASE = LIBRARY / 'courses.sqlite3'
AUDIT = ROOT / 'verification' / 'note-title-content-audit.json'
OUT = ROOT / 'verification' / 'title-content-boundary-dryrun.json'

NON_KNOWLEDGE = '课堂补充（未对应教材节）'


def clean_title(value):
    raw = (value or '').strip()
    pieces = [part.strip() for part in raw.split('/') if part.strip()]
    last = pieces[-1] if pieces else raw
    last = re.sub(r'[（(][一二三四五六七八九十0-9]+[）)]\s*', '', last)
    last = re.sub(r'^[一二三四五六七八九十]+[、.]\s*', '', last)
    last = re.sub(r'^\d+[.．、]\s*', '', last)
    last = re.sub(r'^[①②③④⑤⑥⑦⑧⑨⑩]\s*', '', last)
    last = re.sub(r'^第[一二三四五六七八九十]+[节章]\s*', '', last)
    last = re.sub(r'[·\s]*第\s*\d+\s*段\s*$', '', last)
    return last.strip()


def is_textbook_label(value):
    label = re.sub(r'[·\s]*第\s*\d+\s*段\s*$', '', (value or '').strip())
    if not label or label.startswith('课堂补充'):
        return False
    return bool(re.search(r'第[一二三四五六七八九十]+[节章]|\s/\s', label))


def copy_database():
    target = Path(tempfile.mkdtemp(prefix='note-title-dryrun-'))
    source = sqlite3.connect(DATABASE.as_uri() + '?mode=ro', uri=True)
    destination = sqlite3.connect(target / 'courses.sqlite3')
    source.backup(destination)
    destination.close()
    source.close()
    return target


def section_map(store, material_id):
    rows = store.rows('''SELECT s.id,ss.section_title,ss.section_index
        FROM segments s JOIN segment_sections ss ON ss.segment_id=s.id
        WHERE s.material_id=? AND s.active=1 ORDER BY ss.section_index,s.position''', (material_id,))
    return {row['id']: row['section_title'] for row in rows}


def lecture_materials(store, lesson_id):
    found = []
    for material in store.rows('''SELECT * FROM materials WHERE lesson_id=?
        AND id NOT IN (SELECT id FROM deleted_records WHERE table_name='materials')''', (lesson_id,)):
        if store.material_roles.purpose(store, material).get('role') == 'lecture':
            found.append(material)
    return found


def main_run():
    audit = {}
    if AUDIT.exists():
        for item in json.loads(AUDIT.read_text(encoding='utf-8')):
            audit[item.get('id')] = item
    temp = copy_database()
    store = main.Store(temp)
    report = {'library': str(DATABASE), 'tempCopy': str(temp), 'lessons': []}
    try:
        for lesson in store.rows('SELECT id,title FROM lessons ORDER BY created'):
            cards = store.rows("""SELECT id,title,kind,sources FROM blocks WHERE lesson_id=?
                AND kind<>'summary'
                AND id NOT IN (SELECT id FROM deleted_records WHERE table_name='blocks')
                ORDER BY position""", (lesson['id'],))
            if not cards:
                continue
            lectures = lecture_materials(store, lesson['id'])
            lesson_row = {'lessonId': lesson['id'], 'lesson': lesson['title'], 'cards': len(cards),
                          'materials': [], 'cardsToReview': []}
            for material in lectures:
                pages = transcript_sections._textbook_texts(store, lesson['id'])
                tree = syllabus.parse_tree(pages) if pages else []
                item = {'materialId': material['id'], 'material': material['name'],
                        'textbookUnits': len(tree), 'realigned': False}
                if tree:
                    old = section_map(store, material['id'])
                    result = store.transcript_sections.group_by_syllabus(store, material['id'])
                    new = section_map(store, material['id'])
                    item['realigned'] = result.get('source') == 'syllabus'
                    item['oldSections'] = len(set(old.values()))
                    item['newSections'] = len(set(new.values()))
                    item['nonKnowledgeSections'] = sorted({label for label in new.values()
                                                           if not is_textbook_label(label)})
                    item['oldToNew'] = [
                        {'segmentId': sid, 'old': old.get(sid), 'new': new.get(sid)}
                        for sid in old if old.get(sid) != new.get(sid)
                    ][:40]
                else:
                    item['reason'] = '没有可解析的教材目录，未重跑边界'
                lesson_row['materials'].append(item)
            for card in cards:
                try:
                    sources = json.loads(card['sources'] or '[]')
                except (TypeError, ValueError):
                    sources = []
                labels = []
                for source in sources:
                    for material in lectures:
                        mapping = section_map(store, material['id'])
                        if source.get('segmentId') in mapping:
                            labels.append(mapping[source.get('segmentId')])
                            break
                labels = list(dict.fromkeys(label for label in labels if label))
                current = clean_title(card['title'])
                textbook_labels = [label for label in labels if is_textbook_label(label)]
                counts = {}
                for label in textbook_labels:
                    counts[label] = counts.get(label, 0) + 1
                primary = clean_title(max(counts, key=counts.get)) if counts else ''
                non_knowledge = [label for label in labels if not is_textbook_label(label)]
                multi_section = len({clean_title(label) for label in textbook_labels}) > 1
                audit_item = audit.get(card['id'])
                if non_knowledge or audit_item or multi_section:
                    lesson_row['cardsToReview'].append({
                        'id': card['id'], 'title': card['title'], 'kind': card['kind'],
                        'sources': labels[:4], 'primaryTextbookTitle': primary,
                        'nonKnowledgeSources': non_knowledge[:4],
                        'boundaryDrop': bool(non_knowledge),
                        'multiSection': multi_section,
                        'retitleExpected': bool(primary and current and primary != current),
                        'auditMismatch': bool(audit_item),
                        'auditExcerpt': (audit_item or {}).get('excerpt', '')[:300],
                    })
                if primary and current and primary != current:
                    lesson_row['retitleExpected'] = lesson_row.get('retitleExpected', 0) + 1
            report['lessons'].append(lesson_row)
    finally:
        store.db.close()
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print(OUT)
    for lesson in report['lessons']:
        print('\n###', lesson['lesson'], 'cards', lesson['cards'])
        for material in lesson['materials']:
            print('  material', material['material'], 'units', material['textbookUnits'],
                  'realigned', material['realigned'], 'nonKnowledgeSections', len(material.get('nonKnowledgeSections', [])))
        print('  expected retitles:', lesson.get('retitleExpected', 0))
        for card in lesson['cardsToReview']:
            flags = ','.join(key for key in ('boundaryDrop', 'multiSection', 'auditMismatch') if card[key])
            print(f"  [{flags}] {card['title'][:60]} -> {card['primaryTextbookTitle'][:60]}")
            if card['nonKnowledgeSources']:
                print('       non-knowledge:', ' | '.join(card['nonKnowledgeSources'])[:200])


if __name__ == '__main__':
    main_run()
