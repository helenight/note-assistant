"""MathML to native Word equations for supported presentation math nodes."""
from xml.etree import ElementTree as ET


def omml(mathml):
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn
    if not isinstance(mathml,str) or len(mathml)>200000 or '<!DOCTYPE' in mathml.upper():raise ValueError('公式 MathML 无效')
    source=ET.fromstring(mathml)
    def element(name):return OxmlElement('m:'+name)
    def fill(parent,node):
        tag=node.tag.rsplit('}',1)[-1]
        if tag in {'math','mrow','mstyle','mpadded','mphantom','menclose','mtd','mtr'}:
            for child in node:fill(parent,child)
        elif tag=='semantics':
            if len(node):fill(parent,node[0])
        elif tag in {'mi','mn','mo','mtext','ms'}:
            run=element('r');text=element('t');text.text=''.join(node.itertext());text.set(qn('xml:space'),'preserve');run.append(text);parent.append(run)
        elif tag in {'msub','msup','msubsup'}:
            name={'msub':'sSub','msup':'sSup','msubsup':'sSubSup'}[tag];value=element(name)
            names=['e','sub'] if tag=='msub' else ['e','sup'] if tag=='msup' else ['e','sub','sup']
            if len(node)!=len(names):raise ValueError('上下标结构不完整')
            for name,child in zip(names,node):part=element(name);fill(part,child);value.append(part)
            parent.append(value)
        elif tag=='mfrac':
            if len(node)!=2:raise ValueError('分式结构不完整')
            value=element('f')
            for name,child in zip(['num','den'],node):part=element(name);fill(part,child);value.append(part)
            parent.append(value)
        elif tag in {'msqrt','mroot'}:
            value=element('rad');properties=element('radPr')
            hidden=element('degHide');hidden.set(qn('m:val'),'1' if tag=='msqrt' else '0');properties.append(hidden);value.append(properties)
            degree=element('deg');body=element('e')
            if tag=='mroot':
                if len(node)!=2:raise ValueError('根式结构不完整')
                fill(body,node[0]);fill(degree,node[1])
            else:
                for child in node:fill(body,child)
            value.extend([degree,body]);parent.append(value)
        elif tag=='mtable':
            matrix=element('m')
            for row in node:
                line=element('mr')
                for cell in row:part=element('e');fill(part,cell);line.append(part)
                matrix.append(line)
            parent.append(matrix)
        elif tag=='mspace':
            run=element('r');text=element('t');text.text=' ';run.append(text);parent.append(run)
        elif tag=='annotation':pass
        else:raise ValueError('此公式结构暂不能转换为 Word 原生公式')
    result=element('oMath');fill(result,source);return result
