"""Whole-page thumbnails for courseware pages.

PDF is rendered by pypdfium2 directly. PPTX is first converted to PDF by the
installed LibreOffice (headless), then rendered page by page. Results are
cached under the lesson library, so a card's thumbnails are cheap after the
first view. If LibreOffice is missing, the caller gets a clear error instead
of a silently wrong crop.
"""
import base64
import hashlib
import io
import os
import shutil
import subprocess
import tempfile
from pathlib import Path


def _pdfium():
    import pypdfium2
    return pypdfium2


def initialize(s):
    (s.root / 'page-renders').mkdir(exist_ok=True)
    (s.root / 'page-thumbs').mkdir(exist_ok=True)


def soffice_path():
    configured = os.environ.get('NOTE_ASSISTANT_SOFFICE', '').strip()
    if configured and Path(configured).is_file():
        return configured
    found = shutil.which('soffice') or shutil.which('libreoffice')
    if found:
        return found
    for candidate in (r'C:\Program Files\LibreOffice\program\soffice.exe',
                      r'C:\Program Files (x86)\LibreOffice\program\soffice.exe'):
        if Path(candidate).is_file():
            return candidate
    return None


def _material_key(material):
    seed = str(material.get('hash') or '') + '|' + str(material.get('id') or '')
    return hashlib.sha256(seed.encode()).hexdigest()[:20]


def _pdf_for(s, material):
    if material['kind'] == 'pdf':
        return Path(s.asset(material['id'])['path'])
    cached = s.root / 'page-renders' / (_material_key(material) + '.pdf')
    if cached.is_file() and cached.stat().st_size > 0:
        return cached
    office = soffice_path()
    if not office:
        raise ValueError('未安装 LibreOffice，无法渲染 PPTX 整页；可安装 LibreOffice 或改用 PDF 课件')
    source = Path(s.asset(material['id'])['path'])
    with tempfile.TemporaryDirectory(prefix='note-slide-') as tmp:
        profile = Path(tmp) / 'profile'
        profile.mkdir()
        env = dict(os.environ)
        env['HOME'] = tmp
        env['UserInstallation'] = profile.as_uri()
        result = subprocess.run(
            [office, '--headless', '--nologo', '--nofirststartwizard', '--convert-to', 'pdf',
             '--outdir', tmp, str(source)],
            capture_output=True, timeout=300, env=env)
        produced = Path(tmp) / (source.stem + '.pdf')
        if not produced.is_file():
            candidates = list(Path(tmp).glob('*.pdf'))
            if not candidates:
                message = (result.stderr or b'').decode('utf-8', 'replace')[-300:]
                raise ValueError('LibreOffice 未能把这份课件转成 PDF：' + (message or '没有生成文件'))
            produced = candidates[0]
        cached.parent.mkdir(exist_ok=True)
        shutil.copy(produced, cached)
    return cached


def _jpeg_from_page(page, width):
    width = max(320, min(2000, int(width)))
    page_width, page_height = page.get_size()
    scale = width / max(1, page_width)
    bitmap = page.render(scale=scale)
    try:
        image = bitmap.to_pil().convert('RGB')
        try:
            output = io.BytesIO()
            image.save(output, format='JPEG', quality=82, optimize=True)
        finally:
            image.close()
    finally:
        bitmap.close()
    return output.getvalue()


def thumb(s, segment_id, width=640):
    span = s.exists('segments', segment_id)
    material = s.exists('materials', span['material_id'])
    if material['kind'] not in {'pdf', 'slides', 'image'}:
        raise ValueError('这份资料没有可渲染的页面')
    if material['kind'] == 'image':
        from PIL import Image, ImageOps
        with Image.open(s.asset(material['id'])['path']) as raw:
            image = ImageOps.exif_transpose(raw).convert('RGB')
            try:
                image.thumbnail((max(320, min(2000, int(width))), 4000))
                output = io.BytesIO()
                image.save(output, format='JPEG', quality=82, optimize=True)
            finally:
                image.close()
        data = output.getvalue()
    else:
        pdf_path = _pdf_for(s, material)
        cache = s.root / 'page-thumbs' / ('%s-%d-%d.jpg' % (_material_key(material), span['position'], max(320, min(2000, int(width)))))
        if cache.is_file() and cache.stat().st_size > 0:
            data = cache.read_bytes()
        else:
            with _pdfium().PdfDocument(str(pdf_path)) as document:
                if not 0 <= span['position'] < len(document):
                    raise ValueError('课件页超出 PDF 页数')
                page = document[span['position']]
                try:
                    data = _jpeg_from_page(page, width)
                finally:
                    page.close()
            cache.parent.mkdir(exist_ok=True)
            cache.write_bytes(data)
    return dict(dataUrl='data:image/jpeg;base64,' + base64.b64encode(data).decode('ascii'),
                page=span['page'], materialId=material['id'], segmentId=segment_id,
                width=max(320, min(2000, int(width))))


def dispatch(s, method, params):
    if method == 'note.page_thumb':
        return thumb(s, params['segmentId'], params.get('width', 640))
    raise ValueError('不支持的页面渲染操作')
