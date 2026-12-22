"""PDF text fallback, scan/figure detection and bounded page rasterization."""
import base64
import io
import json
import ctypes
import unicodedata
VERSION = 4


def _pdf():
    import pypdfium2
    import pypdfium2.raw
    from pypdf import PdfReader
    return pypdfium2, pypdfium2.raw, PdfReader

def initialize(s):
    s.db.execute('CREATE TABLE IF NOT EXISTS pdf_pages(segment_id TEXT PRIMARY KEY,has_visual INTEGER,native_text TEXT,recognized INTEGER DEFAULT 0)')
    s.db.execute('CREATE TABLE IF NOT EXISTS pdf_scan_versions(material_id TEXT PRIMARY KEY,version INTEGER NOT NULL)');s.db.commit()

def meaningful_path(obj):
    _,raw_pdfium,_=_pdf()
    fill=ctypes.c_long();stroke=ctypes.c_long()
    if not raw_pdfium.FPDFPath_GetDrawMode(obj,ctypes.byref(fill),ctypes.byref(stroke)):return True
    if not fill.value and not stroke.value:return False
    colors=[ctypes.c_ulong() for _ in range(4)]
    if fill.value and not stroke.value and raw_pdfium.FPDFPageObj_GetFillColor(obj,*[ctypes.byref(value) for value in colors]):
        if colors[3].value==0:return False
        if [value.value for value in colors]==[255,255,255,255]:
            count=raw_pdfium.FPDFPath_CountSegments(obj)
            types=[raw_pdfium.FPDFPathSegment_GetType(raw_pdfium.FPDFPath_GetPathSegment(obj,i)) for i in range(count)]
            if count<=5 and raw_pdfium.FPDF_SEGMENT_BEZIERTO not in types:return False
    return True

def _searchable(text):
    """Map CJK compatibility ideographs (e.g. ⼀, ⽅) to normal characters.

    Chromium-produced PDFs and some scanned textbook exports encode unified
    ideographs through Kangxi radicals. They look identical but break heading
    matching and search, so only those code points are normalised.
    """
    return ''.join(unicodedata.normalize('NFKC', char) if '⺀'<=char<='⿟' or '豈'<=char<='﫿' else char for char in text)


def extract(path):
    pdfium,raw_pdfium,PdfReader=_pdf()
    reader=PdfReader(path)
    if reader.is_encrypted and not reader.decrypt(''):raise ValueError('PDF 已加密，请先提供解密后的文件')
    if len(reader.pages)>1000:raise ValueError('PDF 超过1000页，请拆分后导入')
    result=[]
    with pdfium.PdfDocument(str(path)) as doc:
        for i,raw in enumerate(reader.pages):
            page=doc[i]
            try:
                try:text=_searchable((raw.extract_text() or '').strip())
                except Exception:text=''
                if not text:
                    layer=page.get_textpage()
                    try:text=_searchable(layer.get_text_bounded().replace('\r\n','\n').strip())
                    finally:layer.close()
                objects=list(page.get_objects());visual=any(obj.type in {3,4} for obj in objects)
                # Charts/flow diagrams may contain only a few long vector paths.
                # The old eight-path cutoff silently excluded them.
                width,height=page.get_size()
                paths=[obj for obj in objects if obj.type==2 and meaningful_path(obj)]
                if len(paths)>=8:visual=True
                for obj in paths:
                    try:
                        # Small inset curves can encode knowledge even below
                        # the size threshold used for ordinary straight rules.
                        if any(raw_pdfium.FPDFPathSegment_GetType(raw_pdfium.FPDFPath_GetPathSegment(obj,i))==raw_pdfium.FPDF_SEGMENT_BEZIERTO for i in range(raw_pdfium.FPDFPath_CountSegments(obj))):visual=True;break
                        left,bottom,right,top=obj.get_bounds()
                        if right-left>=width*.12 or top-bottom>=height*.12:visual=True;break
                    except Exception:visual=True;break
                result.append(dict(page=f'第 {i+1} 页',text=text,visual=visual or not text))
            finally:page.close()
    return result

