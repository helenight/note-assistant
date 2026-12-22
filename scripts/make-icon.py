"""Render the vector-native notebook identity at Windows icon sizes."""
from pathlib import Path
from PIL import Image, ImageDraw
root = Path(__file__).resolve().parents[1]
image = Image.new('RGBA', (1024, 1024))
draw = ImageDraw.Draw(image)
scale = 4
def box(values): return tuple(v * scale for v in values)
def rounded(values, radius, color): draw.rounded_rectangle(box(values), radius=radius*scale, fill=color)
def line(start, end, width, color):
    draw.line([box(start), box(end)], fill=color, width=width*scale)
    for x, y in (start, end): draw.ellipse(box((x-width/2, y-width/2, x+width/2, y+width/2)), fill=color)
rounded((8, 8, 248, 248), 52, '#e0e5ec')
rounded((43, 38, 211, 223), 22, '#245e90')
rounded((37, 31, 205, 216), 22, '#ffffff')
draw.polygon([box(point) for point in [(164,31),(186,31),(186,97),(175,89),(164,97)]], fill='#245e90')
line((62,60),(131,60),10,'#245e90')
for y, end in [(101,145),(131,167),(161,142)]:
    draw.ellipse(box((61,y-5,71,y+5)),fill='#245e90')
    line((85,y),(end,y),7,'#85a6c4')
rounded((57,181,147,192),5.5,'#f0c14b')
pen = Image.new('RGBA', (96*scale, 96*scale))
pd = ImageDraw.Draw(pen)
pd.rounded_rectangle(box((40,0,56,72)),radius=6*scale,fill='#24364b')
pd.polygon([box(point) for point in [(40,72),(56,72),(48,89)]],fill='#c6cfd9')
pd.polygon([box(point) for point in [(45,83),(48,89),(51,83)]],fill='#24364b')
pd.line([box((40,13)),box((56,13))],fill='#85a6c4',width=6*scale)
# Rotate around the pen's top centre, matching the SVG transform.
pen = pen.rotate(-34, resample=Image.Resampling.BICUBIC, center=box((48,0)))
image.alpha_composite(pen,box((148,112)))
image.save(root/'resources'/'icon.png')
image.save(root/'resources'/'icon.ico',sizes=[(16,16),(24,24),(32,32),(48,48),(64,64),(128,128),(256,256)])
(root/'desktop'/'icon.ico').write_bytes((root/'resources'/'icon.ico').read_bytes())
