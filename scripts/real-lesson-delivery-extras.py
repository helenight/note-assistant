"""Make companion exports from the application's actual output, without rewriting content."""
import json,sys
import xml.etree.ElementTree as ET
from pathlib import Path
root=Path(__file__).resolve().parents[1];out=Path(sys.argv[1]).resolve() if len(sys.argv)>1 else root/'output/real-lesson-20261015'
data=json.loads((out/'lesson.json').read_text(encoding='utf8'));notes=json.loads((out/'notes-result.json').read_text(encoding='utf8'))
sources={s['id']:m['name']+' · '+s['page'] for m in data['materials'] for s in m['segments']}
(out/'复习摘要·应用原稿.md').write_text('# 应用自动生成的复习摘要\n\n'+'\n\n'.join('## '+s['title']+'\n\n'+s['text']+'\n\n出处：'+'；'.join(sources.get(key,key) for key in s['sourceIds']) for s in notes['summary']),encoding='utf8')
tree=ET.parse(out/'跨膜运输·应用自动生成原稿.mm');ids={b['id'] for b in data['blocks']};changed=[]
for node in tree.iter('node'):
    link=node.get('LINK','')
    if link.startswith('note-assistant://card/'):
        key=link.rsplit('/',1)[-1]
        if key in ids:node.set('LINK',(out/'笔记预览.html').as_uri()+'#card-'+key);changed.append(key)
tree.write(out/'课程导图·跳转本次卡片.mm',encoding='utf-8',xml_declaration=True)
assert set(changed)==ids
audio=json.loads((out/'audio-transcription.json').read_text(encoding='utf8'))
def stamp(seconds):
    value=round(seconds*1000);h,value=divmod(value,3600000);m,value=divmod(value,60000);s,ms=divmod(value,1000)
    return f'{h:02}:{m:02}:{s:02},{ms:03}'
timed=[s for s in audio['segments'] if s.get('end',0)>s.get('start',0)]
(out/'录音核对转写.srt').write_text('\n\n'.join(str(i+1)+'\n'+stamp(s['start'])+' --> '+stamp(s['end'])+'\n'+s['text'] for i,s in enumerate(timed))+'\n',encoding='utf-8-sig')
print(json.dumps({'mindMapLinkedCards':len(changed),'originalMindMapUnchanged':True,'summaryItems':len(notes['summary'])},ensure_ascii=False))
