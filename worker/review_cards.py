"""Atomic recall items derived locally from finished knowledge cards.

The notes writer is optimized for a coherent lesson. A second, much smaller
layer turns those cards into active-recall prompts. This module deliberately
does not call a model: it only selects and composes text that is already on a
finished card, so regenerating it is free and deterministic.
"""
import hashlib
import json
import math
import re
import uuid
from datetime import datetime, timedelta, timezone

# FSRS-4.5 default weights. The scheduler keeps the standard state variables
# (difficulty, stability, retrievability) so it can later be replaced by a full
# FSRS implementation without changing stored items.
W = [0.4, 0.6, 2.4, 5.8, 4.93, 0.94, 0.86, 0.01, 1.49, 0.14, 0.94, 2.18, 0.05, 0.34, 1.26, 0.29, 2.61]
DECAY = -0.5
FACTOR = 19 / 81
RETENTION = 0.9
FALLBACK_PREFIX = '本单元整理未完整返回'
OUTLINE_PREFIX = '本单元自动写作未完成'
MAX_ITEMS = 25
MIN_ITEMS = 15
MAX_PER_CARD = 2
# These rich-document fields repeat structured card metadata (term definitions,
# link keys and unresolved doubts). Their bullets must not become card prose.
NON_PROSE_FIELDS = frozenset({'terms', 'links', 'doubts'})


def stamp():
    return datetime.now(timezone.utc).isoformat()


def clamp(value, low, high):
    return max(low, min(high, value))


def uid():
    return uuid.uuid4().hex


def initialize(store):
    store.db.executescript('''
    CREATE TABLE IF NOT EXISTS review_items(
      id TEXT PRIMARY KEY, lesson_id TEXT NOT NULL REFERENCES lessons(id),
      block_id TEXT NOT NULL REFERENCES blocks(id), kind TEXT NOT NULL,
      prompt TEXT NOT NULL, answer TEXT NOT NULL, explanation TEXT NOT NULL DEFAULT '',
      source_quote TEXT NOT NULL DEFAULT '', source_page TEXT NOT NULL DEFAULT '',
      source_time TEXT, importance TEXT NOT NULL DEFAULT 'core',
      active INTEGER NOT NULL DEFAULT 1, state TEXT NOT NULL DEFAULT 'new',
      due TEXT, stability REAL NOT NULL DEFAULT 0, difficulty REAL NOT NULL DEFAULT 0,
      reps INTEGER NOT NULL DEFAULT 0, lapses INTEGER NOT NULL DEFAULT 0,
      last_review TEXT, created TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS review_items_lesson ON review_items(lesson_id,active,due);
    CREATE INDEX IF NOT EXISTS review_items_block ON review_items(block_id);
    CREATE TABLE IF NOT EXISTS review_events(
      id TEXT PRIMARY KEY, item_id TEXT NOT NULL REFERENCES review_items(id),
      rating INTEGER NOT NULL, reviewed TEXT NOT NULL, previous_due TEXT,
      next_due TEXT, stability REAL, difficulty REAL
    );
    ''')


def _node_text(node):
    if not isinstance(node, dict):
        return ''
    if node.get('type') == 'noteFigure':
        return str(node.get('attrs', {}).get('caption') or '')
    if node.get('type') == 'noteDetails':
        return ''
    if node.get('type') == 'text':
        return str(node.get('text') or '')
    if node.get('type') == 'inlineMath':
        return str(node.get('attrs', {}).get('latex') or '')
    if node.get('type') == 'blockMath':
        return ' $' + str(node.get('attrs', {}).get('latex') or '') + '$ '
    if node.get('type') == 'hardBreak':
        return '\n'
    sep = '\t' if node.get('type') == 'tableRow' else '\n' if node.get('type') in {'doc', 'bulletList', 'orderedList', 'listItem', 'table'} else ''
    return sep.join(_node_text(child) for child in node.get('content', []))


def _clean(value):
    value = re.sub(r'[ \t]+', ' ', str(value or ''))
    value = re.sub(r'\n{3,}', '\n\n', value)
    return value.strip()


