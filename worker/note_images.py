"""Durable, source-owned card illustrations. No network or model calls."""
import base64
import copy
import hashlib
import io
import json
import re
import uuid
from pathlib import Path


def initialize(s):
    (s.root/'note-images').mkdir(exist_ok=True)
    s.db.execute('''CREATE TABLE IF NOT EXISTS note_images(
      id TEXT PRIMARY KEY,lesson_id TEXT NOT NULL,segment_id TEXT NOT NULL,
      source_hash TEXT NOT NULL,source_label TEXT NOT NULL,crop TEXT NOT NULL,
      hash TEXT NOT NULL,width INTEGER NOT NULL,height INTEGER NOT NULL,path TEXT NOT NULL)''')
    s.db.execute('CREATE TABLE IF NOT EXISTS note_image_sources(material_id TEXT PRIMARY KEY,image_id TEXT NOT NULL)')
    s.db.commit()


def retain_source(s,material,segment_id):
    """Keep usable photo pixels before the legacy temporary copy is cleaned."""
    from PIL import Image, UnidentifiedImageError
    if s.db.execute('SELECT 1 FROM note_image_sources WHERE material_id=?',(material['id'],)).fetchone():return
    try:
        with Image.open(s.asset(material['id'])['path']) as image:
            if min(image.size)<20:return
    except UnidentifiedImageError:
        # Legacy text-only fixtures/unreadable imports contain no usable pixels.
        return
    with s.db:
        saved=create(s,dict(lessonId=material['lesson_id'],segmentId=segment_id))
        s.db.execute('INSERT INTO note_image_sources VALUES(?,?)',(material['id'],saved['imageId']))


def preview(s, segment_id):
    from PIL import Image, ImageOps
    span=s.exists('segments',segment_id);material=s.exists('materials',span['material_id'])
    if material['kind']=='pdf':
        images=[dict(label=span['page'],**s.pdf_material.render(s,segment_id))]
    elif material['kind']=='image':
        with Image.open(s.asset(material['id'])['path']) as raw:
            if raw.width*raw.height>64_000_000:raise ValueError('图片像素过大')
            image=ImageOps.exif_transpose(raw).convert('RGB');image.thumbnail((2200,2200))
            out=io.BytesIO();image.save(out,'JPEG',quality=94);image.close()
        images=[dict(label=span['page'],dataUrl='data:image/jpeg;base64,'+base64.b64encode(out.getvalue()).decode())]
    elif material['kind']=='slides':images=s.slide_material.images(s,segment_id)['images']
    else:raise ValueError('请选择 PDF、PPTX 或图片资料中的页面')
    return dict(images=images,sourceLabel=material['name']+' · '+span['page'])


def export_viewer():
    """Self-contained, offline zoom for compact illustrations in HTML exports."""
    return '''<dialog id="figure-zoom" style="max-width:96vw;max-height:94vh;padding:12px;border:1px solid #bac7d3;border-radius:10px"><button autofocus style="float:right;margin-bottom:8px" onclick="this.parentElement.close()">关闭 ×</button><img alt="配图原尺寸" style="display:block;max-width:90vw;max-height:82vh;object-fit:contain"></dialog><script>(()=>{const d=document.getElementById('figure-zoom');document.querySelectorAll('.note-figure img').forEach(i=>{i.tabIndex=0;i.setAttribute('role','button');i.setAttribute('aria-label','放大资料配图');const open=()=>{d.querySelector('img').src=i.src;d.showModal();};i.addEventListener('click',open);i.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();open();}});});d.addEventListener('click',e=>{if(e.target===d)d.close();});})();</script>'''


def _terms(value):
    value=re.sub(r'[\s，。；：、（）()【】\[\]“”"\'`]','',(value or '').lower())
    stop=set('的了和与及这那有在是为对中')
    return {value[index:index + 2] for index in range(len(value) - 1) if not (set(value[index:index + 2]) & stop)}


