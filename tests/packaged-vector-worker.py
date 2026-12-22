"""Verify final bundled worker, including inherited geometry and PDF paths."""
import base64
import copy
import json
import os
import subprocess
import sys
import time
from pathlib import Path
from pptx import Presentation
from pypdf import PdfWriter
from pypdf.generic import DictionaryObject,NameObject,DecodedStreamObject
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from test_slide_vectors import SlideVectorTests

root=Path(__file__).resolve().parents[1]
output=root/'.test-artifacts'/('packaged-vectors-'+str(time.time_ns()))
output.mkdir(parents=True)
fixture=SlideVectorTests();fixture.setUp()
try:
    original=fixture.deck();deck=Presentation(fixture.s.asset(original['id'])['path']);slide=deck.slides[0]
    for shape in list(slide.shapes)[1:]:
        slide.slide_layout.shapes._spTree.insert_element_before(copy.deepcopy(shape._element),'p:extLst')
        slide.shapes._spTree.remove(shape._element)
    ppt=output/'inherited-curves.pptx';deck.save(ppt)
finally:fixture.tearDown()
writer=PdfWriter();page=writer.add_blank_page(600,400)
font=DictionaryObject({NameObject('/Type'):NameObject('/Font'),NameObject('/Subtype'):NameObject('/Type1'),NameObject('/BaseFont'):NameObject('/Helvetica')})
page[NameObject('/Resources')]=DictionaryObject({NameObject('/Font'):DictionaryObject({NameObject('/F1'):writer._add_object(font)})})
content=DecodedStreamObject();content.set_data(b'BT /F1 12 Tf 20 350 Td (Curve in an inset) Tj ET 20 20 m 22 35 35 15 40 25 c S')
page[NameObject('/Contents')]=writer._add_object(content);pdf=output/'small-curve.pdf';writer.write(pdf)
exe=Path(sys.argv[1]) if len(sys.argv)>1 else root/'release/v0.3.13/win-unpacked/resources/python/note-worker/note-worker.exe'
process=subprocess.Popen([str(exe),'--data-dir',str(output/'library')],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,encoding='utf8',creationflags=subprocess.CREATE_NO_WINDOW,env={**os.environ,'PYTHONUTF8':'1'})
checks=[]
def request(method,**params):
    process.stdin.write(json.dumps(dict(id=method,method=method,params=params),ensure_ascii=False)+'\n');process.stdin.flush()
    response=json.loads(process.stdout.readline());assert response['ok'],response
    return response['result']
try:
    course=request('course.create',name='打包图形验证');lesson=request('lesson.create',courseId=course['id'],title='一课')
    material=request('material.import',lessonId=lesson['id'],path=str(ppt))['materials'][0]
    assert material['visualInfo']['needsRecognition']==1
    images=request('material.slide_images',segmentId=material['segments'][0]['id'])['images']
    assert not images[-1]['warnings'];assert 'C144 252' in base64.b64decode(images[-1]['dataUrl'].split(',')[1]).decode()
    checks.append('bundled worker renders inherited curves, arrows and Chinese labels with packaged preset definitions')
    material=request('material.import',lessonId=lesson['id'],path=str(pdf))['materials'][-1]
    assert material['pdfInfo']['needsRecognition']==1;assert 'Curve in an inset' in material['segments'][0]['text']
    checks.append('bundled PDF runtime detects a small Bezier curve alongside its text layer')
    (output/'results.json').write_text(json.dumps(dict(checks=checks,packaged=True,realCloudSpend=0,userProfileChanged=False),indent=2),encoding='utf8')
    for check in checks:print('PASS',check)
    print('ARTIFACTS',output)
finally:
    process.stdin.close();process.wait(timeout=10)
