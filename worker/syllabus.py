"""Align a classroom transcript with the textbook's own outline.

The textbook already states the knowledge structure: chapter → 节 → 一、… →
（一）… . Rather than inventing units from pauses, the transcript is matched to
those headings by content, keeping the spoken order (a monotonically increasing
unit index), so every line lands under the section the teacher was actually
covering.
"""
import re

SECTION = re.compile(r'^(第[一二三四五六七八九十]+节)\s*(.*)$')
POINT = re.compile(r'^([一二三四五六七八九十]+)、\s*(.*)$')
SUB = re.compile(r'^（([一二三四五六七八九十]+)）\s*(.*)$')
HEADER_TAIL = re.compile(r'\s\d{1,3}\s*$')
STOP = {'我们', '大家', '这个', '那个', '就是', '可以', '所以', '那么', '然后', '因为', '如果',
        '这样', '一下', '时候', '一个', '进行', '通过', '以及', '对于', '没有', '不是', '什么'}


SECTION = re.compile(r'^(第[一二三四五六七八九十]+节)\s*(.*)$')
POINT = re.compile(r'^([一二三四五六七八九十]+)、\s*(.*)$')
SUB = re.compile(r'^（([一二三四五六七八九十]+)）\s*(.*)$')
NUMBER = re.compile(r'^(\d+)[.．、]\s*(.*)$')
PAREN_NUM = re.compile(r'^（(\d+)）\s*(.*)$')
CIRCLED = re.compile(r'^([①②③④⑤⑥⑦⑧⑨⑩])\s*(.*)$')
HEADER_TAIL = re.compile(r'\s\d{1,3}\s*$')


def _heading_like(line):
    """Short, standalone lines are headings; numbered sentences are body lists."""
    if not line or len(line) > 48: return False
    if HEADER_TAIL.search(line): return False
    if re.search(r'[。！？；]', line): return False
    return True


def parse_tree(texts):
    """All textbook heading units, including parents, in reading order."""
    units, stack, section, current = [], {}, None, None
    seen_headings = set()
    for page_index, text in enumerate(texts):
        for raw in (text or '').splitlines():
            line = re.sub(r'\s+', ' ', raw.strip())
            if not line: continue
            if len(line) <= 48 and not HEADER_TAIL.search(line):
                found = SECTION.match(line)
                if found:
                    section = (found.group(1) + ' ' + found.group(2).strip()).strip()
                    stack, current = {}, None
                    seen_headings = set()
                    unit = {'section': section, 'title': section, 'path': section, 'level': 1, 'page': page_index, 'text': '', 'parent': None}
                    units.append(unit); stack[1] = unit; current = unit
                    continue
                parent = max(stack) if stack else None
                heading = None
                if section and parent and POINT.match(line):
                    found = POINT.match(line); heading = (found.group(1) + '、' + found.group(2).strip(), 2)
                elif section and SUB.match(line):
                    found = SUB.match(line); heading = ('（' + found.group(1) + '）' + found.group(2).strip(), 3)
                elif section and PAREN_NUM.match(line):
                    found = PAREN_NUM.match(line); heading = ('（' + found.group(1) + '）' + found.group(2).strip(), 5)
                elif section and NUMBER.match(line):
                    found = NUMBER.match(line); heading = (found.group(1) + '. ' + found.group(2).strip(), 4)
                elif section and CIRCLED.match(line):
                    found = CIRCLED.match(line); heading = (found.group(1) + found.group(2).strip(), 6)
                if heading and _heading_like(line):
                    title, level = heading
                    key = (section, title)
                    if key in seen_headings:
                        continue
                    seen_headings.add(key)
                    parent_unit = next((stack[l] for l in sorted(stack, reverse=True) if l < level), None)
                    relative = (parent_unit['title'] + ' / ' + title) if parent_unit and parent_unit.get('level', 1) > 1 else title
                    path = ((section + ' / ' + relative) if section else relative)
                    for l in list(stack):
                        if l >= level: del stack[l]
                    unit = {'section': section, 'title': relative, 'leaf': title, 'path': path, 'level': level, 'page': page_index, 'text': '', 'parent': parent_unit['path'] if parent_unit else None}
                    units.append(unit); stack[level] = unit; current = unit
                    continue
            if current: current['text'] += line + '\n'
    unique, seen = [], set()
    for unit in units:
        key = (unit.get('section'), unit['path'])
        if key in seen: continue
        seen.add(key); unique.append(unit)
    return unique


def parse(texts):
    """Leaf units from the textbook's heading tree, in reading order."""
    units = parse_tree(texts)
    parents = {unit['parent'] for unit in units if unit.get('parent')}
    return [unit for unit in units if unit['path'] not in parents]


