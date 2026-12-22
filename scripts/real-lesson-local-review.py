"""Read-only inventories and contact sheets for auditing this user-selected lesson."""
import json
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

root=Path(__file__).resolve().parents[1]
source=root/'verification/real-lesson-20261015/source-inspection'
font=ImageFont.truetype('C:/Windows/Fonts/msyh.ttc',17)
for kind,total,columns,rows in [('slides',84,4,5),('textbook',17,3,3)]:
    per=columns*rows
    for start in range(0,total,per):
        w,h=320,255 if kind=='textbook' else 205
        canvas=Image.new('RGB',(columns*w,rows*h),'#ffffff');draw=ImageDraw.Draw(canvas)
        for i in range(start,min(start+per,total)):
            with Image.open(source/f'{kind}-{i+1:03}.png') as image:
                image.thumbnail((w-8,h-30));x=((i-start)%columns)*w;y=((i-start)//columns)*h
                canvas.paste(image,(x+(w-image.width)//2,y+25))
                draw.text((x+8,y+2),f'{kind} page {i+1}',font=font,fill='black')
        canvas.save(source/f'{kind}-contact-{start//per+1}.png')
slides=json.loads((source/'slides.json').read_text(encoding='utf8'))
(source/'slides-index.txt').write_text('\n\n'.join(f"P{p['page']:03} {p['text']}" for p in slides),encoding='utf8')
print('Created read-only source contact sheets and page index.')
