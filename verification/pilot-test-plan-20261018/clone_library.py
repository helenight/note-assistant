"""Clone a private pilot library, including its owned assets, without cloud calls."""
import json
import hashlib
import shutil
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

def clone_library(source, destination, asset_source_root=None):
    source, destination = Path(source).resolve(), Path(destination).resolve()
    asset_source_root = Path(asset_source_root).resolve() if asset_source_root else source
    if destination.exists():
        raise ValueError('Refuse to overwrite a pilot library')
    destination.mkdir(parents=True)
    original = sqlite3.connect((source / 'courses.sqlite3').as_uri() + '?mode=ro', uri=True)
    cloned = sqlite3.connect(destination / 'courses.sqlite3')
    try:
        original.backup(cloned)
        copied = []
        for material_id, filename, expected_hash in cloned.execute('SELECT id,path,hash FROM materials WHERE path IS NOT NULL').fetchall():
            if not filename:
                continue
            src = Path(filename).resolve()
            if not src.is_relative_to(asset_source_root) or not src.is_file():
                raise ValueError('Source library asset is missing or outside its library')
            dest = destination / src.relative_to(asset_source_root)
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(src, dest)
            digest = hashlib.sha256(src.read_bytes()).hexdigest()
            if digest != expected_hash:
                raise ValueError('Source asset does not match the imported material hash')
            if hashlib.sha256(dest.read_bytes()).hexdigest() != digest:
                raise ValueError('Asset copy hash mismatch')
            cloned.execute('UPDATE materials SET path=? WHERE id=?', (str(dest), material_id))
            copied.append({'materialId':material_id, 'sha256':digest})
        # Newer libraries own durable note images separately from materials.
        # Copy those too: a database-only clone otherwise has stale image rows
        # whose deduplication prevents recreating the missing local files.
        image_count=0
        if cloned.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='note_images'").fetchone():
            for image_id,expected_hash in cloned.execute('SELECT id,hash FROM note_images').fetchall():
                src=source/'note-images'/(image_id+'.png')
                if not src.is_file() or hashlib.sha256(src.read_bytes()).hexdigest()!=expected_hash:
                    raise ValueError('Source note image is missing or changed')
                dest=destination/'note-images'/(image_id+'.png');dest.parent.mkdir(exist_ok=True)
                shutil.copyfile(src,dest)
                cloned.execute('UPDATE note_images SET path=? WHERE id=?',(str(dest),image_id));image_count+=1
        cloned.commit()
    finally:
        original.close()
        cloned.close()
    # Real application reads, not file-existence-only preflight. This catches
    # owned-path guards, unreadable PDFs and page-position mismatches offline.
    from worker.main import Store
    store = Store(destination)
    try:
        active=store.rows("SELECT m.id FROM materials m JOIN lessons l ON l.id=m.lesson_id JOIN courses c ON c.id=l.course_id WHERE m.path IS NOT NULL AND m.path<>'' AND NOT EXISTS(SELECT 1 FROM deleted_records d WHERE (d.table_name='materials' AND d.id=m.id) OR (d.table_name='lessons' AND d.id=l.id) OR (d.table_name='courses' AND d.id=c.id))")
        for row in active:
            store.asset(row['id'])
        active_ids={r['id'] for r in active}
        pages = [r for r in store.rows("SELECT s.id,s.material_id FROM segments s JOIN materials m ON m.id=s.material_id WHERE m.kind='pdf' AND s.active=1") if r['material_id'] in active_ids]
        for row in pages:
            raster = store.pdf_material.render(store, row['id'])
            if not raster['dataUrl'].startswith('data:image/jpeg;base64,'):
                raise ValueError('PDF page failed offline raster validation')
    finally:
        store.db.close()
    return {'cloned': str(destination), 'assets':copied, 'noteImages':image_count, 'renderedPages':len(pages), 'paidCalls':0}

if __name__ == '__main__':
    print(json.dumps(clone_library(*sys.argv[1:4]), ensure_ascii=False))