def _sections(doc):
    sections = []
    current = {'title': '', 'paragraphs': [], 'bullets': []}
    for node in doc.get('content', []) if isinstance(doc, dict) else []:
        kind = node.get('type')
        if (node.get('attrs') or {}).get('field') == 'terms':
            continue
        if kind == 'heading':
            if current['title'] or current['paragraphs'] or current['bullets']:
                sections.append(current)
            current = {'title': _clean(_node_text(node)), 'paragraphs': [], 'bullets': []}
        elif kind in {'bulletList', 'orderedList'}:
            # Structured term lists feed the cloze items directly; parsing them
            # as prose again would duplicate the blank with the whole definition.
            # Link keys and unresolved doubts are metadata, not recall content.
            if (node.get('attrs') or {}).get('field') in NON_PROSE_FIELDS:
                continue
            for item in node.get('content', []):
                value = _clean(_node_text(item))
                if value:
                    current['bullets'].append(value)
                    current['paragraphs'].append(value)
        elif kind in {'noteDetails', 'noteFigure', 'noteCues'}:
            continue
        elif kind == 'table':
            rows = []
            for row in node.get('content', []):
                cells = [_clean(_node_text(cell)) for cell in row.get('content', [])]
                if any(cells):
                    rows.append(' | '.join(cells))
            value = '\n'.join(rows)
            if value:
                current['paragraphs'].append(value)
        else:
            value = _clean(_node_text(node))
            if value:
                current['paragraphs'].append(value)
    if current['title'] or current['paragraphs'] or current['bullets']:
        sections.append(current)
    return sections


def _sentences(value):
    parts = re.split(r'(?<=[。！？!?；;])\s*|\n+', _clean(value))
    return [part.strip() for part in parts if len(part.strip()) >= 8]


def _terms(title, text):
    candidates = []
    for part in re.split(r'[的与和及：:、，,（）()/\s]+', str(title or '')):
        part = part.strip()
        if len(part) >= 2 and not part.isdigit():
            candidates.append(part)
    for match in re.finditer(r'[A-Za-z][A-Za-z0-9⁺⁻+/.-]{2,}', str(title or '')):
        candidates.append(match.group(0))
    for match in re.finditer(r'\d+(?:\.\d+)?\s*(?:mV|mmHg|mmol|μmol|nm|μm|mm|cm|%|个|条|种|倍|秒|分钟|小时)', str(text or '')):
        candidates.append(match.group(0).strip())
    seen = set()
    result = []
    for item in sorted(candidates, key=len, reverse=True):
        key = item.casefold()
        if key in seen:
            continue
        seen.add(key)
        if item in str(text or ''):
            result.append(item)
    return result


STOP_TERMS = {'这个', '这些', '那些', '然后', '可以', '过程', '产生', '进行', '具有', '通过', '相关', '主要', '一种', '不同', '以及', '因此', '所以', '如果', '因为', '由于', '细胞', '结构', '功能', '机制', '蛋白', '分子', '膜', '信号', '途径', '反应', '实验', '技术', '课堂强调', '关系', '特点', '意义', '作用', '分类'}
TECH_SUFFIX = ('泵', '通道', '蛋白', '受体', '离子', '酶', '因子', '电位', '梯度', '膜', '基因', '分子', '复合物', '复合体', '信号', '途径', '浓度', '数量', '速率', '步骤', '机制', '抗体', '抗原', '细胞器', '小泡', '纤维', '轴突', '突触', '细胞术', '技术', '亚群', '反应', '实验', '曲线')


def _pick_term(sentence, title):
    # High precision beats coverage here. A bad blank teaches the wrong unit,
    # so only blank a term that came from the card/section title and actually
    # occurs verbatim, or a number with a unit. If neither exists, skip the
    # cloze and keep the question card instead.
    titled = [item for item in _terms(title, sentence) if 2 <= len(item) <= 10 and item not in STOP_TERMS]
    strong = [item for item in titled if item.endswith(TECH_SUFFIX) or len(item) >= 3]
    if strong:
        return strong[0]
    if titled:
        return titled[0]
    numeric = r'\d+(?:\.\d+)?\s*(?:mV|mmHg|mmol|μmol|nm|μm|mm|cm|%|个|条|种|倍|秒|分钟|小时)'
    for match in re.finditer(numeric, sentence):
        return match.group(0).strip()
    return None


def _blank(sentence, term):
    at = sentence.find(term)
    if at < 0:
        return None
    return sentence[:at] + '____' + sentence[at + len(term):]