def _lcs(left,right):
    """Longest common substring length (headings are short, so this is cheap)."""
    best=0
    for start in range(len(left)):
        for end in range(start + best + 1,len(left) + 1):
            if left[start:end] in right:best=end - start
            else:break
    return best


def _descriptions(text):
    """Per-image OCR descriptions on a slide, keyed by the picture id."""
    parts=re.split(r'图片\s+([a-zA-Z0-9_-]+)（([^）]*)）：',text or '')
    found={}
    for index in range(1,len(parts)-2,3):
        found[parts[index]]=parts[index + 2]
    return found


def slide_figure(s,segment_id,focus=''):
    """Picture on a PPTX page that matches the card's title, and its area share.

    A slide can hold several pictures (a pressure curve next to a vessel-wall
    diagram). Picking the largest is wrong; the OCR description of each picture
    decides, and a picture whose description shares nothing with the card title
    is not used at all.
    """
    row=s.db.execute('SELECT payload FROM slide_pages WHERE segment_id=?',(segment_id,)).fetchone()
    if not row:return None
    payload=json.loads(row['payload']);figures=[item for item in payload.get('images') or [] if item.get('kind')!='vector']
    if not figures:return None
    slide=max(1,(payload.get('slideWidth') or 1)*(payload.get('slideHeight') or 1))
    def area(item):return (item.get('width') or 0)*(item.get('height') or 0)/slide
    if not focus.strip():
        best=max(figures,key=area);return dict(item=best,area=area(best))
    rows=s.db.execute('SELECT text FROM segments WHERE id=?',(segment_id,)).fetchone()
    descriptions=_descriptions(rows['text'] if rows else '')
    heading_text=focus.split('\n')[0]
    if '/' in heading_text:heading_text=heading_text.split('/')[-1]
    heading_text=re.sub(r'^[（(][一二三四五六七八九十]+[）)]\s*','',heading_text)
    heading_text=re.sub(r'^[一二三四五六七八九十]+[、.]\s*','',heading_text)
    heading_text=re.sub(r'^第[一二三四五六七八九十]+[节章]\s*','',heading_text)
    heading=re.sub(r'[\s，。；：、（）()【】\[\]“”"\'`]','',heading_text).lower()
    title=_terms(heading_text);body=_terms(focus)
    ranked=[]
    for item in figures:
        # Match the picture's own lead sentence, not every term mentioned in
        # its full description (an adrenal-gland figure can mention 心输出量
        # in the text beside it without being a picture of cardiac output).
        lead=re.sub(r'[\s，。；：、（）()【】\[\]“”"\'`]','',(descriptions.get(item.get('id')) or '')[:120]).lower()
        described=_terms(lead)
        shared_title=title & described;shared=body & described
        ratio=_lcs(heading,lead)/max(1,min(len(heading),4))
        if ratio<.75 and len(shared_title)<2:continue
        ranked.append((3*ratio+len(shared_title)+.0005*area(item),item))
    if not ranked:return None
    best=max(ranked,key=lambda pair:pair[0])[1]
    return dict(item=best,area=area(best))


def largest_image_index(s,segment_id,items,focus=''):
    """Index in the rendered image list of the best matching slide picture."""
    figure=slide_figure(s,segment_id,focus)
    if not figure:return 0
    return next((index for index,item in enumerate(items) if item.get('id')==figure['item']['id']),0)


