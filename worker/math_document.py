"""Lossless rich math nodes; formulas remain editable LaTeX source."""
import re

PATTERN=re.compile(r'\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|(?<!\\)\$([^$\n]+?)\$|\\\(([^\n]+?)\\\)')


def text_document(text):
    blocks=[];inline=[]
    def flush():
        nonlocal inline
        blocks.append({'type':'paragraph',**({'content':inline} if inline else {})});inline=[]
    def append(value):
        lines=value.split('\n')
        for i,line in enumerate(lines):
            if i:flush()
            if line:inline.append(dict(type='text',text=line))
    cursor=0
    for match in PATTERN.finditer(text):
        append(text[cursor:match.start()]);display=match.group(1) is not None or match.group(2) is not None
        latex=next(group for group in match.groups() if group is not None)
        if len(latex)>6000:append(match.group(0))
        elif display:
            if inline:flush()
            blocks.append(dict(type='blockMath',attrs={'latex':latex.strip()}))
        else:inline.append(dict(type='inlineMath',attrs={'latex':latex.strip()}))
        cursor=match.end()
    append(text[cursor:])
    if inline or not blocks:flush()
    return dict(type='doc',content=blocks)


def formula_text(node):
    latex=node.get('attrs',{}).get('latex','')
    return '$$'+latex+'$$' if node['type']=='blockMath' else '$'+latex+'$'


def omml_latex(node):
    tag=node.tag.rsplit('}',1)[-1]
    def child(name):return next((x for x in node if x.tag.rsplit('}',1)[-1]==name),None)
    def value(name):
        item=child(name);return omml_latex(item) if item is not None else ''
    if tag.endswith('Pr'):return ''
    if tag in {'t'}:return node.text or ''
    if tag=='f':return '\\frac{'+value('num')+'}{'+value('den')+'}'
    if tag=='sSub':return value('e')+'_{'+value('sub')+'}'
    if tag=='sSup':return value('e')+'^{'+value('sup')+'}'
    if tag=='sSubSup':return value('e')+'_{'+value('sub')+'}^{'+value('sup')+'}'
    if tag=='rad':return '\\sqrt'+('['+value('deg')+']' if value('deg') else '')+'{'+value('e')+'}'
    if tag=='d':
        properties=child('dPr')
        def delimiter(name,default):
            item=next((x for x in properties if x.tag.rsplit('}',1)[-1]==name),None) if properties is not None else None
            symbol=item.get('{http://schemas.openxmlformats.org/officeDocument/2006/math}val',default) if item is not None else default
            return '\\'+symbol if symbol in {'{','}'} else symbol or '.'
        body='|'.join(omml_latex(x) for x in node if x.tag.rsplit('}',1)[-1]=='e')
        return '\\left'+delimiter('begChr','(')+body+'\\right'+delimiter('endChr',')')
    if tag=='func':return '\\operatorname{'+value('fName')+'}('+value('e')+')'
    if tag in {'nary','acc','limLow','limUpp'}:return '\\text{待确认：公式结构}'+''.join(omml_latex(x) for x in node)
    if tag in {'oMath','oMathPara','r','e','num','den','sub','sup','deg','fName'}:return ''.join(omml_latex(x) for x in node)
    return '\\text{待确认：'+tag+'公式结构}'+''.join(omml_latex(x) for x in node)


def docx_paragraph(paragraph):
    from docx.text.run import Run
    parts=[]
    for element in paragraph._p:
        tag=element.tag.rsplit('}',1)[-1]
        if tag=='r':
            run=Run(element,paragraph);text=run.text
            if text and run.font.superscript:text='^{'+text+'}'
            elif text and run.font.subscript:text='_{'+text+'}'
            parts.append(text)
        elif tag in {'oMath','oMathPara'}:parts.append('$'+omml_latex(element)+'$')
        elif tag=='hyperlink':parts.append(''.join(x.text or '' for x in element.iter() if x.tag.rsplit('}',1)[-1]=='t'))
    return ''.join(parts)


def ppt_paragraph(paragraph):
    parts=[]
    for run in paragraph.runs:
        text=run.text;properties=run._r.find('{http://schemas.openxmlformats.org/drawingml/2006/main}rPr')
        try:baseline=int(properties.get('baseline','0')) if properties is not None else 0
        except ValueError:baseline=0
        if text and baseline:text=('^{' if baseline>0 else '_{')+text+'}'
        parts.append(text)
    for node in paragraph._p.iter():
        if node.tag=='{http://schemas.openxmlformats.org/officeDocument/2006/math}oMath':parts.append('$'+omml_latex(node)+'$')
    return ''.join(parts)
