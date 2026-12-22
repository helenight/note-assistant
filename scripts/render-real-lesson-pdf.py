"""Render the real application's exported PDF; inspect every page via contact sheets."""
import os
import json
from pathlib import Path
import subprocess
import sys
from pypdf import PdfReader
from PIL import Image, ImageDraw, ImageFont
root=Path(__file__).resolve().parents[1];folder=Path(sys.argv[1]) if len(sys.argv)>1 else root/'output/real-lesson-20261015';out=Path(sys.argv[2]) if len(sys.argv)>2 else root/'verification/real-lesson-20261015/pdf-render';out.mkdir(parents=True,exist_ok=True)
file=folder/'跨膜运输·应用自动生成原稿.pdf';reader=PdfReader(file)
poppler=Path(os.environ.get('POPPLER_PDFTOPPM', 'pdftoppm'))
subprocess.run([str(poppler),'-r','110','-png',str(file),str(out/'poppler-page')],check=True,capture_output=True)
for i,rendered in enumerate(sorted(out.glob('poppler-page-*.png'),key=lambda p:int(p.stem.rsplit('-',1)[-1]))):
    rendered.replace(out/f'page-{i+1:02}.png')
font=ImageFont.truetype('C:/Windows/Fonts/msyh.ttc',18)
for start in range(0,len(reader.pages),6):
    contact=Image.new('RGB',(1380,1005),'#e5e9ee');draw=ImageDraw.Draw(contact)
    for i in range(start,min(start+6,len(reader.pages))):
        with Image.open(out/f'page-{i+1:02}.png') as image:
            image.thumbnail((670,292));x=((i-start)%2)*690+10;y=((i-start)//2)*335+30;contact.paste(image,(x,y));draw.text((x,y-25),f'PDF page {i+1}',font=font,fill='black')
    contact.save(out/f'contact-{start//6+1}.png')
layout={'pages':len(reader.pages),'pageSizes':[list(map(float,(p.mediabox.width,p.mediabox.height))) for p in reader.pages],'charactersByPage':[len(p.extract_text() or '') for p in reader.pages]}
(out/'layout.json').write_text(json.dumps(layout,ensure_ascii=False,indent=2),encoding='utf8');print(json.dumps(layout,ensure_ascii=False))
