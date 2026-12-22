"""Reusable real PPTX + worker output, isolated from the user's library."""
import json
import shutil
import sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from test_slide_vectors import SlideVectorTests

output=Path(sys.argv[1]);output.mkdir(parents=True,exist_ok=True)
fixture=SlideVectorTests();fixture.setUp()
try:
    material=fixture.deck()
    shutil.copyfile(fixture.s.asset(material['id'])['path'],output/'vector-curves.pptx')
    image=fixture.s.dispatch('material.slide_images',dict(segmentId=material['segments'][0]['id']))['images'][0]
    (output/'vector.json').write_text(json.dumps(image,ensure_ascii=False),encoding='utf-8')
finally:fixture.tearDown()
