"""Convert AI note Markdown into editable blocks, tables and native math nodes."""
import re
try:
    from . import math_document
except ImportError:
    import math_document


# AI writers often emit LaTeX-ish inline markers without `$...$` (CO_{2},
# Ca^{2+}) or plain Markdown emphasis. They are formatting, not literal text:
# turn them into native Tiptap marks so the editor, HTML and Word exports all
# render them instead of showing `_{2}` on the card.
_INLINE_PATTERNS = [
    (re.compile(r'\*\*(.+?)\*\*', re.S), 'bold'),
    (re.compile(r'(?<![\w*])\*(?!\*)(.+?)(?<!\*)\*(?!\*)', re.S), 'italic'),
    (re.compile(r'(?<![\w])_(?!\{)(.+?)_(?![\w])', re.S), 'italic'),
    (re.compile(r'_\{([^{}\n]+)\}'), 'subscript'),
    (re.compile(r'\^\{([^{}\n]+)\}'), 'superscript'),
    (re.compile(r'`([^`\n]+)`'), 'code'),
]
_INLINE_HTML = re.compile(r'<(sub|sup|em|i|strong|b|u|s)>(.*?)</\1>', re.I | re.S)
_HTML_MARKS = {'sub': 'subscript', 'sup': 'superscript', 'em': 'italic', 'i': 'italic',
               'strong': 'bold', 'b': 'bold', 'u': 'underline', 's': 'strike'}
_MATH_SCRIPT = re.compile(r'^([_^])\{?([0-9+\-=()]+)\}?$')


def _text_node(text, marks):
    node = {'type': 'text', 'text': text}
    if marks:
        node['marks'] = [{'type': mark} for mark in marks]
    return node


def _merge_inline(nodes):
    merged = []
    for node in nodes:
        if (node.get('type') == 'text' and merged and merged[-1].get('type') == 'text'
                and merged[-1].get('marks') == node.get('marks')):
            merged[-1]['text'] += node['text']
        else:
            merged.append(node)
    return merged


def _inline_nodes(text, marks=()):
    if not text:
        return []
    if 'code' in marks:
        return [_text_node(text, marks)]
    best = None
    for pattern, kind in _INLINE_PATTERNS:
        match = pattern.search(text)
        if match and (best is None or match.start() < best[0].start()):
            best = (match, kind)
    for match in _INLINE_HTML.finditer(text):
        if best is None or match.start() < best[0].start():
            best = (match, 'html')
            break
    if best is None:
        return [_text_node(text, marks)]
    match, kind = best
    out = []
    if match.start():
        out.append(_text_node(text[:match.start()], marks))
    if kind == 'html':
        mark = _HTML_MARKS.get(match.group(1).lower())
        inner = match.group(2)
        out.extend(_inline_nodes(inner, marks + ((mark,) if mark else ())) if mark else [_text_node(inner, marks)])
    elif kind in {'subscript', 'superscript'}:
        out.append(_text_node(match.group(1), marks + (kind,)))
    else:
        out.extend(_inline_nodes(match.group(1), marks + (kind,)))
    out.extend(_inline_nodes(text[match.end():], marks))
    return _merge_inline(out)


def inline(text):
    nodes = []
    for block in math_document.text_document(text)['content']:
        if block['type'] == 'blockMath':
            nodes.append(dict(type='inlineMath', attrs=block['attrs']))
        elif block['type'] == 'paragraph':
            for node in block.get('content', []):
                if node.get('type') == 'text':
                    nodes.extend(_inline_nodes(node.get('text', '')))
                else:
                    nodes.append(node)
        else:
            nodes.append(block)
    return _merge_inline(nodes)