def _short(value, limit=320):
    value = _clean(value)
    return value if len(value) <= limit else value[:limit].rstrip('，。；; ') + '…'


def _question_prompt(title):
    if re.search(r'步骤|过程|途径|顺序', title):
        return f'「{title}」的先后步骤或过程是什么？'
    if re.search(r'比较|区别|异同|不同', title):
        return f'「{title}」的关键区别是什么？'
    if re.search(r'分类|类型|种类|亚群', title):
        return f'「{title}」可分为哪几类？各有什么特点？'
    if re.search(r'定义|概念|含义', title):
        return f'「{title}」的定义是什么？'
    return f'请用自己的话说明「{title}」的核心结论或关键机制。'


def _importance(block):
    # The user's explicit star always wins; otherwise card priority (when the
    # card has metadata) decides before the legacy kind heuristic.
    if int(block.get('important') or 0):
        return 'core'
    priority = block.get('priority')
    if type(priority) is int and 1 <= priority <= 3:
        return {3: 'core', 2: 'supporting', 1: 'background'}[priority]
    kind = str(block.get('kind') or '')
    if kind in {'机制', '功能', '推导', '结构'}:
        return 'core'
    if kind in {'概念', '例题'}:
        return 'supporting'
    return 'background'


def _source_meta(store, block):
    try:
        sources = json.loads(block.get('sources') or '[]')
    except (TypeError, ValueError):
        sources = []
    for ref in sources if isinstance(sources, list) else []:
        segment_id = ref.get('segmentId') if isinstance(ref, dict) else None
        if not isinstance(segment_id, str):
            continue
        row = store.db.execute('SELECT page FROM segments WHERE id=?', (segment_id,)).fetchone()
        if not row:
            continue
        timing = store.db.execute('SELECT start,end FROM segment_times WHERE segment_id=?', (segment_id,)).fetchone()
        page = str(row['page'] or '')
        time_label = None
        if timing and isinstance(timing['start'], (int, float)):
            start = max(0, int(timing['start']))
            time_label = f'{start // 60:02d}:{start % 60:02d}'
        return page, time_label
    return '', None


def _split_term(text):
    parts = re.split(r'[：:]', _clean(text), maxsplit=1)
    if len(parts) == 2:
        return parts[0].strip(), parts[1].strip()
    return _clean(text), ''


def _term_entries(values):
    result = []
    for value in values or []:
        if isinstance(value, dict):
            term = _clean(value.get('term'))
            meaning = _clean(value.get('meaning'))
        elif isinstance(value, str):
            term, meaning = _split_term(value)
        else:
            continue
        if term or meaning:
            result.append((term, meaning))
    return result


def _question_entries(values):
    result = []
    for value in values or []:
        if isinstance(value, dict):
            prompt = value.get('q') or value.get('question')
            answer = value.get('a') or value.get('answer')
        elif isinstance(value, (list, tuple)) and len(value) >= 2:
            prompt, answer = value[0], value[1]
        else:
            continue
        prompt, answer = _clean(prompt), _clean(answer)
        if prompt and answer:
            result.append((prompt, answer))
    return result


def _cue_entries(values):
    result = []
    for value in values or []:
        if isinstance(value, dict):
            cue = value.get('text') or value.get('cue')
        else:
            cue = value
        cue = _clean(cue)
        if cue:
            result.append(cue)
    return result


def _document_terms(doc):
    values = []
    for node in doc.get('content', []) if isinstance(doc, dict) else []:
        if node.get('type') == 'bulletList' and (node.get('attrs') or {}).get('field') == 'terms':
            values.extend(_node_text(item) for item in node.get('content', []))
    return _term_entries(values)


def _document_cues(doc):
    values = []
    for node in doc.get('content', []) if isinstance(doc, dict) else []:
        if node.get('type') != 'noteCues':
            continue
        for child in node.get('content', []):
            if child.get('type') not in {'bulletList', 'orderedList'}:
                continue
            values.extend(_node_text(item) for item in child.get('content', []))
    return _cue_entries(values)


def _details_text(node):
    return _clean('\n'.join(_node_text(child) for child in node.get('content', [])))


