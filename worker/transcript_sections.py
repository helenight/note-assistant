"""Group a transcript into the sections a teacher actually taught.

The ASR returns sentence-level spans. Proofreading one sentence at a time loses
the thread, so spans are first grouped into teaching units of several minutes.
A unit ends when the courseware heading the talk is following changes (with
hysteresis, so a passing mention does not split a section), when the speaker
makes a clear "next topic" move after a substantial stretch, or when the unit
simply gets too long. Courseware headings name the unit; otherwise the unit is
numbered with its time range.
"""
import re

TRANSITION = re.compile(r'^(?:那|好|嗯|所以)?[，,]?\s*(接下来|下面我们|下面来|我们来看|我们讲|再来看|另一个|第二个|第三|最后一点|这一节|这一章)')
HEADING = re.compile(r'^[一-龥A-Za-z0-9（）()、·\-— ]{4,30}$')
MIN_UNIT_SECONDS = 150
MAX_UNIT_SECONDS = 600
MAX_UNIT_CHARS = 1800
MERGE_BELOW_SECONDS = 60


def _bigrams(text):
    value = re.sub(r'\s+', '', text or '')
    return {value[index:index + 2] for index in range(len(value) - 1)}


def headings(store, lesson_id):
    """Usable headings from courseware in this lesson (first line of each span)."""
    found = []
    for material in store.rows("SELECT id FROM materials WHERE lesson_id=? AND kind IN ('pdf','slides') AND id NOT IN (SELECT id FROM deleted_records WHERE table_name='materials')", (lesson_id,)):
        for span in store.rows('SELECT text FROM segments WHERE material_id=? AND active=1 ORDER BY position', (material['id'],)):
            line = (span['text'] or '').strip().split('\n')[0].strip()
            if HEADING.match(line) and not line.endswith('。'):
                found.append(line)
    return list(dict.fromkeys(found))


def _best_heading(text, candidates):
    """A heading only names the unit when almost all of it appears verbatim."""
    body = _bigrams(text)
    if not body: return None, 0
    best, score = None, 0
    for line in candidates:
        marks = _bigrams(line)
        if len(marks) < 4: continue
        shared = body & marks
        if len(shared) < 3: continue
        value = len(shared) / len(marks)
        if value >= .75 and (value > score or (value == score and len(marks) > len(_bigrams(best or '')))):
            best, score = line, value
    return best, score


