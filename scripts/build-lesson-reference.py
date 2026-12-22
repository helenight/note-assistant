import json
from pathlib import Path
from docx import Document
from docx.shared import Inches,Pt,RGBColor
from docx.oxml import OxmlElement
from docx.oxml.ns import qn

root=Path(__file__).resolve().parents[1];data=json.loads((root/'verification/lesson-membrane/reference-note.json').read_text(encoding='utf-8'))
out=root/'output/lesson-membrane';out.mkdir(parents=True,exist_ok=True)
doc=Document();section=doc.sections[0];section.page_width=Inches(8.5);section.page_height=Inches(11)
section.top_margin=section.bottom_margin=Inches(.7);section.left_margin=section.right_margin=Inches(.75)
for name in ['Normal','Title','Heading 1','Heading 2','List Bullet']:
    style=doc.styles[name];style.font.name='Microsoft YaHei';style.element.rPr.rFonts.set(qn('w:eastAsia'),'Microsoft YaHei')
    style.font.size=Pt(11);style.font.color.rgb=RGBColor.from_string('1F2937')
    style.paragraph_format.space_after=Pt(6);style.paragraph_format.line_spacing=1.15
doc.styles['Title'].font.size=Pt(23);doc.styles['Title'].font.color.rgb=RGBColor(0,0,0)
doc.styles['Heading 1'].font.size=Pt(15);doc.styles['Heading 1'].font.color.rgb=RGBColor.from_string('225C63')
doc.styles['Heading 1'].paragraph_format.space_before=Pt(13)
doc.add_paragraph(data['title'],'Title');doc.add_paragraph('细胞生物学  第四章  2026年10月13日')
doc.add_paragraph(data['intro']);doc.add_paragraph(data['scope'])
for s in data['sections']:
    doc.add_heading(s['title'],level=1)
    for text in s.get('text',[]):doc.add_paragraph(text,'List Bullet' if s['title'] in ['十四 复习摘要','十五 自测题与参考要点','十六 保留的资料疑点'] else 'Normal')
    if 'table' in s:
        t=s['table'];table=doc.add_table(rows=1,cols=len(t['headers']));table.style='Light Shading Accent 1'
        repeat=OxmlElement('w:tblHeader');table.rows[0]._tr.get_or_add_trPr().append(repeat)
        for cell,text in zip(table.rows[0].cells,t['headers']):cell.text=text
        for row in t['rows']:
            cells=table.add_row().cells
            for cell,text in zip(cells,row):cell.text=text
        for row in table.rows:
            for cell in row.cells:
                for p in cell.paragraphs:
                    p.paragraph_format.space_after=Pt(4)
                    for run in p.runs:run.font.size=Pt(10)
    if s.get('source'):
        p=doc.add_paragraph('出处 '+s['source'])
        for run in p.runs:run.font.size=Pt(9);run.font.color.rgb=RGBColor.from_string('64748B')
footer=section.footer.paragraphs[0];footer.alignment=2;footer.add_run('物质的跨膜运输  ·  ')
field=OxmlElement('w:fldSimple');field.set(qn('w:instr'),'PAGE');footer._p.append(field)
for run in footer.runs:run.font.size=Pt(9)
file=out/'物质的跨膜运输课程笔记.docx';doc.save(file)
# A readable HTML counterpart makes the source index and formulas viewable in
# the app even on systems without Word.
import html
parts=[f'<h1>{html.escape(data["title"])}</h1>',f'<p>{html.escape(data["intro"])}</p>',f'<p class="scope">{html.escape(data["scope"])}</p>']
for s in data['sections']:
    parts.append('<h2>'+html.escape(s['title'])+'</h2>');parts.extend('<p>'+html.escape(x)+'</p>' for x in s.get('text',[]))
    if 'table' in s:
        t=s['table'];parts.append('<table><thead><tr>'+''.join('<th>'+html.escape(x)+'</th>' for x in t['headers'])+'</tr></thead><tbody>'+''.join('<tr>'+''.join('<td>'+html.escape(x)+'</td>' for x in row)+'</tr>' for row in t['rows'])+'</tbody></table>')
    if s.get('source'):parts.append('<p class="source">出处 '+html.escape(s['source'])+'</p>')
(out/'物质的跨膜运输课程笔记.html').write_text('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>'+data['title']+'</title><style>body{font:17px/1.85 "Microsoft YaHei",sans-serif;max-width:920px;margin:40px auto;color:#25313b;padding:0 24px}h1{font-size:30px}h2{font-size:23px;color:#225c63;margin-top:32px}table{border-collapse:collapse;width:100%;font-size:15px}td,th{border:1px solid #ccd5d9;padding:10px;text-align:left}th{background:#e8f0f1}.source,.scope{font-size:14px;color:#667680}@media print{body{font-size:10.5pt;margin:0}h2{break-after:avoid}tr{break-inside:avoid}}</style>'+''.join(parts)+'</html>',encoding='utf-8')
lines=json.loads((root/'.test-artifacts/lesson-reference/transcript-lines.json').read_text(encoding='utf-8'))
(out/'课堂转写原文索引.txt').write_text('\n'.join(x['id']+' '+x['text'] for x in lines),encoding='utf-8')
print(str(file))
