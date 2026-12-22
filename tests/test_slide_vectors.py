"""Exercise vector diagrams through the real import and vision-target boundary."""
import tempfile
import base64
import json
import unittest
from pathlib import Path
from pptx import Presentation
from pptx.oxml import parse_xml
from pptx.util import Inches
from worker.main import Store


class SlideVectorTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parents[1]/'.test-artifacts')
        self.root = Path(self.tmp.name)
        self.s = Store(self.root/'library')
        self.course = self.s.create_course('曲线测试')
        self.lesson = self.s.create_lesson(self.course['id'], '一课')

    def tearDown(self):
        self.s.db.close()
        self.tmp.cleanup()

    def deck(self):
        from pptx.enum.shapes import MSO_CONNECTOR
        deck = Presentation()
        slide = deck.slides.add_slide(deck.slide_layouts[6])
        slide.shapes.add_textbox(Inches(1), Inches(.3), Inches(6), Inches(.6)).text = '膜电位随时间变化'
        for points in [(1,5,7,5),(1,5,1,1)]:
            axis=slide.shapes.add_connector(MSO_CONNECTOR.STRAIGHT,*[Inches(v) for v in points])
            axis._element.spPr.get_or_add_ln().append(parse_xml('<a:tailEnd xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" type="triangle"/>'))
        slide.shapes.add_textbox(Inches(3),Inches(5.1),Inches(3),Inches(.5)).text='时间（ms）'
        slide.shapes.add_textbox(Inches(.15),Inches(.8),Inches(2),Inches(.5)).text='膜电位（mV）'
        # One editable Bezier path, not an embedded picture or native chart.
        shape = parse_xml('''<p:sp xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
          xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
          <p:nvSpPr><p:cNvPr id="10" name="动作电位曲线"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
          <p:spPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="5486400" cy="3657600"/></a:xfrm>
            <a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="0" t="0" r="r" b="b"/>
              <a:pathLst><a:path w="600" h="400" fill="none">
                <a:moveTo><a:pt x="0" y="350"/></a:moveTo>
                <a:cubicBezTo><a:pt x="200" y="350"/><a:pt x="180" y="0"/><a:pt x="240" y="10"/></a:cubicBezTo>
                <a:cubicBezTo><a:pt x="300" y="0"/><a:pt x="270" y="390"/><a:pt x="600" y="350"/></a:cubicBezTo>
              </a:path></a:pathLst></a:custGeom><a:noFill/>
            <a:ln w="28575"><a:solidFill><a:srgbClr val="CC2244"/></a:solidFill></a:ln>
          </p:spPr></p:sp>''')
        slide.shapes._spTree.insert_element_before(shape, 'p:extLst')
        target = self.root/'曲线课件.pptx'
        deck.save(target)
        return self.s.import_material(self.lesson['id'], target)['materials'][0]

    def test_editable_bezier_curve_is_not_silently_treated_as_text_only(self):
        material = self.deck()
        self.assertEqual(material['visualInfo']['needsRecognition'], 1,
                         'Editable slide curves must enter vision recognition')
        snapshot = self.s.dispatch('cloud.snapshot', dict(action='image', materialId=material['id']))
        self.assertEqual(len(snapshot['slidePages']), 1)
        targets = self.s.dispatch('material.slide_images', dict(segmentId=material['segments'][0]['id']))['images']
        self.assertTrue(any(item.get('dataUrl') for item in targets), targets)
        vector=next(item for item in targets if item['id']=='vector-page')
        svg=base64.b64decode(vector['dataUrl'].split(',')[1]).decode()
        self.assertIn('C144 252 129.6 0 172.8 7.2',svg)
        self.assertIn('204,34,68',svg)
        self.assertEqual(vector['warnings'],[])
        self.s.dispatch('pipeline.enqueue',dict(materialIds=[material['id']]))
        self.assertEqual(self.s.dispatch('pipeline.list',{})[0]['state'],'queued_recognize')

    def test_upgrade_discovers_missing_curves_without_replacing_user_edits(self):
        material=self.deck();key=material['segments'][0]['id']
        payload=json.loads(self.s.db.execute('SELECT payload FROM slide_pages WHERE segment_id=?',(key,)).fetchone()[0])
        payload['images']=[];payload.pop('vectorCount');payload.pop('extractorVersion')
        with self.s.db:
            self.s.db.execute('UPDATE slide_pages SET payload=?,recognized=1 WHERE segment_id=?',(json.dumps(payload),key))
            self.s.db.execute('UPDATE segments SET text=?,version=2,reviewed=1 WHERE id=?',('我的补充与旧识别说明',key))
        fresh=self.s.lesson(self.lesson['id'])['materials'][0]
        self.assertEqual(fresh['visualInfo']['needsRecognition'],1)
        self.assertEqual(fresh['segments'][0]['text'],'我的补充与旧识别说明')
        targets=self.s.dispatch('cloud.snapshot',dict(action='image',materialId=material['id']))['slidePages']
        self.assertEqual(targets[0]['preserve_text'],'我的补充与旧识别说明')
        self.assertEqual(fresh['segments'][0]['id'],key)
        self.assertEqual(self.s.lesson(self.lesson['id'])['materials'][0]['segments'][0]['version'],2)

    def test_automatic_reference_confirmation_does_not_block_transcript_organization(self):
        material=self.deck();key=material['segments'][0]['id']
        snap=self.s.dispatch('cloud.snapshot',dict(action='image',materialId=material['id']))
        q=self.s.dispatch('cloud.quote',dict(snapshot=snap,reserved=.1,model='fixture'))
        self.s.dispatch('cloud.claim',dict(id=q['id']))
        self.s.dispatch('cloud.finish',dict(id=q['id'],result={'segments':[dict(segmentId=key,page='幻灯片 1',text=material['segments'][0]['text']+'\n红色曲线先上升后下降。')]},cost=.01))
        self.s.dispatch('cloud.adopt',dict(id=q['id']))
        path=self.root/'课堂转写.txt';path.write_text('老师讲了膜电位曲线。',encoding='utf8')
        transcript=self.s.import_material(self.lesson['id'],path)['materials'][-1]
        self.s.dispatch('pipeline.enqueue',dict(materialIds=[material['id'],transcript['id']]))
        proof=self.s.dispatch('cloud.snapshot',dict(action='proofread',materialId=transcript['id'],automatic=True,handsFree=True))
        q=self.s.dispatch('cloud.quote',dict(snapshot=proof,reserved=.1,model='fixture'));self.s.dispatch('cloud.claim',dict(id=q['id']))
        self.s.dispatch('cloud.finish',dict(id=q['id'],result={'segments':[dict(segmentId=transcript['segments'][0]['id'],edits=[])]},cost=.01))
        self.s.dispatch('pipeline.step',dict(materialId=transcript['id'],state='proofreading',jobId=q['id']))
        self.s.dispatch('pipeline.finish_proofread',dict(materialId=transcript['id']))
        # The same recognized reference is now automatically confirmed, with
        # exactly the same text and version, before the next queue iteration.
        self.s.dispatch('pipeline.reference_ready',dict(materialId=material['id']))
        self.s.dispatch('pipeline.organize_local',dict(materialId=transcript['id']))
        rows=self.s.dispatch('pipeline.list',{})
        self.assertTrue(all(row['state']=='ready' for row in rows),rows)
        with self.s.db:self.s.db.execute('UPDATE segments SET text=text||?,version=version+1 WHERE id=?',('人工改动',key))
        self.assertFalse(self.s.pipeline_store.resolved(self.s,transcript['id']))

    def test_grouped_images_are_not_duplicated_and_arrows_enter_the_same_snapshot(self):
        from PIL import Image
        from pptx.enum.shapes import MSO_CONNECTOR,MSO_SHAPE
        deck=Presentation();slide=deck.slides.add_slide(deck.slide_layouts[6]);group=slide.shapes.add_group_shape()
        png=self.root/'figure.png';Image.new('RGB',(300,200),'blue').save(png)
        group.shapes.add_picture(str(png),Inches(1),Inches(1),width=Inches(2))
        group.shapes.add_shape(MSO_SHAPE.RIGHT_ARROW,Inches(3),Inches(1),Inches(1),Inches(.4))
        group.shapes.add_connector(MSO_CONNECTOR.STRAIGHT,Inches(1),Inches(3),Inches(4),Inches(3))
        target=self.root/'组合图.pptx';deck.save(target)
        material=self.s.import_material(self.lesson['id'],target)['materials'][0]
        self.assertEqual(material['visualInfo']['imageCount'],2) # One picture, one complete vector snapshot.
        images=self.s.dispatch('material.slide_images',dict(segmentId=material['segments'][0]['id']))['images']
        self.assertEqual(len(images),2)
        self.assertEqual(images[-1].get('warnings'),[])
        svg=base64.b64decode(images[-1]['dataUrl'].split(',')[1]).decode()
        self.assertIn('scale(1 1) translate(-72 -72)',svg)
        self.assertIn('<path d=',svg)

    def test_unsupported_geometry_is_explicitly_reported_but_other_curves_remain(self):
        from worker.slide_vector import Renderer
        from pptx.enum.shapes import MSO_SHAPE
        deck=Presentation();slide=deck.slides.add_slide(deck.slide_layouts[6])
        shape=slide.shapes.add_shape(MSO_SHAPE.RECTANGLE,Inches(1),Inches(1),Inches(2),Inches(1))
        shape._element.spPr.prstGeom.set('prst','unknownGeometry')
        data,warnings=Renderer(deck,slide).render()
        self.assertTrue(data.startswith('data:image/svg+xml;base64,'))
        self.assertIn('未支持的预设图形',warnings[0])

    def test_preset_geometry_formulas_all_render_without_guessing(self):
        from worker.slide_vector import presets,geometry
        for name,preset in presets().items():
            with self.subTest(name=name):
                self.assertTrue(geometry(preset,400,250),name)

    def test_dark_background_and_text_color_are_retained(self):
        from worker.slide_vector import Renderer
        from pptx.dml.color import RGBColor
        deck=Presentation();slide=deck.slides.add_slide(deck.slide_layouts[6])
        fill=slide.background.fill;fill.solid();fill.fore_color.rgb=RGBColor(16,24,40)
        text=slide.shapes.add_textbox(Inches(1),Inches(1),Inches(5),Inches(1))
        text.text='电荷 Ca²⁺';text.text_frame.paragraphs[0].runs[0].font.color.rgb=RGBColor(255,255,255)
        data,warnings=Renderer(deck,slide).render();svg=base64.b64decode(data.split(',')[1]).decode()
        self.assertIn('rgba(16,24,40,1)',svg);self.assertIn('rgba(255,255,255,1)',svg);self.assertEqual(warnings,[])

    def test_small_pdf_bezier_curve_is_detected_even_with_a_text_layer(self):
        from pypdf import PdfWriter
        from pypdf.generic import DictionaryObject,NameObject,DecodedStreamObject
        writer=PdfWriter();page=writer.add_blank_page(600,400)
        font=DictionaryObject({NameObject('/Type'):NameObject('/Font'),NameObject('/Subtype'):NameObject('/Type1'),NameObject('/BaseFont'):NameObject('/Helvetica')})
        page[NameObject('/Resources')]=DictionaryObject({NameObject('/Font'):DictionaryObject({NameObject('/F1'):writer._add_object(font)})})
        content=DecodedStreamObject();content.set_data(b'BT /F1 12 Tf 20 350 Td (Curve in an inset) Tj ET 20 20 m 22 35 35 15 40 25 c S')
        page[NameObject('/Contents')]=writer._add_object(content);target=self.root/'局部小曲线.pdf';writer.write(target)
        material=self.s.import_material(self.lesson['id'],target)['materials'][0]
        self.assertIn('Curve in an inset',material['segments'][0]['text'])
        self.assertEqual(material['pdfInfo']['needsRecognition'],1)
        key=material['segments'][0]['id']
        with self.s.db:
            self.s.db.execute('UPDATE pdf_pages SET has_visual=0,recognized=1 WHERE segment_id=?',(key,))
            self.s.db.execute('UPDATE pdf_scan_versions SET version=3 WHERE material_id=?',(material['id'],))
            self.s.db.execute('UPDATE segments SET text=?,version=2 WHERE id=?',('我保留的补充',key))
        upgraded=self.s.lesson(self.lesson['id'])['materials'][0]
        self.assertEqual(upgraded['pdfInfo']['needsRecognition'],1)
        self.assertEqual(upgraded['segments'][0]['id'],key)
        self.assertEqual(upgraded['segments'][0]['text'],'我保留的补充')

    def test_visible_layout_and_master_diagrams_are_read_and_hidden_backgrounds_are_skipped(self):
        import copy
        base=self.deck()
        for layer in ['layout','master']:
            with self.subTest(layer=layer):
                deck=Presentation(self.s.asset(base['id'])['path']);slide=deck.slides[0]
                source=slide.slide_layout if layer=='layout' else slide.slide_layout.slide_master
                for shape in list(slide.shapes)[1:]:
                    source.shapes._spTree.insert_element_before(copy.deepcopy(shape._element),'p:extLst')
                    slide.shapes._spTree.remove(shape._element)
                target=self.root/(layer+'.pptx');deck.save(target)
                material=self.s.import_material(self.lesson['id'],target)['materials'][-1]
                self.assertEqual(material['visualInfo']['needsRecognition'],1)
                self.assertIn('膜电位（mV）',material['segments'][0]['text'])
                images=self.s.dispatch('material.slide_images',dict(segmentId=material['segments'][0]['id']))['images']
                svg=base64.b64decode(images[-1]['dataUrl'].split(',')[1]).decode()
                self.assertIn('C144 252',svg);self.assertEqual(images[-1]['warnings'],[])
                slide._element.set('showMasterSp','0');hidden=self.root/('hidden-'+layer+'.pptx');deck.save(hidden)
                material=self.s.import_material(self.lesson['id'],hidden)['materials'][-1]
                self.assertEqual(material['visualInfo']['needsRecognition'],0)


if __name__ == '__main__':
    unittest.main()
