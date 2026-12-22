"""Local relevance filter for reference pages before paid recognition.

Pages with native text are compared with the lesson's lecture transcript using
the bundled BGE model and term overlap. Image-only pages are always kept
because their relevance cannot be judged from text alone. When every page
would be skipped, the original set is kept so a lesson can never become
unrecognizable.
"""
import re

try:
    from . import syllabus
except ImportError:
    import syllabus


def _lecture_text(store, lesson_id):
    values = []
    for material in store.rows('''SELECT * FROM materials WHERE lesson_id=?
            AND id NOT IN (SELECT id FROM deleted_records WHERE table_name='materials')''',
                              (lesson_id,)):
        purpose = store.material_roles.purpose(store, material)
        if purpose.get('role') != 'lecture':
            continue
        values.extend(row['text'] or '' for row in store.rows(
            'SELECT text FROM segments WHERE material_id=? AND active=1 ORDER BY position',
            (material['id'],)))
    return '\n'.join(values)


def _chunks(text, size=500, limit=40):
    return [text[index:index + size] for index in range(0, len(text), size)][:limit]


def _cosine(left, right):
    dot = sum(a * b for a, b in zip(left, right))
    norm = (sum(a * a for a in left) ** .5) * (sum(b * b for b in right) ** .5)
    return dot / (norm or 1)


def filter_pages(store, material, pages, table):
    """Return relevant pages; mark skipped text pages as ignored.

    Skips only pages that have text and are far from the lecture both by
    embedding and term overlap. Blank/image-only pages are never skipped.
    """
    if not pages:
        return pages
    lesson_id = material['lesson_id']
    lecture = _lecture_text(store, lesson_id)
    if not lecture.strip():
        return pages
    try:
        try:
            from . import card_context
        except ImportError:
            import card_context
        model = card_context._embedding_model()
        if model is None:
            return pages
        query_vectors = [card_context._vector(item) for item in model.embed(_chunks(lecture))]
    except Exception:
        return pages
    lecture_terms = syllabus._terms(lecture)
    kept, skipped = [], []
    for page in pages:
        text = (page.get('native_text') or page.get('text') or '').strip()
        # Image-only or nearly empty pages cannot be judged locally.
        if len(re.sub(r'\s+', '', text)) < 50:
            kept.append(page)
            continue
        terms = syllabus._terms(text)
        overlap = len(terms & lecture_terms)
        if overlap >= 3:
            kept.append(page)
            continue
        try:
            vector = card_context._vector(next(model.embed([text[:1500]])))
            score = max(_cosine(vector, query) for query in query_vectors)
        except Exception:
            score = 0
        if score >= .35:
            kept.append(page)
        else:
            skipped.append(page)
    if not kept:
        return pages
    if skipped:
        with store.db:
            for page in skipped:
                store.db.execute(f'UPDATE {table} SET recognized=2 WHERE segment_id=?', (page['id'],))
    return kept
