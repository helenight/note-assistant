#!/usr/bin/env python3
"""Build a bilingual term table from a textbook's name index.

The index pages list  中文术语  English term  page[, page]  . Wrapped lines
are joined before splitting. No OCR and no model calls: pages without a text
layer simply contribute nothing.
"""
import argparse
import json
import re
from pathlib import Path

from pypdf import PdfReader

RUNNING = re.compile(r'中英文名词对照索引\s*中英文名词对照索引|中英文名词对照索引')
SPACES = re.compile(r'[   \xa0]')
PAGES_TAIL = re.compile(r'([0-9]{1,3}(?:[,，]\s?[0-9]{1,3})*)\s*$')
CJK = re.compile(r'[一-鿿]')
# Spread headers repeat both printed page numbers, e.g. "412 413".
SPREAD_HEADER = re.compile(r'^[0-9]{1,3}(?:\s+[0-9]{1,3})+$')
# English halves may keep full-width commas or spaces from the typesetting.
LATIN_ONLY = re.compile(r'^[\x20-\x7e　，、’‘]*$')
SEPARATOR = ' 　'


def is_page_number(line):
    return bool(re.fullmatch(r'[0-9]{1,3}(?:[,，]\s?[0-9]{1,3})*', line))


def entries_from(pages):
    """Yield (raw, page) for each index entry, joining wrapped lines."""
    buffer, page = '', None
    for number, lines in pages:
        for line in lines:
            line = SPACES.sub(' ', RUNNING.sub('', line)).strip()
            if not line or SPREAD_HEADER.match(line):
                continue
            if is_page_number(line):
                if buffer:
                    yield f'{buffer} {line}', number
                    buffer = ''
                continue
            buffer = f'{buffer} {line}'.strip()
            tail = PAGES_TAIL.search(buffer)
            if tail and not buffer.endswith(','):
                yield buffer, number
                buffer = ''
    if buffer.strip():
        yield buffer, page


def split_entry(raw):
    tail = PAGES_TAIL.search(raw)
    if not tail:
        return None
    body = raw[:tail.start()].strip(' ，,')
    pages = [int(value) for value in re.findall(r'[0-9]{1,3}', tail.group(1))]
    if not body:
        return None
    if not CJK.search(body):
        # English-only headword ("glial cell"): the whole body is the term.
        return {'term': body, 'zh': '', 'pages': pages}
    # The English half starts at the first position whose remainder is ASCII.
    cut = None
    for index in range(1, len(body)):
        if body[index - 1] not in SEPARATOR or body[index] in SEPARATOR:
            continue
        if LATIN_ONLY.match(body[index:]):
            cut = index
            break
    if cut is None:
        # "α 僵直  α-rigidity": the English half may start with a Greek letter,
        # which LATIN_ONLY rejects, so fall back to the last CJK-free suffix.
        for index in range(len(body) - 1, 0, -1):
            if body[index - 1] in SEPARATOR and not CJK.search(body[index:]):
                cut = index
                break
    if cut is None:
        term, zh = body, ''
    else:
        term, zh = body[cut:].strip(), body[:cut].strip()
    # "肌钙蛋白 C  troponin C" — a lone capital after Chinese belongs to the
    # Chinese half, not to the start of the English name.
    lead = re.match(r'^([A-Za-z])\s+(?=[A-Za-z])', term)
    if lead and zh and CJK.search(zh[-1]) and lead.group(1) not in zh.split():
        zh = f'{zh} {lead.group(1)}'
        term = term[lead.end():].strip()
    # The index groups entries under "A", "B"…; that marker is dropped unless
    # the letter is part of the term itself ("G 蛋白", "C 肽", "C 型…").
    first = zh.split(' ')[0] if zh else ''
    if re.fullmatch(r'[A-Za-z]', first) and not re.match(
            rf'^{re.escape(first)}(?:\s|-|$)', term, re.IGNORECASE):
        zh = zh.split(' ', 1)[1] if ' ' in zh else ''
    # "α 僵直 α-rigidity" leaves a stray Greek token between the halves.
    tokens = zh.split()
    if len(tokens) > 1 and re.fullmatch(r'[α-ωΑ-Ω]', tokens[-1]):
        zh = ' '.join(tokens[:-1])
        term = f'{tokens[-1]}{term}'
    term = re.sub(r'\s*[,，]\s*', ', ', term)
    term = re.sub(r'(?<=[A-Za-z0-9]) -(?=[A-Za-z])', '-', term)
    term = re.sub(r'\s+', ' ', term).strip(' -，,')
    zh = re.sub(r'\s+', ' ', zh).strip(' -，,')
    if not re.search(r'[A-Za-z]', term):
        return None
    return {'term': term, 'zh': zh, 'pages': pages}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('pdf')
    parser.add_argument('--out', required=True)
    parser.add_argument('--course', default='')
    parser.add_argument('--from', dest='start', type=int, required=True)
    parser.add_argument('--to', dest='end', type=int, required=True)
    args = parser.parse_args()
    reader = PdfReader(args.pdf)
    pages = []
    for number in range(args.start, args.end + 1):
        try:
            text = reader.pages[number - 1].extract_text() or ''
        except Exception:
            continue
        pages.append((number, [line.strip() for line in text.split('\n') if line.strip()]))
    seen = {}
    rejected = 0
    for raw, page in entries_from(pages):
        parsed = split_entry(raw)
        if not parsed:
            rejected += 1
            continue
        key = parsed['term'].lower()
        if key in seen:
            seen[key]['bookPages'] = sorted(set(seen[key]['bookPages'] + parsed['pages']))
            if not seen[key]['zh'] and parsed['zh']:
                seen[key]['zh'] = parsed['zh']
            continue
        seen[key] = {'term': parsed['term'], 'zh': parsed['zh'],
                     'source': Path(args.pdf).name, 'page': page,
                     'bookPages': parsed['pages']}
    terms = sorted(seen.values(), key=lambda item: item['term'].lower())
    result = {'version': 2, 'course': args.course, 'documents': [
        {'file': Path(args.pdf).name, 'pages': args.end - args.start + 1}], 'terms': terms}
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf8')
    print(f'{out} ({len(terms)} terms, {rejected} unparsed entries)')
    for term in terms[:5]:
        print(f"  {term['zh']} | {term['term']} | {term['bookPages']}")


if __name__ == '__main__':
    main()
