"""Extract embedded slide visuals and native chart/diagram data without Office."""
import base64
import io
import json
from collections import Counter
from lxml import etree
try:
    from . import math_document, slide_vector, recognition_reuse, page_relevance
except ImportError:
    import math_document, slide_vector, recognition_reuse

NS = {'a':'http://schemas.openxmlformats.org/drawingml/2006/main',
      'c':'http://schemas.openxmlformats.org/drawingml/2006/chart',
      'd':'http://schemas.openxmlformats.org/drawingml/2006/diagram',
      'r':'http://schemas.openxmlformats.org/officeDocument/2006/relationships'}

def initialize(s):
    s.db.execute('CREATE TABLE IF NOT EXISTS slide_pages(segment_id TEXT PRIMARY KEY,native_text TEXT NOT NULL,payload TEXT NOT NULL,recognized INTEGER NOT NULL DEFAULT 0)')
    s.db.commit()

def cell(value):
    return str(value).replace('|','\\|').replace('\n','<br>')

def chart_text(shape):
    root=etree.fromstring(shape.chart.part.blob)
    parts=['【原生图表：'+shape.name+'】']
    parts.append('内嵌缓存数据用于核查原图；数值可能没有在图上逐项标注，不应把未讲授的数据扩写为课堂结论。')
    title=root.xpath('./c:chart/c:title//a:t/text()',namespaces=NS)
    if title:parts.append('图题：'+''.join(title))
    for axis in root.xpath('.//c:catAx|.//c:valAx|.//c:dateAx',namespaces=NS):
        text=axis.xpath('./c:title//a:t/text()',namespaces=NS)
        if text:parts.append('坐标轴标题（含原单位）：'+''.join(text))
    for plot in root.xpath('./c:chart/c:plotArea/*[c:ser]',namespaces=NS):
        parts.append('图表类型：'+etree.QName(plot).localname)
        for series in plot.xpath('./c:ser',namespaces=NS):
            name=series.xpath('./c:tx//c:v/text()',namespaces=NS) or series.xpath('./c:tx//a:t/text()',namespaces=NS)
            parts.append('系列：'+(''.join(name) or '未命名'))
            def points(tag):
                out={}
                for point in series.xpath('./c:'+tag+'//c:pt',namespaces=NS):
                    value=point.xpath('./c:v/text()',namespaces=NS)
                    if value:out[int(point.get('idx','0'))]=value[0]
                return out
            x=points('cat') or points('xVal');y=points('val') or points('yVal');size=points('bubbleSize')
            if y:
                parts.extend(['| 类别 / X 原值 | Y 原值'+(' | 大小原值' if size else '')+' |', '| --- | ---'+(' | ---' if size else '')+' |'])
                for key in sorted(set(x)|set(y)):
                    parts.append('| '+cell(x.get(key,'未标注类别'))+' | '+cell(y.get(key,'缺失'))+(' | '+cell(size.get(key,'缺失')) if size else '')+' |')
            else:parts.append('待确认：图表没有可提取的内嵌数据，不能推测曲线数值。')
    return '\n'.join(parts)