def _terms(value):
    found, run = set(), ''
    for char in value:
        if '一' <= char <= '鿿':
            run += char
        else:
            if len(run) >= 2:
                found |= {run[i:i + 2] for i in range(len(run) - 1)}
            run = ''
    if len(run) >= 2:
        found |= {run[i:i + 2] for i in range(len(run) - 1)}
    return found - STOP


def sections(texts):
    """Top-level 第X节 headings with the text that belongs to them."""
    found, current = [], None
    for text in texts:
        for raw in (text or '').split('\n'):
            line = raw.strip()
            if not line or HEADER_TAIL.search(line): continue
            line = re.sub(r'\s+', ' ', line)
            match = SECTION.match(line)
            if match and len(line) <= 60:
                current = {'title': match.group(1) + ' ' + match.group(2).strip(), 'text': '', 'keys': set()}
                found.append(current); continue
            if current: current['text'] += line + '\n'
    unique, seen = [], set()
    for unit in found:
        if unit['title'] in seen: continue
        seen.add(unit['title']); unique.append(unit)
    return unique


def _keys(unit):
    """Distinctive words of a heading, used to recognise the teacher naming it."""
    words = re.findall(r'[一-鿿]{2,6}', unit['title'].split('/')[-1])
    return {word for word in words if word not in STOP and word not in {'心肌细胞', '心肌', '细胞'}}


def _score(span_text, unit, unit_terms, idf):
    """Cosine overlap plus a bonus when the teacher names this heading."""
    marks = _terms(span_text)
    if not marks or not unit_terms: return 0.0
    shared = sum(idf.get(mark, 1.0) for mark in marks & unit_terms)
    denom = (sum(idf.get(mark, 1.0) for mark in marks) ** .5) * (sum(idf.get(mark, 1.0) for mark in unit_terms) ** .5)
    value = shared / denom if denom else 0.0
    named = sum(1 for word in unit['keys'] if word in span_text)
    return value + .6 * named


def align(spans, units):
    """Return one unit index per span, non-decreasing, units may be skipped."""
    if not units: return [None] * len(spans)
    unit_terms = [_terms((unit['title'] + '\n' + unit['text'])) for unit in units]
    seen = {}
    for terms in unit_terms:
        for mark in terms: seen[mark] = seen.get(mark, 0) + 1
    total = max(1, len(unit_terms))
    idf = {mark: 1.0 + (total / count) for mark, count in seen.items()}
    for unit in units:
        unit['keys'] = _keys(unit)
    table = [[_score(span['text'] or '', unit, unit_terms[index], idf) for index, unit in enumerate(units)] for span in spans]
    n, k = len(spans), len(unit_terms)
    prefix = [[0.0] * (n + 1) for _ in range(k)]
    for u in range(k):
        row, acc = prefix[u], 0.0
        for i in range(n):
            acc += table[i][u]; row[i + 1] = acc
    best = [[float('-inf')] * (n + 1) for _ in range(k + 1)]
    back = [[0] * (n + 1) for _ in range(k + 1)]
    best[0][0] = 0.0
    for u in range(1, k + 1):
        for i in range(n + 1):
            if best[u - 1][i] > best[u][i]:
                best[u][i] = best[u - 1][i]; back[u][i] = i
            for t in range(i):
                if best[u - 1][t] == float('-inf'): continue
                value = best[u - 1][t] + (prefix[u - 1][i] - prefix[u - 1][t])
                if value > best[u][i]:
                    best[u][i] = value; back[u][i] = t
    result, i, u = [None] * n, n, k
    while u > 0:
        t = back[u][i]
        if t < i:
            for index in range(t, i): result[index] = u - 1
        i, u = t, u - 1
    return result


def rank(text, units):
    """Textbook units that best match a block of text, best first."""
    unit_terms = [_terms(unit['title'] + '\n' + unit['text']) for unit in units]
    seen = {}
    for terms in unit_terms:
        for mark in terms:
            seen[mark] = seen.get(mark, 0) + 1
    total = max(1, len(unit_terms))
    idf = {mark: 1.0 + (total / count) for mark, count in seen.items()}
    for unit in units:
        unit['keys'] = _keys(unit)
    return sorted(((_score(text, unit, unit_terms[index], idf), index) for index, unit in enumerate(units)), reverse=True)


def align_span_titles(spans, units):
    """Textbook path (节 / 一、… /（一）…) for every span."""
    mapping = align(spans, units)
    titles = []
    for unit_index in mapping:
        if unit_index is None:
            titles.append(None); continue
        unit = units[unit_index]
        titles.append(unit.get('path') or (('%s / %s' % (unit['section'], unit['title'])) if unit.get('section') else unit['title']))
    return titles