def _document_questions(doc):
    values = []
    collecting = False
    for node in doc.get('content', []) if isinstance(doc, dict) else []:
        kind = node.get('type')
        if kind == 'heading':
            collecting = _clean(_node_text(node)) == '自测'
            continue
        if collecting and kind == 'noteDetails' and node.get('attrs', {}).get('title') not in ('资料核对','资料分歧 · 不作考点'):
            values.append({'q': (node.get('attrs') or {}).get('title'), 'a': _details_text(node)})
    return _question_entries(values)


def _structured_fields(block, doc):
    """Prefer the card's direct fields; fall back to its rich document."""
    for child in doc.get('content', []) if isinstance(doc, dict) else []:
        if child.get('type') == 'noteDetails' and (child.get('attrs') or {}).get('title') == '复习材料':
            doc = {**doc, 'content': doc['content'] + child.get('content', [])}
            break
    questions = block.get('questions')
    cues = block.get('cues')
    terms = block.get('terms')
    return (
        _question_entries(questions) if isinstance(questions, list) else _document_questions(doc),
        _cue_entries(cues) if isinstance(cues, list) else _document_cues(doc),
        _term_entries(terms) if isinstance(terms, list) else _document_terms(doc),
    )


def _prose_text(doc):
    parts = []
    for node in doc.get('content', []) if isinstance(doc, dict) else []:
        kind = node.get('type')
        if kind in {'noteCues', 'noteDetails', 'noteFigure'}:
            continue
        if (node.get('attrs') or {}).get('field') in NON_PROSE_FIELDS:
            continue
        parts.append(_node_text(node))
    return _clean('\n'.join(parts))


def _bigrams(value):
    text = re.sub(r'[^0-9a-z一-鿿]+', '', str(value or '').casefold())
    return {text[i:i + 2] for i in range(len(text) - 1)}


def _best_sentence(prompt, text):
    sentences = _sentences(text)
    if not sentences:
        return _clean(text)
    target = _bigrams(prompt)
    return max(sentences, key=lambda sentence: len(target & _bigrams(sentence)))


def _candidates_for_block(store, block):
    try:
        doc = json.loads(block['content'])
    except (TypeError, ValueError):
        return []
    body = _clean(_node_text(doc))
    if body.startswith(FALLBACK_PREFIX) or body.startswith(OUTLINE_PREFIX):
        return []
    questions, cues, terms = _structured_fields(block, doc)
    # A rich card can be deliberately terse; its structured questions, cues and
    # terms are still worth turning into recall items.
    if len(body) < 60 and not (questions or cues or terms):
        return []
    if str(block.get('kind') or '') == '待确认':
        return []
    if str(block.get('title') or '').startswith(('课堂主题 ·', '本课图示')):
        return []
    sections = _sections(doc)
    if not sections and not (questions or cues or terms):
        return []
    page, time_label = _source_meta(store, block)
    importance = _importance(block)
    prefix = f'{block["id"]}|'
    result = []

    def add(kind, prompt, answer, explanation, source):
        prompt = _clean(prompt)
        answer = _clean(answer)
        if any(re.search(r'待确认|待核验|待核实', str(v)) for v in (prompt,answer,explanation,source)):
            return
        if not prompt or not answer:
            return
        item_id = hashlib.sha1((prefix + kind + '|' + prompt).encode('utf8')).hexdigest()[:32]
        # Clean display punctuation after computing the legacy schedule key.
        if kind == 'cloze':
            prompt = re.sub('。{2,}$', '。', prompt)
        result.append(dict(
            id=item_id, blockId=block['id'], kind=kind, prompt=_short(prompt, 500),
            answer=_short(answer, 800), explanation=_short(explanation or answer, 800),
            sourceQuote=_short(source or answer, 220), sourcePage=page,
            sourceTime=time_label, importance=importance,
        ))

    # Structured card fields come first so the kind-balanced selection below
    # prefers them over generic Markdown paraphrases.
    asked = set()
    for prompt, answer in questions:
        add('qa', prompt, answer, answer, answer)
        asked.add(_clean(prompt))
    for term, meaning in terms:
        if not term or not meaning:
            continue
        detail = f'{term}：{meaning}'
        add('cloze', f'填空：____ 指 {meaning}。', term, detail, detail)
    prose = _prose_text(doc)
    for cue in cues:
        cue = _clean(cue)
        if cue in asked:
            continue
        answer = _best_sentence(cue, prose)
        add('qa', cue, answer, answer, answer)
        asked.add(cue)

    for section in sections:
        # A card with no Markdown heading still has a usable title: the card
        # title itself. Without this fallback, single-paragraph cards would
        # silently produce no atomic items.
        title = section['title'] or str(block.get('title') or '')
        content = _clean('\n\n'.join(section['paragraphs']))
        if not content or len(content) < 20:
            continue
        sentences = _sentences(content)
        if not sentences:
            continue
        if title:
            add('qa', _question_prompt(title), ' '.join(sentences[:2]), content, sentences[0])
        for sentence in sentences:
            term = _pick_term(sentence, title)
            if not term or len(sentence) - len(term) < 8:
                continue
            blanked = _blank(sentence, term)
            if not blanked or blanked == sentence:
                continue
            add('cloze', f'填空：{blanked}', term, sentence, sentence)
            break
        if len(section['bullets']) >= 3 or re.search(r'首先|然后|接着|随后|最后|→|->', content):
            answer = '\n'.join(section['bullets']) if len(section['bullets']) >= 3 else content
            add('order', f'按顺序写出「{title or block["title"]}」的关键步骤。', answer, content, sentences[0])
        if re.search(r'比较|区别|异同|分类|类型|分为', title or content):
            add('compare', f'比较并说明「{title or block["title"]}」的关键区别。', content, content, sentences[0])
    # Keep one question and one different retrieval mode when both exist. A
    # plain qa+qa pair tests the same prose twice.
    selected = []
    seen = set()
    for kind in ('qa', 'cloze', 'order', 'compare'):
        for item in result:
            if item['kind'] != kind or item['id'] in seen:
                continue
            selected.append(item);seen.add(item['id']);break
        if len(selected) >= MAX_PER_CARD:
            break
    if len(selected) < MAX_PER_CARD:
        for item in sorted(result, key=lambda row: len(row['prompt'])):
            if item['id'] in seen:
                continue
            selected.append(item);seen.add(item['id'])
            if len(selected) >= MAX_PER_CARD:
                break
    return selected