def extract(path):
    from pptx import Presentation
    deck=Presentation(path)
    if len(deck.slides)>1000:raise ValueError('课件超过1000页，请拆分后导入')
    pages=[]
    for index,slide in enumerate(deck.slides):
        parts=[];images=[];warnings=[];nodes={};connectors=[];native_charts=[]
        def read(shapes):
            for shape in shapes:
                if hasattr(shape,'shapes'):
                    read(shape.shapes)
                    continue  # Read descendants once, not again as group blips.
                if shape.has_text_frame:
                    value='\n'.join(math_document.ppt_paragraph(p) for p in shape.text_frame.paragraphs).strip()
                    if value:parts.append(value);nodes[(str(shape.part.partname),str(shape.shape_id))]=value
                if shape.has_table:
                    rows=[['\n'.join(math_document.ppt_paragraph(p) for p in c.text_frame.paragraphs) for c in row.cells] for row in shape.table.rows]
                    if rows:
                        parts.append('\n'.join(['| '+' | '.join(cell(c) for c in rows[0])+' |','| '+' | '.join('---' for _ in rows[0])+' |']+['| '+' | '.join(cell(c) for c in row)+' |' for row in rows[1:]]))
                if shape.has_chart:
                    try:
                        value=chart_text(shape);parts.append(value);native_charts.append(value)
                    except Exception:warnings.append('待确认：'+shape.name+'的原生图表数据未完整提取。')
                for blip in shape._element.xpath('.//a:blip'):
                    rid=blip.get('{'+NS['r']+'}embed')
                    if not rid:
                        if blip.get('{'+NS['r']+'}link'):warnings.append('待确认：'+shape.name+'是未嵌入的外链图片。')
                        continue
                    try:
                        part=shape.part.related_part(rid);name=str(part.partname).lstrip('/')
                        images.append(dict(id='image-'+str(len(images)+1),part=name,label=shape.name,
                            x=int(shape.left),y=int(shape.top),width=int(shape.width),height=int(shape.height),
                            crop={key:float(getattr(shape,'crop_'+key,0)) for key in ['left','right','top','bottom']},
                            rotation=float(shape.rotation)))
                    except Exception:warnings.append('待确认：'+shape.name+'的嵌入图片无法读取。')
                for connection in shape._element.xpath('.//a:stCxn|.//a:endCxn'):
                    connectors.append((shape,etree.QName(connection).localname,connection.get('id')))
        for shapes in slide_vector.visible_layers(slide):read(shapes)
        # A full-slide teaching image can be a background rather than a picture
        # shape. The first actual background in the slide/layout/master applies.
        for source in [slide,slide.slide_layout,slide.slide_layout.slide_master]:
            backgrounds=source._element.xpath('./p:cSld/p:bg//a:blip')
            if not backgrounds:continue
            for blip in backgrounds:
                rid=blip.get('{'+NS['r']+'}embed')
                if not rid:continue
                try:
                    part=source.part.related_part(rid)
                    images.append(dict(id='image-'+str(len(images)+1),part=str(part.partname).lstrip('/'),label='幻灯片背景图片',x=0,y=0,width=int(deck.slide_width),height=int(deck.slide_height),crop={},rotation=0))
                except Exception:warnings.append('待确认：幻灯片背景图片无法读取。')
            break
        links={}
        for shape,side,target in connectors:links.setdefault((str(shape.part.partname),shape.shape_id),{'shape':shape})[side]=target
        for item in links.values():
            shape=item['shape'];part=str(shape.part.partname);a=nodes.get((part,item.get('stCxn')),'未命名图形');b=nodes.get((part,item.get('endCxn')),'未命名图形')
            heads=shape._element.xpath('.//a:headEnd/@type');tails=shape._element.xpath('.//a:tailEnd/@type')
            parts.append(f'【原图连接】起点图形：{a}；终点图形：{b}；起点箭头：{heads[0] if heads else "未标注"}；终点箭头：{tails[0] if tails else "未标注"}。')
        for rel in slide.part.rels.values():
            if rel.is_external or not rel.reltype.endswith('/diagramData'):continue
            try:
                root=etree.fromstring(rel.target_part.blob)
                labels={pt.get('modelId'):''.join(pt.xpath('.//a:t/text()',namespaces=NS)) for pt in root.xpath('.//d:pt',namespaces=NS)}
                parts.append('【SmartArt 图示文字】\n'+'\n'.join(value for value in labels.values() if value))
                for edge in root.xpath('.//d:cxn',namespaces=NS):
                    a=labels.get(edge.get('srcId'),'');b=labels.get(edge.get('destId'),'')
                    if a and b:parts.append('图示连接（'+edge.get('type','未标注类型')+'）：'+a+' → '+b)
            except Exception:warnings.append('待确认：本页 SmartArt 图示未完整提取。')
        if slide.has_notes_slide:
            notes=slide.notes_slide.notes_text_frame.text.strip()
            if notes:parts.append('备注：'+notes)
        parts.extend(warnings)
        vectors=slide_vector.vector_shapes(slide)
        if vectors:
            images.append(dict(id='vector-page',kind='vector',label='本页矢量曲线、箭头与图形（含文字位置）',x=0,y=0,width=int(deck.slide_width),height=int(deck.slide_height)))
        pages.append(dict(page=f'幻灯片 {index+1}',text='\n'.join(parts).strip(),payload=dict(images=images,warnings=warnings,nativeCharts=len(native_charts),vectorCount=len(vectors),extractorVersion=slide_vector.VERSION,slideWidth=int(deck.slide_width),slideHeight=int(deck.slide_height))))
    # Drop tiny decorative pictures and small repeated logos/icons. A real
    # teaching figure is normally a substantial part of the slide; a repeated
    # small image is usually branding. Text, tables and native charts have
    # already been extracted elsewhere.
    frequency = Counter()
    for page in pages:
        for image in page['payload']['images']:
            if image.get('kind') != 'vector':
                frequency[image.get('part')] += 1
    slide_area = max(1, int(deck.slide_width) * int(deck.slide_height))
    for page in pages:
        kept = []
        for image in page['payload']['images']:
            if image.get('kind') == 'vector':
                kept.append(image)
                continue
            area = (int(image.get('width', 0)) * int(image.get('height', 0))) / slide_area
            if area < .01:
                continue
            if frequency.get(image.get('part'), 0) >= 3 and area < .10:
                continue
            kept.append(image)
        page['payload']['images'] = kept
    return pages

