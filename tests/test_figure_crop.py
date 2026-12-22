"""Local figure bounds, cache and lossless handling of existing illustrations."""
import base64,io,tempfile,unittest
from pathlib import Path
from unittest.mock import patch
from PIL import Image
from pypdf import PdfWriter
from pypdf.generic import DictionaryObject,NameObject,DecodedStreamObject
from worker.main import Store

class FigureCropTests(unittest.TestCase):
 def setUp(self):
  self.tmp=tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parents[1]/'.test-artifacts');self.root=Path(self.tmp.name)
  self.s=Store(self.root/'library');c=self.s.create_course('离线配图测试');self.lesson=self.s.create_lesson(c['id'],'裁图')
 def tearDown(self):self.s.db.close();self.tmp.cleanup()
 def pdf(self,commands,raster=False):
  writer=PdfWriter();page=writer.add_blank_page(960,540)
  font=DictionaryObject({NameObject('/Type'):NameObject('/Font'),NameObject('/Subtype'):NameObject('/Type1'),NameObject('/BaseFont'):NameObject('/Helvetica')})
  resources=DictionaryObject({NameObject('/Font'):DictionaryObject({NameObject('/F1'):font})})
  if raster:
   im=Image.new('RGB',(400,220),'#3377bb');image=DecodedStreamObject();image.set_data(im.tobytes());im.close()
   image.update({NameObject('/Type'):NameObject('/XObject'),NameObject('/Subtype'):NameObject('/Image'),NameObject('/Width'):__import__('pypdf').generic.NumberObject(400),NameObject('/Height'):__import__('pypdf').generic.NumberObject(220),NameObject('/ColorSpace'):NameObject('/DeviceRGB'),NameObject('/BitsPerComponent'):__import__('pypdf').generic.NumberObject(8)})
   resources[NameObject('/XObject')]=DictionaryObject({NameObject('/Im1'):writer._add_object(image)})
  page[NameObject('/Resources')]=resources;stream=DecodedStreamObject();stream.set_data(commands.encode());page[NameObject('/Contents')]=writer._add_object(stream)
  path=self.root/'课件.pdf';writer.write(path);return self.s.import_material(self.lesson['id'],path)['materials'][0]['segments'][0]['id']
 def test_raster_chart_is_cropped_without_slide_title(self):
  key=self.pdf('BT /F1 24 Tf 200 480 Td (Slide title) Tj ET q 400 0 0 220 250 150 cm /Im1 Do Q',True)
  region=self.s.note_images.auto_region(self.s,key)
  self.assertGreater(region[1],.25);self.assertLess(region[2]-region[0],.6)
  asset=self.s.note_images.create(self.s,dict(lessonId=self.lesson['id'],segmentId=key,region=region))
  self.assertGreater(asset['width'],asset['height'])
  with patch.object(self.s.note_images,'preview',side_effect=AssertionError('A repeated crop must reuse local pixels')):
   self.assertEqual(self.s.note_images.create(self.s,dict(lessonId=self.lesson['id'],segmentId=key,region=region))['imageId'],asset['imageId'])
 def test_rectangles_around_text_are_not_automatic_diagrams(self):
  key=self.pdf('BT /F1 24 Tf 120 310 Td (Definition in a box) Tj ET 100 250 600 110 re S 0 430 m 960 430 l S')
  self.assertIsNone(self.s.note_images.auto_region(self.s,key))
 def test_vector_chart_preserves_native_labels_and_legend(self):
  key=self.pdf('0 430 m 960 430 l S BT /F1 26 Tf 300 470 Td (Heading) Tj ET 150 100 m 300 100 350 300 500 300 c S BT /F1 18 Tf 100 80 Td (X axis ms) Tj 0 250 Td (Y axis unit) Tj 420 -100 Td (Legend) Tj ET')
  region=self.s.note_images.auto_region(self.s,key)
  self.assertLess(region[0],100/960);self.assertGreater(region[2],570/960)
  self.assertLess(region[1],1-345/540);self.assertGreater(region[3],1-80/540)
  self.assertGreater(region[1],.25,'The slide title must stay out of the chart')
 def test_full_page_scan_is_not_a_confident_automatic_crop(self):
  key=self.pdf('q 960 0 0 540 0 0 cm /Im1 Do Q',True)
  self.assertIsNone(self.s.note_images.auto_region(self.s,key))

if __name__=='__main__':unittest.main()