def auto_region(s,segment_id):
    """Find diagram bounds locally, retaining embedded axes and legends.

    Plain frames/rules aren't figures. Raster panels stay together unless a
    caller has explicitly selected a smaller region. This doesn't certify OCR.
    """
    span=s.exists('segments',segment_id);material=s.exists('materials',span['material_id'])
    if material['kind']=='image':return [0,0,1,1]
    if material['kind']!='pdf':return None
    cache=getattr(s,'_figure_regions',None)
    if cache is None:cache=s._figure_regions={}
    key=(material['id'],material.get('hash'),span['position'])
    if key in cache:return cache[key]
    import pypdfium2 as pdfium
    import pypdfium2.raw as raw
    with pdfium.PdfDocument(s.asset(material['id'])['path']) as pdf:
        page=pdf[span['position']]
        try:
            w,h=page.get_size();images=[];paths=[];texts=[];rules=[]
            for obj in page.get_objects():
                l,b,r,t=obj.get_bounds();box=[max(0,l/w),max(0,1-t/h),min(1,r/w),min(1,1-b/h)]
                bw,bh=box[2]-box[0],box[3]-box[1]
                if bw<=0 or bh<=0:continue
                if obj.type==3 and bw*bh>=.015:images.append(box)
                elif obj.type==1:texts.append(box)
                elif obj.type==2 and s.pdf_material.meaningful_path(obj):
                    if bw>.6 and bh<.02 and .1<box[1]<.3:rules.append(box[3]);continue
                    count=raw.FPDFPath_CountSegments(obj)
                    curved=any(raw.FPDFPathSegment_GetType(raw.FPDFPath_GetPathSegment(obj,i))==raw.FPDF_SEGMENT_BEZIERTO for i in range(count))
                    if curved or count>5:paths.append(box)
            boxes=images
            if not boxes and paths:
                # Native vector charts need their text labels, not just curves
                # or braces. Exclude the slide title above its heading rule.
                heading=max(rules,default=0)
                boxes=paths+[b for b in texts if b[1]>=heading]
            if not boxes:region=None
            else:
                region=[max(0,min(b[0] for b in boxes)-.012),max(0,min(b[1] for b in boxes)-.02),min(1,max(b[2] for b in boxes)+.012),min(1,max(b[3] for b in boxes)+.02)]
                region=[round(v,5) for v in region]
                # A scanned entire page isn't a trustworthy chart crop. Keep
                # the manual crop entrance rather than insert the whole slide.
                if (region[2]-region[0])*(region[3]-region[1])>.9:region=None
        finally:page.close()
    cache[key]=region;return region


def create(s, p):
    from PIL import Image
    lesson=s.exists('lessons',p['lessonId']);span=s.exists('segments',p['segmentId'])
    material=s.exists('materials',span['material_id'])
    if material['lesson_id']!=lesson['id'] or not span['active']:raise ValueError('配图必须来自本课有效资料')
    region=p.get('region',[0,0,1,1])
    if not isinstance(region,list) or len(region)!=4 or not all(type(n) in {int,float} and 0<=n<=1 for n in region) or region[0]>=region[2] or region[1]>=region[3]:raise ValueError('截图区域无效')
    # Reusing the same source screenshot must not rasterize a PDF again for
    # every card. This cache is owned by the lesson and exact source version.
    if p.get('rasterData') is None and p.get('imageIndex',0)==0:
        for old in s.db.execute('SELECT * FROM note_images WHERE lesson_id=? AND segment_id=? AND source_hash=? AND crop=?',(lesson['id'],span['id'],material.get('hash') or '',json.dumps(region))):
            try:
                cached=asset(s,old['id']);return dict(imageId=cached['id'],sourceLabel=cached['source_label'],segmentId=span['id'],width=cached['width'],height=cached['height'])
            except ValueError:pass
    # rasterData is accepted only on the internal worker transport. The desktop
    # never exposes this parameter: it rasterizes our inert slide SVG itself.
    data=p.get('rasterData')
    if data is None:
        items=preview(s,span['id'])['images'];index=p.get('imageIndex')
        if index is None and material['kind']=='slides':
            if not slide_figure(s,span['id'],p.get('focus') or ''):raise ValueError('本页没有与卡片对应的课件图')
            index=largest_image_index(s,span['id'],items,p.get('focus') or '')
        if index is None:index=0
        if type(index)!=int or not 0<=index<len(items):raise ValueError('课件图片不存在')
        data=items[index].get('dataUrl','')
    if not isinstance(data,str) or len(data)>32_000_000 or not re.match(r'^data:image/(png|jpeg);base64,',data):raise ValueError('此图暂不能附入，请使用同页 PDF 或图片资料')
    try:raw_bytes=base64.b64decode(data.split(',')[1],validate=True)
    except ValueError:raise ValueError('截图内容无效')
    with Image.open(io.BytesIO(raw_bytes)) as raw:
        if raw.width*raw.height>16_000_000:raise ValueError('截图像素过大')
        box=tuple(round(n*(raw.width if i%2==0 else raw.height)) for i,n in enumerate(region))
        if box[2]-box[0]<20 or box[3]-box[1]<20:raise ValueError('截图区域过小，请框选更大范围')
        image=raw.convert('RGB').crop(box);image.thumbnail((2200,2200),Image.Resampling.LANCZOS)
        out=io.BytesIO();image.save(out,'PNG');width,height=image.size;image.close()
    pixels=out.getvalue();digest=hashlib.sha256(pixels).hexdigest()
    label=material['name']+' · '+span['page']
    old=s.db.execute('SELECT * FROM note_images WHERE lesson_id=? AND segment_id=? AND hash=?',(lesson['id'],span['id'],digest)).fetchone()
    if old:
        # If a local cached file disappeared, reconstruct the exact same pixels
        # from its still-available source instead of permanently failing dedup.
        try:asset(s,old['id'])
        except ValueError:(s.root/'note-images'/(old['id']+'.png')).write_bytes(pixels)
        return dict(imageId=old['id'],sourceLabel=label,segmentId=span['id'],width=width,height=height)
    key=uuid.uuid4().hex;path=s.root/'note-images'/(key+'.png');path.write_bytes(pixels)
    # Caller may be saving a whole edition in one transaction. Never commit it here.
    s.db.execute('INSERT INTO note_images VALUES(?,?,?,?,?,?,?,?,?,?)',(key,lesson['id'],span['id'],material.get('hash') or '',label,json.dumps(region),digest,width,height,str(path)))
    return dict(imageId=key,sourceLabel=label,segmentId=span['id'],width=width,height=height)