def _row_item(row):
    return dict(
        id=row['id'], lessonId=row['lesson_id'], blockId=row['block_id'],
        kind=row['kind'], prompt=row['prompt'], answer=row['answer'],
        explanation=row['explanation'], sourceQuote=row['source_quote'],
        sourcePage=row['source_page'], sourceTime=row['source_time'],
        importance=row['importance'], state=row['state'], due=row['due'],
        stability=row['stability'], difficulty=row['difficulty'],
        reps=row['reps'], lapses=row['lapses'], lastReview=row['last_review'],
        version=row['version'], blockTitle=row.get('block_title') if isinstance(row, dict) else None,
        lessonTitle=row.get('lesson_title') if isinstance(row, dict) else None,
        courseId=row.get('course_id') if isinstance(row, dict) else None,
        courseName=row.get('course_name') if isinstance(row, dict) else None,
    )


def _select_rows(store, lesson_id=None, course_id=None, due_only=False):
    where = ['i.active=1']
    args = []
    if lesson_id:
        where.append('i.lesson_id=?')
        args.append(lesson_id)
    if course_id:
        where.append('l.course_id=?')
        args.append(course_id)
    if due_only:
        where.append('(i.due IS NULL OR i.due<=?)')
        args.append(stamp())
    sql = '''SELECT i.*, b.title AS block_title, l.title AS lesson_title,
             l.course_id AS course_id, c.name AS course_name
             FROM review_items i JOIN blocks b ON b.id=i.block_id
             JOIN lessons l ON l.id=i.lesson_id JOIN courses c ON c.id=l.course_id
             WHERE ''' + ' AND '.join(where) + ' ORDER BY i.due IS NULL, i.due, b.position, i.id'
    return store.rows(sql, tuple(args))


def list_items(store, lesson_id=None, course_id=None, due_only=False, ensure=True):
    if ensure:
        targets = []
        if lesson_id:
            targets = [lesson_id]
        elif course_id:
            targets = [row['id'] for row in store.rows("SELECT id FROM lessons WHERE course_id=? AND id NOT IN (SELECT id FROM deleted_records WHERE table_name='lessons')", (course_id,))]
        for target in targets:
            if not store.rows('SELECT 1 FROM review_items WHERE lesson_id=? AND active=1 LIMIT 1', (target,)):
                generate(store, target)
    return [_row_item(row) for row in _select_rows(store, lesson_id, course_id, due_only)]


