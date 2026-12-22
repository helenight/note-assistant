"""Mark locally converted auto cards as still machine-owned so a regeneration
can retire them instead of leaving duplicate old/new editions.

Only cards with no personal annotations, links or flags are refreshed.
"""
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from worker.main import Store  # noqa: E402


def main():
    library = Path(os.path.expandvars(r'%APPDATA%\学习笔记助手\library'))
    store = Store(library)
    changed = 0
    for lesson in store.rows('SELECT id FROM lessons'):
        try:
            data = store.lesson(lesson['id'])
        except ValueError:
            continue
        for block in data['blocks']:
            if store.card_store.has_personal_content(store, block['id']):
                continue
            row = store.db.execute('SELECT signature FROM generated_blocks WHERE block_id=?', (block['id'],)).fetchone()
            if row:
                if row['signature'] != store.generated_blocks.signature(block):
                    store.generated_blocks.refresh(store, block['id'], block)
                    changed += 1
                continue
            unit = store.db.execute('SELECT generated_signature FROM generated_units WHERE block_id=?', (block['id'],)).fetchone()
            if unit and unit['generated_signature'] != store.generated_blocks.signature(block):
                store.db.execute('UPDATE generated_units SET generated_signature=? WHERE block_id=?',
                                 (store.generated_blocks.signature(block), block['id']))
                changed += 1
    store.db.commit()
    print('refreshed', changed)
    store.db.close()


if __name__ == '__main__':
    main()
