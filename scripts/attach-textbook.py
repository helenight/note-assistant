"""Attach the course textbook to the lessons it belongs to.

The scanned textbook has no text layer, so nothing is extracted automatically;
it is attached as reference material (for reading and for the optional figure
recognition step) and its bookmark outline is saved so the note framework can
follow the book's structure.
"""
import os
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from pypdf import PdfReader, PdfWriter
from worker.main import Store

LIBRARY = (Path(os.environ.get('APPDATA', str(Path.home() / 'AppData' / 'Roaming'))) / '学习笔记助手' / 'library')
SOURCE = Path(os.environ.get('NOTE_ASSISTANT_TEXTBOOK', str(Path.home() / 'Documents' / '动物生理学（第2版）.pdf')))
CHAPTERS = [
    ('第一章 机体的生命活动', 22, 58),
    ('第二章 血液生理', 58, 89),
    ('第三章 循环生理', 89, 143),
    ('第十一章 免疫生理', 428, 448),
]
LESSONS = {
    '1f0b6eddfce04929b5224d195b55fb80': '第一章 机体的生命活动',   # 肌细胞的收缩
    '516e9a77d4c3480e9c015a829cbe7303': '第三章 循环生理',          # 循环1
    'a0ccee89c2e646afa60ae672f1643d60': '第十一章 免疫生理',        # 2 细胞与体液免疫应答
    '98a014d594f149398185812f97572ddf': '第十一章 免疫生理',        # 3 免疫平衡与免疫调节
}


def outline(pdf):
    reader = PdfReader(str(pdf))
    import re
    norm = lambda value: re.sub(r'\s+', ' ', str(value)).strip()
    names = {norm(name) for name, _, _ in CHAPTERS}
    chapters, state = [], {'chapter': None, 'section': None}

    def walk(items):
        for item in items:
            if isinstance(item, list):
                walk(item)
                continue
            title = norm(item.title)
            page = reader.get_destination_page_number(item)
            if title in names:
                state['chapter'] = {'title': title, 'page': page, 'sections': []}
                chapters.append(state['chapter']); state['section'] = None
            elif state['chapter'] and title.startswith('第') and '节' in title:
                state['section'] = {'title': title, 'page': page, 'items': []}
                state['chapter']['sections'].append(state['section'])
            elif state['section'] is not None:
                state['section']['items'].append({'title': title, 'page': page})

    walk(reader.outline)
    return {'book': SOURCE.stem, 'chapters': chapters}


def main():
    reader = PdfReader(str(SOURCE))
    book = outline(SOURCE)
    outdir = LIBRARY / 'outlines'
    outdir.mkdir(exist_ok=True)
    (outdir / '动物生理学.json').write_text(json.dumps(book, ensure_ascii=False, indent=1), encoding='utf8')
    (outdir / 'lesson-map.json').write_text(json.dumps(LESSONS, ensure_ascii=False, indent=1), encoding='utf8')
    store = Store(LIBRARY)
    split_dir = LIBRARY / 'textbook'
    split_dir.mkdir(exist_ok=True)
    report = []
    for name, start, end in CHAPTERS:
        target = split_dir / (name.replace(' ', '') + '.pdf')
        if not target.exists():
            writer = PdfWriter()
            for index in range(start, min(end, len(reader.pages))):
                writer.add_page(reader.pages[index])
            with target.open('wb') as stream:
                writer.write(stream)
        lessons = [lid for lid, chapter in LESSONS.items() if chapter == name]
        for lesson_id in lessons:
            data = store.import_material(lesson_id, str(target))
            imported = data.get('importedIds') or []
            for material_id in imported:
                material = store.exists('materials', material_id)
                purpose = store.material_roles.purpose(store, material)
                store.dispatch('material.role_set', {'materialId': material_id, 'role': 'reference', 'expectedVersion': purpose['version']})
            report.append({'lesson': lesson_id, 'chapter': name, 'pages': min(end, len(reader.pages)) - start, 'imported': imported})
    store.db.close()
    print(json.dumps({'outlineChapters': len(book['chapters']), 'attached': report}, ensure_ascii=False))


if __name__ == '__main__':
    main()