def _clock(seconds):
    total = int(seconds or 0)
    return '%02d:%02d' % (total // 60, total % 60)


def group(store, material_id):
    """Assign every active span of this material to one teaching unit."""
    material = store.exists('materials', material_id)
    rows = store.rows('''SELECT s.id,s.position,s.text,t.start,t.end
        FROM segments s LEFT JOIN segment_times t ON t.segment_id=s.id
        WHERE s.material_id=? AND s.active=1 AND TRIM(COALESCE(s.text,''))<>''
        ORDER BY s.position,s.id''', (material_id,))
    if not rows: return dict(units=0, segments=0, titles=[])
    candidates = headings(store, material['lesson_id'])
    units, current = [], None
    window = ''          # recent text used to recognise the current heading
    heading = None       # heading the talk currently follows
    pending, pending_hits = None, 0
    for row in rows:
        text = row['text'] or ''
        start = row['start'] if row['start'] is not None else 0
        end = row['end'] if row['end'] is not None else start
        window = (window + text)[-200:]
        found, score = _best_heading(window, candidates)
        if found and score >= .5:
            if found != heading:
                pending, pending_hits = (found if pending == found else found), (pending_hits + 1 if pending == found else 1)
                # Require the new heading to hold for two spans before switching.
                if pending_hits >= 2: heading, pending, pending_hits = found, None, 0
        if current is None:
            current = dict(spans=[], text='', start=start, end=end, heading=heading)
        else:
            elapsed = end - current['start']
            follow_heading = heading is not None and current['heading'] is not None and heading != current['heading']
            move_on = bool(TRANSITION.search(text)) and elapsed >= MIN_UNIT_SECONDS
            too_long = elapsed >= MAX_UNIT_SECONDS or (len(current['text']) + len(text)) > MAX_UNIT_CHARS
            if (follow_heading and elapsed >= MIN_UNIT_SECONDS) or move_on or too_long:
                units.append(current)
                current = dict(spans=[], text='', start=start, end=end, heading=heading)
            current['heading'] = heading or current['heading']
        current['spans'].append(row['id'])
        current['text'] += text + '\n'
        current['end'] = max(current['end'], end)
    if current: units.append(current)
    # Very short units are usually an interjection, not a taught section.
    merged = []
    for unit in units:
        if merged and (unit['end'] - unit['start']) < MERGE_BELOW_SECONDS and not unit['heading']:
            merged[-1]['spans'] += unit['spans']; merged[-1]['text'] += unit['text']; merged[-1]['end'] = max(merged[-1]['end'], unit['end'])
        else:
            merged.append(unit)
    with store.db:
        store.db.execute('DELETE FROM segment_sections WHERE segment_id IN (SELECT id FROM segments WHERE material_id=?)', (material_id,))
        for index, unit in enumerate(merged):
            base = unit['heading'] or '第 %d 段讲解' % (index + 1)
            title = '%s（%s–%s）' % (base, _clock(unit['start']), _clock(unit['end']))
            for span_id in unit['spans']:
                store.db.execute('INSERT OR REPLACE INTO segment_sections VALUES(?,?,?)', (span_id, title[:120], index))
            unit['title'] = title
        # Grouping only changes section labels and order; the confirmed text is
        # unchanged. Keep confirmations so a late textbook import cannot make
        # the person re-read every line.
    return dict(units=len(merged), segments=len(rows), titles=[unit['title'] for unit in merged])


def _textbook_texts(store, lesson_id, material_id=None):
    """Pages of the lesson's recognized textbook chapter, in order."""
    if material_id:
        material = store.exists('materials', material_id)
        return [row['text'] or '' for row in store.rows('SELECT text FROM segments WHERE material_id=? AND active=1 ORDER BY position', (material['id'],))]
    best, best_key = None, None
    for material in store.rows("SELECT * FROM materials WHERE lesson_id=? AND kind='pdf' AND id NOT IN (SELECT id FROM deleted_records WHERE table_name='materials')", (lesson_id,)):
        purpose = store.material_roles.purpose(store, material)
        if purpose.get('role') == 'lecture': continue
        rows = store.rows('SELECT text FROM segments WHERE material_id=? AND active=1 ORDER BY position', (material['id'],))
        text = '\n'.join(row['text'] or '' for row in rows)
        # A courseware deck often has more text than the textbook chapter but
        # no 第X节 headings. Prefer an explicit textbook first, then a PDF that
        # actually carries the syllabus.
        headings = len(re.findall(r'(?m)^\s*第[一二三四五六七八九十]+节', text))
        textbook = purpose.get('role') == 'textbook' or purpose.get('contentAuthority') == 'textbook'
        key = (1 if textbook else 0, 1 if headings else 0, headings, len(text))
        if best_key is None or key > best_key:
            best, best_key = rows, key
    return [row['text'] or '' for row in best] if best else []


def has_syllabus(store, material_id):
    rows = store.db.execute('''SELECT DISTINCT ss.section_title FROM segment_sections ss
        JOIN segments g ON g.id=ss.segment_id WHERE g.material_id=?''', (material_id,)).fetchall()
    return any(re.match(r'^第[一二三四五六七八九十]+节', row[0] or '') for row in rows)


def group_by_syllabus(store, material_id, textbook_material_id=None):
    """Label the transcript with the textbook's 节 headings, then cut each 节
    into listening-sized blocks at pauses."""
    try:
        from . import syllabus
    except ImportError:
        import syllabus
    material = store.exists('materials', material_id)
    pages = _textbook_texts(store, material['lesson_id'], textbook_material_id)
    tree = syllabus.parse_tree(pages) if pages else []
    # Align to stable coarse headings (节 / 一、/（一）), then choose the best
    # deeper leaf inside that parent. Aligning directly to every ① or （1）
    # lets the monotonic DP pin an entire lecture to the first tiny heading.
    coarse = [unit for unit in tree if unit.get('level',1) <= 3 and not any(child.get('parent') == unit['path'] and child.get('level',1) <= 3 for child in tree)]
    deep = [unit for unit in tree if not any(child.get('parent') == unit['path'] for child in tree)]
    units = coarse or (syllabus.sections(pages) if pages else [])
    if not units:
        return group(store, material_id)
    # A coarse section's own body is often only its lead-in paragraph; the
    # subtopics below it carry the terms. Include descendants so a legitimate
    # card under a subtopic is not mistaken for off-syllabus content.
    all_units = tree or units
    unit_terms = {}
    for unit in all_units:
        key = unit.get('path') or unit['title']
        terms = set()
        for other in all_units:
            other_key = other.get('path') or other['title']
            if other_key == key or other_key.startswith(key + ' / '):
                terms |= syllabus._terms(other['title'] + '\n' + other.get('text', ''))
        unit_terms[key] = terms
    for unit in units:
        key = unit.get('path') or unit['title']
        if key not in unit_terms:
            unit_terms[key] = syllabus._terms(unit['title'] + '\n' + unit.get('text', ''))
    rows = store.rows("SELECT s.id,s.position,s.text,t.start,t.end FROM segments s LEFT JOIN segment_times t ON t.segment_id=s.id WHERE s.material_id=? AND s.active=1 AND TRIM(COALESCE(s.text,''))<>'' ORDER BY s.position,s.id", (material_id,))
    # The existing labels are often already correct. Keep one when it still
    # matches its block, instead of letting a fresh monotonic pass move a
    # well-labelled block to a neighbouring section.
    old_labels = {}
    for row in store.rows('''SELECT ss.segment_id,ss.section_title FROM segment_sections ss
            JOIN segments s ON s.id=ss.segment_id WHERE s.material_id=?''', (material_id,)):
        old_labels[row['segment_id']] = row['section_title']
    titles = syllabus.align_span_titles(rows, units)
    current = next((title for title in titles if title), units[0].get('path') or units[0]['title'])
    blocks, previous_end = [], None
    for row, title in zip(rows, titles):
        label = title or current
        current = label
        start = row['start'] or 0
        end = row['end'] or start
        if not blocks or blocks[-1]['section'] != label:
            blocks.append({'section': label, 'dp': label, 'spans': [row['id']], 'start': start, 'end': end, 'text': row['text'] or ''})
            previous_end = end
            continue
        block = blocks[-1]
        if start - (previous_end or start) >= 20 or end - block['start'] >= 240:
            blocks.append({'section': label, 'dp': label, 'spans': [row['id']], 'start': start, 'end': end, 'text': row['text'] or ''})
        else:
            block['spans'].append(row['id']); block['end'] = max(block['end'], end); block['text'] += row['text'] or ''
        previous_end = end
    # The one-pass alignment may push the end of a lesson into later chapters
    # the teacher never reached (the lecture stopped inside 血管生理, yet the
    # tail was labelled 器官循环). A block that clearly matches an earlier
    # textbook point is renamed to it; a block never adopts a point from a
    # later section, so the book's order still governs the main flow.
    order = {(unit.get('path') or unit['title']): position for position, unit in enumerate(units)}
    def previous_label(block):
        counts = {}
        for span_id in block['spans']:
            label = old_labels.get(span_id)
            if label:
                label = re.sub(r'[·\s]*第\s*\d+\s*段\s*$', '', label)
                counts[label] = counts.get(label, 0) + 1
        return max(counts, key=counts.get) if counts else None
    for block in blocks:
        old = previous_label(block)
        terms = unit_terms.get(old)
        if not terms:
            continue
        shared = len(syllabus._terms(block['text']) & terms)
        if len(block['text']) < 120 or shared >= 2:
            block['section'] = old
            block['dp'] = old
            block['preserve'] = True
    for block in blocks:
        if block.get('preserve'): continue
        current = block['section']
        current_index = order.get(current)
        if current_index is None: continue
        ranked = syllabus.rank(block['text'], units)[:1]
        if not ranked: continue
        score, index = ranked[0]
        if index < current_index and score >= .6:
            block['section'] = units[index].get('path') or units[index]['title']
    # A recording often starts with a course introduction, ends with a review,
    # or continues into a topic the textbook chapter does not contain. Keep the
    # last matched textbook section only when the block actually shares its
    # domain terms; otherwise label it as an off-syllabus supplement instead of
    # giving it a wrong textbook title.
    for block in blocks:
        key = block['section']
        terms = unit_terms.get(key)
        if terms is None:
            terms = unit_terms.get(key.split(' / ')[0])
        if terms is None:
            continue
        body_terms = syllabus._terms(block['text'])
        shared = len(body_terms & terms)
        # A block that shares no distinctive term at all with the section and
        # all of its descendants is not that section. First try to move it to
        # another textbook leaf whose wording actually matches; only when no
        # leaf matches is it non-knowledge. Do not require the exact title
        # words: teachers often explain the same point in different words.
        if len(block['text']) >= 120 and shared <= 1:
            ranked = syllabus.rank(block['text'], deep)[:1]
            if ranked and ranked[0][0] >= .7:
                block['section'] = deep[ranked[0][1]]['path']
                block['dp'] = block['section']
                block['rescued'] = True
            else:
                block['offSyllabus'] = True
    # Within the matched stable parent, use the deepest textbook leaf whose
    # wording actually matches this block. This gives finer card titles without
    # letting a single tiny heading swallow the whole lecture.
    for block in blocks:
        if block.get('offSyllabus') or block.get('preserve'): continue
        matched = block['section']
        descendants = [unit for unit in deep if unit['path'] == matched or unit['path'].startswith(matched + ' / ')]
        if not descendants: continue
        ranked = syllabus.rank(block['text'], descendants)[:1]
        if ranked and ranked[0][0] >= .5:
            block['section'] = descendants[ranked[0][1]]['path']
    for block in blocks:
        if block.get('offSyllabus'):
            block['section'] = '课堂补充（未对应教材节）'
            block['dp'] = block['section']
    # A lone block pulled back into an earlier section is usually a passing
    # mention ("心音") mistaken for the topic; only a sustained run is a real
    # return to an earlier chapter.
    def root(value):
        return value.split(' / ')[0] if value else ''
    for index, block in enumerate(blocks):
        before = root(blocks[index - 1]['section']) if index else None
        after = root(blocks[index + 1]['section']) if index + 1 < len(blocks) else None
        if root(block['section']) != root(block['dp']) and before and before == after and root(block['section']) != before:
            block['section'] = block['dp']
    # A short piece left over by a max-length cut or a single long pause is not a
    # teaching block of its own: fold it into the neighbouring block of the same
    # section rather than showing a one-line unit in the list.
    folded, cursor = [], 0
    while cursor < len(blocks):
        block = blocks[cursor]
        short = block['end'] - block['start'] < 60
        if short and folded and folded[-1]['section'] == block['section']:
            folded[-1]['spans'] += block['spans']; folded[-1]['end'] = max(folded[-1]['end'], block['end'])
        elif short and cursor + 1 < len(blocks) and blocks[cursor + 1]['section'] == block['section']:
            following = blocks[cursor + 1]
            following['spans'] = block['spans'] + following['spans']; following['start'] = block['start']
        else:
            folded.append(block)
        cursor += 1
    blocks = folded
    with store.db:
        store.db.execute('DELETE FROM segment_sections WHERE segment_id IN (SELECT id FROM segments WHERE material_id=?)', (material_id,))
        numbers = {}
        for order, block in enumerate(blocks):
            numbers[block['section']] = numbers.get(block['section'], 0) + 1
            number = numbers[block['section']]
            title = block['section'] if number == 1 else '%s · 第 %d 段' % (block['section'], number)
            for span_id in block['spans']:
                store.db.execute('INSERT OR REPLACE INTO segment_sections VALUES(?,?,?)', (span_id, title[:120], order))
    return dict(units=len(blocks), segments=len(rows), titles=[block['section'] for block in blocks], source='syllabus')