def stats(store, lesson_id=None, course_id=None):
    items = list_items(store, lesson_id, course_id, ensure=False)
    now = stamp()
    due = [item for item in items if not item['due'] or item['due'] <= now]
    return dict(total=len(items), due=len(due), new=sum(1 for item in items if item['state'] == 'new'))


def generate(store, lesson_id):
    store.exists('lessons', lesson_id)
    rows = store.rows('''SELECT b.*, COALESCE(f.important,0) AS important, m.priority AS priority
        FROM blocks b LEFT JOIN block_flags f ON f.block_id=b.id
        LEFT JOIN card_metadata m ON m.block_id=b.id
        WHERE b.lesson_id=? AND b.id NOT IN (SELECT id FROM deleted_records WHERE table_name='blocks')
        ORDER BY b.position, b.id''', (lesson_id,))
    candidates = []
    for position, block in enumerate(rows):
        for slot, item in enumerate(_candidates_for_block(store, block)):
            candidates.append((slot, position, item))
    rank = {'core': 0, 'supporting': 1, 'background': 2}
    # Give each topic a first retrieval before spending the remaining budget
    # on a second question. UUID ordering used to omit entire topics.
    candidates.sort(key=lambda row: (row[0], rank.get(row[2]['importance'], 3), row[1]))
    selected = [item for _, _, item in candidates[:MAX_ITEMS]]
    if not selected:
        with store.db:
            store.db.execute('UPDATE review_items SET active=0 WHERE lesson_id=?', (lesson_id,))
        return dict(created=0, active=0, total=0, due=0)
    now = stamp()
    with store.db:
        store.db.execute('UPDATE review_items SET active=0 WHERE lesson_id=?', (lesson_id,))
        for item in selected:
            existing = store.db.execute('SELECT * FROM review_items WHERE id=?', (item['id'],)).fetchone()
            if existing:
                store.db.execute('''UPDATE review_items SET block_id=?,kind=?,prompt=?,answer=?,explanation=?,
                    source_quote=?,source_page=?,source_time=?,importance=?,active=1,version=version+1
                    WHERE id=?''', (item['blockId'], item['kind'], item['prompt'], item['answer'], item['explanation'],
                    item['sourceQuote'], item['sourcePage'], item['sourceTime'], item['importance'], item['id']))
            else:
                store.db.execute('''INSERT INTO review_items(id,lesson_id,block_id,kind,prompt,answer,explanation,
                    source_quote,source_page,source_time,importance,active,state,due,created)
                    VALUES(?,?,?,?,?,?,?,?,?,?,?,1,'new',?,?)''', (item['id'], lesson_id, item['blockId'], item['kind'],
                    item['prompt'], item['answer'], item['explanation'], item['sourceQuote'], item['sourcePage'],
                    item['sourceTime'], item['importance'], now, now))
    current = _select_rows(store, lesson_id=lesson_id)
    return dict(created=len(selected), active=len(current), total=len(current), due=sum(1 for row in current if not row['due'] or row['due'] <= now))


def _retrievability(elapsed_days, stability):
    if stability <= 0:
        return 0.0
    return max(0.0, min(1.0, (1 + FACTOR * max(0.0, elapsed_days) / stability) ** DECAY))


def _initial_difficulty(rating):
    return clamp(W[4] - (rating - 3) * W[5], 1, 10)


def _next_difficulty(difficulty, rating):
    value = difficulty - W[6] * (rating - 3)
    return clamp(W[7] * _initial_difficulty(4) + (1 - W[7]) * value, 1, 10)


def _next_stability(difficulty, stability, retrievability, rating):
    if rating == 1:
        return max(0.05, W[11] * difficulty ** (-W[12]) * ((stability + 1) ** W[13] - 1) * math.exp(W[14] * (1 - retrievability)))
    hard = W[15] if rating == 2 else 1.0
    easy = W[16] if rating == 4 else 1.0
    return max(0.05, stability * (1 + math.exp(W[8]) * (11 - difficulty) * stability ** (-W[9]) * (math.exp(W[10] * (1 - retrievability)) - 1) * hard * easy))