def ensure(s,material):
    spans=s.rows('SELECT * FROM segments WHERE material_id=? AND active=1 ORDER BY position,id',(material['id'],))
    if not spans:return
    if s.db.execute('SELECT 1 FROM pdf_scan_versions WHERE material_id=? AND version>=?',(material['id'],VERSION)).fetchone():return
    raw=s.db.execute('SELECT path FROM materials WHERE id=?',(material['id'],)).fetchone()
    pages=extract(raw['path'])
    with s.db:
        for span,page in zip(spans,pages):
            old=s.db.execute('SELECT * FROM pdf_pages WHERE segment_id=?',(span['id'],)).fetchone()
            if not old:s.db.execute('INSERT INTO pdf_pages VALUES(?,?,?,0)',(span['id'],int(page['visual']),page['text']))
            elif page['visual'] and not old['has_visual']:s.db.execute('UPDATE pdf_pages SET has_visual=1,recognized=0 WHERE segment_id=?',(span['id'],))
            elif not page['visual'] and old['has_visual']:s.db.execute('UPDATE pdf_pages SET has_visual=0 WHERE segment_id=?',(span['id'],))
        s.db.execute('INSERT OR REPLACE INTO pdf_scan_versions VALUES(?,?)',(material['id'],VERSION))

def decorate(s,material):
    if material['kind']!='pdf':return
    ensure(s,material)
    try:
        from . import recognition_reuse
    except ImportError:
        import recognition_reuse
    if recognition_reuse.reuse(s,material,'pdf_pages'):
        material['segments']=s.rows('SELECT * FROM segments WHERE material_id=? AND active=1 ORDER BY position,id',(material['id'],))
    pages=s.rows('SELECT p.*,g.position FROM pdf_pages p JOIN segments g ON g.id=p.segment_id WHERE g.material_id=? AND g.active=1 ORDER BY g.position',(material['id'],))
    material['pdfInfo']=dict(pages=len(pages),needsRecognition=sum(not p['recognized'] and (p['has_visual'] or not p['native_text'].strip()) for p in pages),visualPages=sum(bool(p['has_visual']) for p in pages))

def targets(s,material,retry_all=False):
    ensure(s,material)
    spans=s.rows('SELECT g.id,g.position,g.page,g.version,g.text,g.reviewed,p.has_visual,p.recognized,p.native_text FROM segments g JOIN pdf_pages p ON p.segment_id=g.id WHERE g.material_id=? AND g.active=1 ORDER BY g.position,id',(material['id'],))
    values=[p for p in spans if not p['recognized'] and (p['has_visual'] or not p['text'].strip())]
    if not values and retry_all:values=[p for p in spans if p['has_visual'] or not p['native_text'].strip()]
    for span in values:
        mode=s.db.execute('SELECT mode FROM segment_review_mode WHERE segment_id=?',(span['id'],)).fetchone()
        if (span['reviewed'] or span['version']>1) and (not mode or mode['mode']!='automatic'):span['preserve_text']=span['text']
    if len(values)>200:raise ValueError('需要识别的PDF超过200页，请分成较小的资料后处理')
    try:
        from . import page_relevance
    except ImportError:
        import page_relevance
    try: values=page_relevance.filter_pages(s,material,values,'pdf_pages')
    except Exception: pass
    return values


def checkpoint(s,material,spans,pages):
    """Reuse only durable page receipts whose exact input is still current.

    Partial recognition stays in cloud history until the full document is
    adopted. Old unknown costs remain on their original jobs.
    """
    current={span['id']:span for span in spans};wanted={page['id'] for page in pages};found={};jobs=[]
    for row in s.rows("SELECT j.id,j.snapshot,p.data FROM cloud_jobs j JOIN cloud_partial p ON p.job_id=j.id WHERE j.action='image' AND j.target=? ORDER BY j.created DESC",(material['lesson_id'],)):
        snap=json.loads(row['snapshot']);partial=json.loads(row['data'])
        if snap.get('materialId')!=material['id'] or not snap.get('pdfPages') or partial.get('kind')!='pdf-pages-v1':continue
        previous={span['id']:span for span in snap.get('materialSegments',[])};used=False
        for item in partial.get('segments',[]):
            key=item.get('segmentId');span=current.get(key);old=previous.get(key)
            if key not in wanted or key in found or not span or not old:continue
            if any(span.get(field)!=old.get(field) for field in ('version','text','reviewed')):continue
            if not isinstance(item.get('text'),str) or not item['text'].strip() or len(item['text'])>30000:continue
            found[key]=dict(segmentId=key,page=span['page'],text=item['text'],**({'pageEvidence':item['pageEvidence']} if isinstance(item.get('pageEvidence'),dict) else {}));used=True
        if used:jobs.append(row['id'])
        if len(found)==len(wanted):break
    return dict(segments=[found[page['id']] for page in pages if page['id'] in found],jobIds=jobs)