def ensure(s,material):
    spans=s.rows('SELECT * FROM segments WHERE material_id=? AND active=1 ORDER BY position,id',(material['id'],))
    if not spans:return
    existing={row['segment_id']:row for row in s.rows('SELECT p.* FROM slide_pages p JOIN segments g ON p.segment_id=g.id WHERE g.material_id=? AND g.active=1',(material['id'],))}
    if len(existing)==len(spans) and all(json.loads(row['payload']).get('extractorVersion',0)>=slide_vector.VERSION for row in existing.values()):return
    if material.get('original_cleared'):return
    pages=extract(s.asset(material['id'])['path'])
    if len(pages)!=len(spans):return  # Never guess a page mapping for legacy edited segments.
    with s.db:
        for span,page in zip(spans,pages):
            old=existing.get(span['id'])
            if old:
                previous=json.loads(old['payload']);new=page['payload']
                new_visual=new['vectorCount']>previous.get('vectorCount',0) or len(new['images'])>len(previous.get('images',[]))
                if new_visual and old['recognized']:new['preserveExisting']=True
                s.db.execute('UPDATE slide_pages SET payload=?,recognized=? WHERE segment_id=?',(json.dumps(new,ensure_ascii=False),0 if new_visual else old['recognized'],span['id']))
            else:s.db.execute('INSERT INTO slide_pages VALUES(?,?,?,0)',(span['id'],page['text'],json.dumps(page['payload'],ensure_ascii=False)))
            # Upgrade the old text-only parser without replacing anyone's edits.
            if ('【原生图表' in page['text'] and '【原生图表' not in span['text']) or ('【SmartArt' in page['text'] and '【SmartArt' not in span['text']):
                value=span['text']+'\n\n【补提取的原课件数据】\n'+page['text']
                s.db.execute('UPDATE segments SET text=?,original=original||?,version=version+1 WHERE id=?',(value,'\n\n【补提取的原课件数据】\n'+page['text'],span['id']))
                for block in s.rows('SELECT id,sources FROM blocks'):
                    if any(ref['segmentId']==span['id'] for ref in json.loads(block['sources'])):s.db.execute('UPDATE blocks SET source_stale=1 WHERE id=?',(block['id'],))

def decorate(s,material):
    if material['kind']!='slides':return
    ensure(s,material)
    if recognition_reuse.reuse(s,material,'slide_pages'):
        material['segments']=s.rows('SELECT * FROM segments WHERE material_id=? AND active=1 ORDER BY position,id',(material['id'],))
    rows=s.rows('SELECT p.*,g.text FROM slide_pages p JOIN segments g ON g.id=p.segment_id WHERE g.material_id=? AND g.active=1 ORDER BY g.position',(material['id'],))
    entries=[(row,json.loads(row['payload'])) for row in rows]
    material['visualInfo']=dict(pages=len(rows),visualPages=sum(bool(payload['images']) for _,payload in entries),
        needsRecognition=sum(bool(payload['images']) and not row['recognized'] for row,payload in entries),
        imageCount=sum(len(payload['images']) for _,payload in entries),vectorPages=sum(bool(payload.get('vectorCount')) for _,payload in entries),nativeCharts=sum(payload.get('nativeCharts',0) for _,payload in entries),warningCount=sum(len(payload['warnings']) for _,payload in entries)+sum(row['recognized'] and '待确认' in row['text'] for row,_ in entries))

