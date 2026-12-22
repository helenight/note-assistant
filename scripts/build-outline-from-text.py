"""Refresh the textbook outline used by the note framework from the recognized
chapter text, so the framework follows 节 → 一、→ （一） instead of bookmarks."""
import os
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from worker import syllabus
from worker.main import Store

LIBRARY = (Path(os.environ.get('APPDATA', str(Path.home() / 'AppData' / 'Roaming'))) / '学习笔记助手' / 'library')
OUTLINES = LIBRARY / 'outlines'


def main():
    map_file = OUTLINES / 'lesson-map.json'
    lessons = json.loads(map_file.read_text(encoding='utf8'))
    store = Store(LIBRARY)
    books = {}
    for lesson_id, chapter_name in lessons.items():
        data = store.lesson(lesson_id)
        best, size = None, 0
        for material in data['materials']:
            role = (material.get('materialRole') or {}).get('role')
            if role == 'lecture' or material['kind'] != 'pdf': continue
            text = '\n'.join(span['text'] or '' for span in material['segments'])
            if len(text) > size: best, size = material, len(text)
        if not best or size < 2000:
            print('skip', lesson_id, '(no recognized chapter text)'); continue
        pages = [span['text'] or '' for span in best['segments']]
        sections = syllabus.sections(pages)
        points = syllabus.parse(pages)
        key = chapter_name
        chapter = {'title': key, 'page': 0, 'sections': []}
        for section in sections:
            chapter['sections'].append({'title': section['title'], 'page': 0, 'items': [
                {'title': unit['title'], 'page': 0} for unit in points if unit.get('section') == section['title']]})
        books[key] = chapter
    target = OUTLINES / '动物生理学.json'
    existing = json.loads(target.read_text(encoding='utf8')) if target.exists() else {'book': '动物生理学（第2版）', 'chapters': []}
    for chapter in existing['chapters']:
        fresh = books.get(chapter['title'])
        if fresh and fresh['sections']:
            chapter['sections'] = fresh['sections']
    target.write_text(json.dumps(existing, ensure_ascii=False, indent=1), encoding='utf8')
    store.db.close()
    print(json.dumps({chapter['title']: sum(len(section['items']) for section in chapter['sections']) for chapter in existing['chapters']}, ensure_ascii=False))


if __name__ == '__main__':
    main()