def normalize_content(node):
    """Split legacy plain-text markers in an already-saved rich document.

    Old cards stored `CO_{2}` and `*italic*` as plain text. This read-side
    conversion makes exports and the editor use native marks without rewriting
    the database. Marked text is left untouched so links/code keep their attrs.
    Some old cards also saved a malformed `CO$_2$` as an inlineMath node whose
    LaTeX is only `_2`; turn that orphan script into the matching native mark.
    Top-level `attrs` (including `field`) and container nodes such as
    `noteCues` are preserved; only their inline text is normalized.
    """
    if isinstance(node, dict) and node.get('type') == 'inlineMath':
        latex = str((node.get('attrs') or {}).get('latex') or '').strip()
        match = _MATH_SCRIPT.match(latex)
        if match:
            mark = 'subscript' if match.group(1) == '_' else 'superscript'
            return _text_node(match.group(2), (mark,))
        return node
    if not isinstance(node, dict) or node.get('type') in {'text', 'blockMath', 'noteFigure', 'codeBlock'}:
        return node
    content = []
    for child in node.get('content', []):
        if isinstance(child, dict) and child.get('type') == 'text' and not child.get('marks'):
            pieces = _inline_nodes(child.get('text', ''))
            if len(pieces) == 1 and pieces[0].get('text') == child.get('text') and not pieces[0].get('marks'):
                content.append(child)
            else:
                content.extend(pieces)
        else:
            content.append(normalize_content(child))
    if 'content' in node:
        return {**node, 'content': content}
    return node


def cells(line):
    values=[];value='';math=False;escaped=False
    line=line.strip()
    if line.startswith('|'):line=line[1:]
    if line.endswith('|') and not line.endswith(r'\|'):line=line[:-1]
    for c in line:
        if c=='|' and not math and not escaped:values.append(value.strip());value='';continue
        if c=='$' and not escaped:math=not math
        if c=='|' and escaped:value=value[:-1]
        value+=c;escaped=c=='\\' and not escaped
    values.append(value.strip());return values


def document(text):
    lines=text.splitlines();blocks=[];i=0
    while i<len(lines):
        line=lines[i]
        if i+1<len(lines) and '|' in line and re.fullmatch(r'\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*',lines[i+1]):
            header=cells(line);rows=[dict(type='tableRow',content=[dict(type='tableHeader',content=[dict(type='paragraph',content=inline(c))]) for c in header])];i+=2
            while i<len(lines) and lines[i].strip().startswith('|') and len(cells(lines[i]))==len(header):
                rows.append(dict(type='tableRow',content=[dict(type='tableCell',content=[dict(type='paragraph',content=inline(c))]) for c in cells(lines[i])]));i+=1
            blocks.append(dict(type='table',content=rows));continue
        if line.strip().startswith(chr(96)*3):
            body=[];i+=1
            while i<len(lines) and not lines[i].strip().startswith(chr(96)*3):body.append(lines[i]);i+=1
            blocks.append(dict(type='codeBlock',content=[dict(type='text',text='\n'.join(body))]));i+=1;continue
        if line.strip().startswith(('$$',r'\[')):
            body=[line];marker='$$' if line.strip().startswith('$$') else r'\]'
            if not (line.strip().endswith(marker) and len(line.strip())>len(marker)):
                i+=1
                while i<len(lines):
                    body.append(lines[i])
                    if lines[i].strip().endswith(marker):break
                    i+=1
            blocks.extend(math_document.text_document('\n'.join(body))['content']);i+=1;continue
        heading=re.match(r'^#{1,6}\s+(.+)',line)
        bullet=re.match(r'^\s*([-*•]|\d+[.)、])\s+(.+)',line)
        if heading:blocks.append(dict(type='heading',attrs={'level':2},content=inline(heading.group(1))))
        elif bullet:
            kind='orderedList' if bullet.group(1)[0].isdigit() else 'bulletList';item=dict(type='listItem',content=[dict(type='paragraph',content=inline(bullet.group(2)))])
            if blocks and blocks[-1]['type']==kind:blocks[-1]['content'].append(item)
            else:blocks.append(dict(type=kind,content=[item]))
        elif line.strip():blocks.append(dict(type='paragraph',content=inline(line)))
        i+=1
    return dict(type='doc',content=blocks or [dict(type='paragraph')])