def targets(s,material,retry_all=False):
    ensure(s,material)
    rows=s.rows('SELECT g.id,g.position,g.page,g.version,g.text,g.reviewed,p.native_text,p.payload,p.recognized FROM segments g JOIN slide_pages p ON p.segment_id=g.id WHERE g.material_id=? AND g.active=1 ORDER BY g.position,id',(material['id'],))
    result=[]
    for row in rows:
        payload=json.loads(row.pop('payload'))
        if payload['images'] and (retry_all or not row['recognized']):
            mode=s.db.execute('SELECT mode FROM segment_review_mode WHERE segment_id=?',(row['id'],)).fetchone()
            if payload.get('preserveExisting') or (row['reviewed'] or row['version']>1) and (not mode or mode['mode']!='automatic'):row['preserve_text']=row['text']
            row.update(images=[{key:item[key] for key in ['id','label','x','y','width','height']} for item in payload['images']],visualWarnings=payload['warnings'])
            result.append(row)
    if len(result)>200:raise ValueError('带图片的课件超过200页，请拆分后处理')
    try: result=page_relevance.filter_pages(s,material,result,'slide_pages')
    except Exception: pass
    return result

def images(s,segment_id):
    import zipfile
    from PIL import Image, ImageOps
    from pptx import Presentation
    span=s.exists('segments',segment_id);material=s.exists('materials',span['material_id'])
    if material['kind']!='slides':raise ValueError('此资料不是PPTX')
    ensure(s,material)
    row=s.db.execute('SELECT payload FROM slide_pages WHERE segment_id=?',(segment_id,)).fetchone()
    if not row:raise ValueError('课件页与图片无法对应，请重新导入原PPTX')
    result=[]
    path=s.asset(material['id'])['path']
    with zipfile.ZipFile(path) as archive:
        for item in json.loads(row['payload'])['images']:
            if item.get('kind')=='vector':
                try:
                    data,warnings=slide_vector.render(Presentation(path),span['position'])
                    result.append(dict(id=item['id'],label=item['label'],dataUrl=data,warnings=warnings))
                except Exception:
                    result.append(dict(id=item['id'],label=item['label'],error='本页矢量图形无法完整还原，请用同页 PDF 补充；原资料保留。'))
                continue
            info=archive.getinfo(item['part'])
            if info.file_size>64*1024*1024:raise ValueError('课件中单张图片超过64MB，请压缩后处理')
            try:
                with Image.open(io.BytesIO(archive.read(item['part']))) as raw:
                    if raw.width*raw.height>64_000_000:raise ValueError('图片像素过大')
                    image=ImageOps.exif_transpose(raw).convert('RGBA')
                    try:
                        crop=item.get('crop',{})
                        box=(round(image.width*max(0,crop.get('left',0))),round(image.height*max(0,crop.get('top',0))),round(image.width*(1-max(0,crop.get('right',0)))),round(image.height*(1-max(0,crop.get('bottom',0)))))
                        if box[2]>box[0] and box[3]>box[1]:cropped=image.crop(box)
                        else:cropped=image.copy()
                        if item.get('rotation',0)%360:
                            rotated=cropped.rotate(-item['rotation'],expand=True,resample=Image.Resampling.BICUBIC);cropped.close();cropped=rotated
                        try:
                            background=Image.new('RGB',cropped.size,'white');background.paste(cropped,mask=cropped.getchannel('A'));background.thumbnail((2200,2200),Image.Resampling.LANCZOS)
                            output=io.BytesIO();background.save(output,format='JPEG',quality=93);background.close()
                            result.append(dict(id=item['id'],label=item['label'],dataUrl='data:image/jpeg;base64,'+base64.b64encode(output.getvalue()).decode('ascii')))
                        finally:cropped.close()
                    finally:image.close()
            except Exception as error:
                result.append(dict(id=item['id'],label=item['label'],error='此图片格式无法可靠读取，请使用同页的PDF或PNG版本。'))
    return {'images':result}
