"""Render the app's actual export and report native document structure."""
from pathlib import Path
import json,zipfile
import pypdfium2 as pdfium
from PIL import Image,ImageDraw
from xml.etree import ElementTree as ET

root=Path(__file__).resolve().parents[1]/'output/lesson-membrane/app-generated'
pdf=pdfium.PdfDocument(root/'应用生成的跨膜运输知识卡片.pdf')
rows=[];thumbs=[]
for i,p in enumerate(pdf):
    text=p.get_textpage();width,height=p.get_size()
    rows.append(dict(page=i+1,words=len(text.get_text_range().strip()),width=round(width),height=round(height)))
    bitmap=p.render(scale=1.3);im=bitmap.to_pil().convert('RGB');text.close();bitmap.close();p.close()
    im.save(root/f'pdf-page-{i+1:02}.png')
    im.thumbnail((550,389));tile=Image.new('RGB',(570,414),'#d8e0e7');tile.paste(im,((570-im.width)//2,8));ImageDraw.Draw(tile).text((12,396),str(i+1),fill='black');thumbs.append(tile)
for start in range(0,len(thumbs),6):
    contact=Image.new('RGB',(570*2,414*3),'#d8e0e7')
    for i,im in enumerate(thumbs[start:start+6]):contact.paste(im,((i%2)*570,(i//2)*414))
    contact.save(root/f'pdf-contact-{start//6+1}.png')
with zipfile.ZipFile(root/'应用生成的跨膜运输知识卡片.docx') as file:
    doc=ET.fromstring(file.read('word/document.xml'))
    ns={'w':'http://schemas.openxmlformats.org/wordprocessingml/2006/main','m':'http://schemas.openxmlformats.org/officeDocument/2006/math'}
    word=dict(nativeTables=len(doc.findall('.//w:tbl',ns)),nativeFormulas=len(doc.findall('.//m:oMath',ns)))
report=dict(pages=len(pdf),landscape=all(p['width']>p['height'] for p in rows),blankPages=[p['page'] for p in rows if not p['words']],pdf=rows,word=word);pdf.close()
(root/'export-layout.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
print(json.dumps({k:v for k,v in report.items() if k!='pdf'},ensure_ascii=False))
