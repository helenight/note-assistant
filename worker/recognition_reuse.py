"""Reuse recognized pages from an identical material.

The same PDF/PPTX is often imported into another lesson (for example a shared
course deck). Recognition output is deterministic for the same file, so a
second copy can inherit the already adopted page text instead of paying for
the same visual calls again. Only untouched native pages are replaced, and
only when the source page was actually recognized.
"""


def _page_count(store, table, material_id):
    return store.db.execute(
        f'''SELECT COUNT(*) FROM {table} p JOIN segments s ON s.id=p.segment_id
            WHERE s.material_id=? AND s.active=1''', (material_id,)).fetchone()[0]


def _recognized_count(store, table, material_id):
    return store.db.execute(
        f'''SELECT COUNT(*) FROM {table} p JOIN segments s ON s.id=p.segment_id
            WHERE s.material_id=? AND s.active=1 AND p.recognized=1''', (material_id,)).fetchone()[0]


def _source(store, material, table):
    if not material['hash']:
        return None
    current = _page_count(store, table, material['id'])
    best = None
    for row in store.rows('''SELECT * FROM materials WHERE hash=? AND kind=?
            AND id<>? AND id NOT IN (SELECT id FROM deleted_records WHERE table_name='materials')''',
                          (material['hash'], material['kind'], material['id'])):
        if _page_count(store, table, row['id']) != current:
            continue
        recognized = _recognized_count(store, table, row['id'])
        if not recognized:
            continue
        if best is None or recognized > best[0]:
            best = (recognized, row)
    return best[1] if best else None


def reuse(store, material, table):
    """Copy adopted page text from an identical material. Returns reused count."""
    if table not in {'pdf_pages', 'slide_pages'}:
        raise ValueError('不支持的页面缓存表')
    source = _source(store, material, table)
    if source is None:
        return 0
    current_rows = store.rows(f'''SELECT p.segment_id,p.recognized,p.native_text,
            s.position,s.text,s.version,s.reviewed
            FROM {table} p JOIN segments s ON s.id=p.segment_id
            WHERE s.material_id=? AND s.active=1 ORDER BY s.position''', (material['id'],))
    source_rows = store.rows(f'''SELECT p.segment_id,p.recognized,p.native_text,
            s.position,s.text,s.version,s.reviewed
            FROM {table} p JOIN segments s ON s.id=p.segment_id
            WHERE s.material_id=? AND s.active=1 ORDER BY s.position''', (source['id'],))
    sources = {row['position']: row for row in source_rows}
    reused = 0
    with store.db:
        for row in current_rows:
            if row['recognized']:
                continue
            other = sources.get(row['position'])
            if not other or not other['recognized']:
                continue
            # Never overwrite a page the person already edited, and do not
            # inherit a source page that was itself edited after recognition.
            if row['version'] > 1 or row['reviewed']:
                continue
            if other['version'] > 2 or other['reviewed']:
                continue
            native = (row['native_text'] or '').strip()
            current = (row['text'] or '').strip()
            if current and current != native:
                continue
            value = (other['text'] or '').strip()
            if not value:
                continue
            other_native = (other['native_text'] or '').strip()
            if value == other_native:
                continue
            store.db.execute(
                'UPDATE segments SET text=?,original=?,reviewed=0,version=version+1 WHERE id=?',
                (value, value, row['segment_id']))
            store.db.execute(f'UPDATE {table} SET recognized=1 WHERE segment_id=?',
                             (row['segment_id'],))
            store.db.execute('DELETE FROM segment_review_mode WHERE segment_id=?',
                             (row['segment_id'],))
            reused += 1
        if reused:
            store.db.execute("UPDATE materials SET status='review',error=NULL WHERE id=?",
                             (material['id'],))
    return reused