def asset(s, key):
    if not isinstance(key,str) or not re.fullmatch('[a-f0-9]{32}',key):raise ValueError('配图编号无效')
    row=s.db.execute('SELECT * FROM note_images WHERE id=?',(key,)).fetchone()
    if not row:raise ValueError('配图不存在，请重新选择资料截图')
    row=dict(row);path=(s.root/'note-images'/(key+'.png')).resolve()
    if not path.is_relative_to((s.root/'note-images').resolve()) or not path.is_file() or hashlib.sha256(path.read_bytes()).hexdigest()!=row['hash']:raise ValueError('配图文件缺失或已改变，请从备份恢复')
    row['path']=str(path);return row


def validate(s,doc,lesson_id):
    if doc.get('type')=='noteFigure':
        row=asset(s,doc['attrs']['imageId'])
        if row['lesson_id']!=lesson_id:raise ValueError('不能引用其他课次的配图')
    for child in doc.get('content',[]):validate(s,child,lesson_id)


def resolved(s,doc,lesson_id,media=None):
    doc=copy.deepcopy(doc)
    def walk(n):
        if n['type']=='noteFigure':
            row=asset(s,n['attrs']['imageId'])
            if row['lesson_id']!=lesson_id:raise ValueError('配图课次不一致')
            data='data:image/png;base64,'+base64.b64encode(Path(row['path']).read_bytes()).decode()
            n['attrs']['src']=data;n['attrs']['sourceLabel']=row['source_label']
            if media is not None:
                name=row['id']+'.png';media[name]=data;n['attrs']['src']='note-images/'+name
        for c in n.get('content',[]):walk(c)
    walk(doc);return doc


def dispatch(s,method,p):
    if method=='note.figure_audit':
        try:from . import figure_audit
        except ImportError:import figure_audit
        return figure_audit.apply(s,p)
    if method=='note.figure_preview':return preview(s,p['segmentId'])
    if method=='note.figure_asset':return asset(s,p['imageId'])
    if method=='note.figure_create':
        with s.db:return create(s,p)
    raise ValueError('不支持的配图操作')
