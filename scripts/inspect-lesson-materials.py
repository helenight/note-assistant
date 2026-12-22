"""Read-only inspection of user-selected lesson files, with local page previews."""
import hashlib
import json
import sys
from pathlib import Path
from docx import Document
from pypdf import PdfReader
import pypdfium2 as pdfium

source=Path(sys.argv[1]);out=Path(sys.argv[2]);out.mkdir(parents=True,exist_ok=True)
manifest=[]
names=['生物膜转运蛋白相关教学内容_分享原文.docx','教材.pdf','第四章PPT.pdf','生物膜转运蛋白相关教学内容.m4a']
for name in names:
    file=source/name
    entry={'name':file.name,'bytes':file.stat().st_size,'sha256':hashlib.sha256(file.read_bytes()).hexdigest()}
    if file.suffix=='.docx':
        doc=Document(file);paragraphs=[{'id':f'T{i+1:03}','text':p.text} for i,p in enumerate(doc.paragraphs) if p.text.strip()]
        entry.update(paragraphs=len(paragraphs),characters=sum(len(p['text']) for p in paragraphs))
        (out/'transcript.json').write_text(json.dumps(paragraphs,ensure_ascii=False,indent=2),encoding='utf-8')
        (out/'transcript.txt').write_text('\n\n'.join(p['id']+' '+p['text'] for p in paragraphs),encoding='utf-8')
    elif file.suffix=='.pdf':
        reader=PdfReader(file);pages=[{'page':i+1,'text':p.extract_text() or ''} for i,p in enumerate(reader.pages)]
        entry.update(pages=len(pages),nativeCharacters=sum(len(p['text']) for p in pages))
        label='textbook' if file.name=='教材.pdf' else 'slides'
        (out/(label+'.json')).write_text(json.dumps(pages,ensure_ascii=False,indent=2),encoding='utf-8')
        with pdfium.PdfDocument(file) as pdf:
            for i in range(len(pdf)):
                page=pdf[i]
                try:
                    scale=min(1600/max(page.get_size()),2.5)
                    bitmap=page.render(scale=scale)
                    try:bitmap.to_pil().save(out/f'{label}-{i+1:03}.png')
                    finally:bitmap.close()
                finally:page.close()
    manifest.append(entry)
(out/'manifest.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2),encoding='utf-8')
print(json.dumps(manifest,ensure_ascii=False,indent=2))