def _schedule(item, rating, now):
    reps = int(item['reps'] or 0)
    stability = float(item['stability'] or 0)
    difficulty = float(item['difficulty'] or 0)
    if reps == 0 or stability <= 0:
        stability = max(0.05, W[max(0, min(3, rating - 1))])
        difficulty = _initial_difficulty(rating)
    else:
        last = item['last_review']
        try:
            elapsed = max(0.0, (now - datetime.fromisoformat(last)).total_seconds() / 86400) if last else 0.0
        except (TypeError, ValueError):
            elapsed = 0.0
        retrievability = _retrievability(elapsed, stability)
        stability = _next_stability(difficulty, stability, retrievability, rating)
        difficulty = _next_difficulty(difficulty, rating)
    if rating == 1:
        due = now + timedelta(minutes=10)
    else:
        due = now + timedelta(days=max(0.05, stability))
    return stability, difficulty, due


def grade(store, item_id, rating):
    if rating not in {1, 2, 3, 4}:
        raise ValueError('复习评分无效')
    row = store.db.execute('SELECT * FROM review_items WHERE id=? AND active=1', (item_id,)).fetchone()
    if not row:
        raise ValueError('复习卡不存在或已失效')
    now = datetime.now(timezone.utc)
    stability, difficulty, due = _schedule(row, int(rating), now)
    lapses = int(row['lapses'] or 0) + int(rating == 1)
    state = 'review' if int(row['reps'] or 0) >= 1 else ('learning' if rating == 1 else 'review')
    with store.db:
        store.db.execute('''UPDATE review_items SET state=?,due=?,stability=?,difficulty=?,reps=reps+1,
            lapses=?,last_review=?,version=version+1 WHERE id=?''', (state, due.isoformat(), stability, difficulty,
            lapses, now.isoformat(), item_id))
        store.db.execute('INSERT INTO review_events VALUES(?,?,?,?,?,?,?,?)',
            (uid(), item_id, int(rating), now.isoformat(), row['due'], due.isoformat(), stability, difficulty))
    updated = store.db.execute('''SELECT i.*, b.title AS block_title, l.title AS lesson_title,
        l.course_id AS course_id, c.name AS course_name FROM review_items i
        JOIN blocks b ON b.id=i.block_id JOIN lessons l ON l.id=i.lesson_id
        JOIN courses c ON c.id=l.course_id WHERE i.id=?''', (item_id,)).fetchone()
    result = _row_item(dict(updated))
    result['intervalDays'] = round(max(0.0, (due - now).total_seconds() / 86400), 3)
    return result


def page(store, lesson_id, limit=5):
    store.exists('lessons', lesson_id)
    items = list_items(store, lesson_id=lesson_id, due_only=True, ensure=True)
    if not items:
        items = list_items(store, lesson_id=lesson_id, due_only=False, ensure=True)
    order = {'qa': 0, 'cloze': 1, 'compare': 2, 'order': 3}
    items.sort(key=lambda item: (0 if item['importance'] == 'core' else 1, order.get(item['kind'], 9), item['due'] or ''))
    limit = max(1, min(8, int(limit or 5)))
    selected = []
    # A five-minute page should mix a core explanation, a comparison and a
    # cloze instead of asking five near-identical questions.
    for predicate in (
        lambda item: item['importance'] == 'core' and item['kind'] == 'qa',
        lambda item: item['kind'] == 'compare',
        lambda item: item['kind'] == 'cloze',
        lambda item: True,
    ):
        for item in items:
            if item['id'] in {row['id'] for row in selected}:
                continue
            if predicate(item):
                selected.append(item)
                break
        if len(selected) >= limit:
            break
    for item in items:
        if len(selected) >= limit:
            break
        if item['id'] not in {row['id'] for row in selected}:
            selected.append(item)
    return dict(items=selected[:limit], due=stats(store, lesson_id=lesson_id)['due'])


def dispatch(store, method, p):
    if method == 'atomic.list':
        return list_items(store, p.get('lessonId'), p.get('courseId'), bool(p.get('dueOnly')), ensure=p.get('ensure', True))
    if method == 'atomic.stats':
        return stats(store, p.get('lessonId'), p.get('courseId'))
    if method == 'atomic.generate':
        return generate(store, p['lessonId'])
    if method == 'atomic.grade':
        return grade(store, p['id'], int(p['rating']))
    if method == 'atomic.page':
        return page(store, p['lessonId'], p.get('limit', 5))
    raise ValueError('不支持的原子复习操作')