def render(s,segment_id,region=None,max_dimension=2200):
    pdfium,_,_=_pdf()
    span=s.exists('segments',segment_id);material=s.exists('materials',span['material_id'])
    if material['kind']!='pdf':raise ValueError('此资料不是PDF')
    with pdfium.PdfDocument(s.asset(material['id'])['path']) as doc:
        page=doc[span['position']]
        try:
            width,height=page.get_size()
            if width<=0 or height<=0:raise ValueError('PDF页面尺寸无效')
            scale=min(3,max_dimension/max(width,height))
            bitmap=page.render(scale=scale)
            try:
                image=bitmap.to_pil();output=io.BytesIO()
                if region is not None:
                    if not isinstance(region,list) or len(region)!=4 or not all(type(n) in {int,float} and 0<=n<=1 for n in region) or region[0]>=region[2] or region[1]>=region[3]:
                        image.close();raise ValueError('PDF图形区域无效')
                    bounds=(int(region[0]*image.width),int(region[1]*image.height),int(region[2]*image.width),int(region[3]*image.height))
                    if bounds[2]-bounds[0]<20 or bounds[3]-bounds[1]<20:
                        image.close();raise ValueError('PDF图形区域过小')
                    cropped=image.crop(bounds);image.close();image=cropped
                converted=image.convert('RGB')
                try:converted.save(output,format='JPEG',quality=92)
                finally:converted.close();image.close()
                return {'dataUrl':'data:image/jpeg;base64,'+base64.b64encode(output.getvalue()).decode('ascii'),'nativeText':s.db.execute('SELECT native_text FROM pdf_pages WHERE segment_id=?',(segment_id,)).fetchone()['native_text']}
            finally:bitmap.close()
        finally:page.close()


def local_recognize(s, material):
    """Free OCR pass for text-dominant scanned pages.

    Returns the number of pages accepted locally. Figure-heavy pages remain
    unread and continue through the existing visual-model path.
    """
    try:
        from . import local_ocr
    except ImportError:
        import local_ocr
    if material['kind'] != 'pdf' or not local_ocr.available():
        return {'pages': 0, 'remaining': 0}
    rows = s.rows('''SELECT p.segment_id,p.native_text,s.position,s.text,s.version,s.reviewed
        FROM pdf_pages p JOIN segments s ON s.id=p.segment_id
        WHERE s.material_id=? AND s.active=1 AND p.recognized=0
          AND TRIM(COALESCE(p.native_text,''))='' ORDER BY s.position''', (material['id'],))
    accepted = 0
    with s.db:
        for row in rows:
            if row['version'] > 1 or row['reviewed']:
                continue
            try:
                image = render(s, row['segment_id'], max_dimension=1600)['dataUrl']
                result = local_ocr.recognize_data_url(image)
            except Exception:
                continue
            if not local_ocr.text_dominant(result):
                continue
            s.db.execute('UPDATE segments SET text=?,original=?,reviewed=0,version=version+1 WHERE id=?',
                         (result['text'], result['text'], row['segment_id']))
            s.db.execute('UPDATE pdf_pages SET recognized=1 WHERE segment_id=?', (row['segment_id'],))
            s.db.execute('DELETE FROM segment_review_mode WHERE segment_id=?', (row['segment_id'],))
            accepted += 1
        if accepted:
            s.db.execute("UPDATE materials SET status='review',error=NULL WHERE id=?", (material['id'],))
    remaining = s.db.execute('''SELECT COUNT(*) FROM pdf_pages p JOIN segments s ON s.id=p.segment_id
        WHERE s.material_id=? AND s.active=1 AND p.recognized=0''', (material['id'],)).fetchone()[0]
    return {'pages': accepted, 'remaining': remaining}
