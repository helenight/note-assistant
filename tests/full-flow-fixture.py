"""Write source files only; the tested application starts with an empty library."""
import json
import sys
from pathlib import Path
from docx import Document
from PIL import Image,ImageDraw,ImageFont

root=Path(sys.argv[1]);root.mkdir(parents=True,exist_ok=True)
lecture=('同学们，今天我们讲静息膜电位和膜电位随时间变化的曲线。静息膜电位以细胞外为参照，示例是-70 mV。'
         '数量级写成10^-3，注意这个负号不能丢。神经调结传递信息，这里涉及Ca2+。\n'
         '请看课件的曲线，横轴是时间（ms），纵轴是膜电位（mV）。曲线先上升到峰值，再下降；'
         '图上没有精确数值，不要推测峰值。今天只讲这两个主题，不扩展教材其他章节。')
doc=Document();doc.add_paragraph(lecture);doc.save(root/'课堂_分享原文.docx')
doc=Document();doc.add_paragraph('核对术语：神经调节传递信息，离子写作Ca²⁺。课堂给出的膜电位示例是-70 mV，数量级为10^-3。')
doc.add_paragraph('教材附录：光合作用与卡尔文循环。__REFERENCE_ONLY_TOPIC__ 是本节课未讲的扩展，不能加入课堂笔记。');doc.save(root/'教材.docx')
font=ImageFont.truetype('C:/Windows/Fonts/msyh.ttc',28);small=ImageFont.truetype('C:/Windows/Fonts/msyh.ttc',22)
im=Image.new('RGB',(1000,750),'white');d=ImageDraw.Draw(im)
d.text((170,40),'膜电位随时间变化',fill='black',font=font)
d.line([(120,590),(900,590)],fill='black',width=4);d.line([(120,590),(120,130)],fill='black',width=4)
d.line([(120,540),(310,540),(380,470),(430,280),(470,180),(520,260),(570,470),(640,570),(730,540),(890,540)],fill='#cc2244',width=5)
d.text((370,640),'时间（ms）',fill='black',font=font);d.text((20,90),'膜电位（mV）',fill='black',font=small)
d.text((220,690),'示意图：未标出精确数值',fill='black',font=small)
im.save(root/'扫描图示.pdf','PDF');im.save(root/'扫描图示.png');im.close()
(root/'损坏课件.pdf').write_bytes(b'not a pdf')
(root/'fixture.json').write_text(json.dumps(dict(lecture=lecture,excluded='__REFERENCE_ONLY_TOPIC__'),ensure_ascii=False),encoding='utf8')
