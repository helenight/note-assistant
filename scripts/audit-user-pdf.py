import os
from pathlib import Path
import base64,hashlib,io,json,tempfile
from PIL import Image
from worker.main import Store

root=Path(__file__).resolve().parents[1];source=Path(os.environ.get('NOTE_ASSISTANT_TEST_PDF', str(Path.home() / 'Desktop' / 'sample.pdf')));before=hashlib.sha256(source.read_bytes()).hexdigest()
with tempfile.TemporaryDirectory(dir=root/'.test-artifacts') as tmp:
    s=Store(Path(tmp)/'library')
    try:
        c=s.create_course('PDF只读核查');l=s.create_lesson(c['id'],'原页检测','');m=s.import_material(l['id'],source)['materials'][0];pages=[]
        for span in m['segments']:
            image_bytes=base64.b64decode(s.dispatch('material.pdf_page',{'segmentId':span['id']})['dataUrl'].split(',')[1])
            with Image.open(io.BytesIO(image_bytes)) as image:pages.append(dict(page=span['page'],text_layer_chars=len(span['text']),rendered_pixels=list(image.size),jpeg_bytes=len(image_bytes)))
    finally:s.db.close()
report=dict(source=str(source),sha256=before,original_unchanged=before==hashlib.sha256(source.read_bytes()).hexdigest(),page_count=len(pages),pdf_info=m['pdfInfo'],pages=pages,cloud_called=False,live_ocr_evaluated=False,visual_inspection_pages=[1,9])
target=root/'verification/v0.3.6';target.mkdir(parents=True,exist_ok=True);(target/'user-pdf-audit.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
print(json.dumps({k:report[k] for k in ('page_count','original_unchanged','cloud_called','pdf_info')},ensure_ascii=False))
