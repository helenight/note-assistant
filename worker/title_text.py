"""Deterministic short card titles for old and new notes.

Model topic titles are supposed to be labels, but some are a term followed by
its definition. Reading a saved card applies this function without rewriting
the database, so existing notes display cleanly; new generations are already
normalized before they reach the writer.
"""
import re

_PUNCT = re.compile(r'[，,。；;：:！？!?]')
_GENERIC = re.compile(r'^(?:概念|结构|功能|机制|过程|分类|特点|作用|定义|原理|总结|概述|概念与组成|结构与功能|功能与结构|机制与过程|过程与机制|分类与特点|课堂知识|课堂补充|补充|其他|无)$')
_LEADING = re.compile(r'^(?:第[一二三四五六七八九十0-9]+[节章][、.．]?\s*|[一二三四五六七八九十]+[、.．]\s*|\d+[、.．]\s*|[（(][一二三四五六七八九十0-9]+[）)]\s*|[①②③④⑤⑥⑦⑧⑨⑩]\s*)')
_SENTENCE_START = re.compile(r'^(?:由于|当|如果|若|因为|所以|其|这|该|可|能|通过|引起|导致|参与|调节|是|为)')
_QUOTE_PAIRS = {'"': '"', "'": "'", '“': '”', '‘': '’', '《': '》'}


def _strip_outer_quotes(value):
    text = value.strip()
    if len(text) >= 2 and _QUOTE_PAIRS.get(text[0]) == text[-1]:
        return text[1:-1].strip()
    return text


def _clean(value):
    text = str(value or '').replace(' ', ' ')
    text = re.sub(r'\s+', ' ', text).strip()
    text = _strip_outer_quotes(text)
    return _LEADING.sub('', text).strip()


def _sentence_part(value):
    parts = [part.strip() for part in _PUNCT.split(value) if part.strip()]
    return parts[0] if parts else value.strip()


def _strip_definition(value):
    at = re.search(r'\s', value)
    if not at:
        return value
    first = value[:at.start()].strip()
    rest = value[at.start():].strip()
    if len(first) < 2 or len(first) > 20 or rest.startswith('的'):
        return value
    if rest.startswith(first[:2]) or _SENTENCE_START.match(rest):
        return first
    return value


def _trim_tail(value):
    value = re.sub(r'[，,。；;：:、\s]+$', '', value)
    return re.sub(r'(?:的|与|和|及)$', '', value).strip()


def short_title(value, max_length=28):
    raw = _clean(value)
    if not raw:
        return ''
    if len(raw) <= max_length:
        return raw
    if '·' in raw:
        parts = [_clean(part) for part in re.split(r'\s*·\s*', raw) if _clean(part)]
        if len(parts) > 1:
            last = parts[-1]
            if last and not _GENERIC.match(last) and len(last) <= max_length:
                raw = last
            else:
                first = _strip_definition(_sentence_part(parts[0]))
                raw = first if first and not _GENERIC.match(first) else (last or parts[0])
    raw = _strip_definition(_sentence_part(raw))
    if len(raw) > max_length:
        first = raw.split(None, 1)[0]
        if 2 <= len(first) <= max_length:
            raw = first
    if len(raw) > max_length:
        cut = max_length
        for index in range(max_length, max(8, int(max_length * .6)) - 1, -1):
            if re.match(r'[的与和及对在为是，,。；;：:]', raw[index - 1]):
                cut = index
                break
        raw = raw[:cut]
    raw = _trim_tail(raw).lstrip('，,。；;：:、 ')
    if not raw or _GENERIC.match(raw):
        raw = _clean(value)[:max_length]
    return raw[:max_length].strip()


_SUBSCRIPTS = str.maketrans('0123456789+-=()', '₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎')
_SUPERSCRIPTS = str.maketrans('0123456789+-=()', '⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾')


def _unicode_script(value, table):
    return value.translate(table)


def display_title(value):
    """Plain-text title for exports: CO_{2} -> CO₂, Ca^{2+} -> Ca²⁺."""
    title = short_title(value)
    title = re.sub(r'_\{([^{}\n]+)\}', lambda m: _unicode_script(m.group(1), _SUBSCRIPTS), title)
    title = re.sub(r'\^\{([^{}\n]+)\}', lambda m: _unicode_script(m.group(1), _SUPERSCRIPTS), title)
    # Some provider titles wrap a formula in math delimiters, including the
    # malformed CO$_2$ form. Strip the dollars, then convert the simple
    # chemical-style _2 / ^2 that remains.
    title = re.sub(r'\$([^$\n]+)\$', r'\1', title)
    title = re.sub(r'(?<=[A-Za-z])_([0-9]+)', lambda m: _unicode_script(m.group(1), _SUBSCRIPTS), title)
    title = re.sub(r'(?<=[A-Za-z])\^([0-9+\-]+)', lambda m: _unicode_script(m.group(1), _SUPERSCRIPTS), title)
    title = re.sub(r'\*{1,2}([^*\n]+)\*{1,2}', r'\1', title)
    return title
