import base64,io,json,tempfile,unittest
from pathlib import Path
from PIL import Image
from pptx import Presentation
from pptx.chart.data import CategoryChartData
from pptx.enum.chart import XL_CHART_TYPE
from pptx.util import Inches
from pypdf import PdfWriter
from pypdf.generic import DictionaryObject,NameObject,DecodedStreamObject
from worker.main import Store

class VisualAndBillingTests(unittest.TestCase):
    def setUp(self):
        base=Path(__file__).resolve().parents[1]/'.test-artifacts';base.mkdir(exist_ok=True)
        self.tmp=tempfile.TemporaryDirectory(dir=base);self.root=Path(self.tmp.name);self.s=Store(self.root/'library');self.c=self.s.create_course('图表测试');self.l=self.s.create_lesson(self.c['id'],'一课')
    def tearDown(self):self.s.db.close();self.tmp.cleanup()
    def call(self,method,**p):return self.s.dispatch(method,p)
    def deck(self,pictures=True):
        deck=Presentation();slide=deck.slides.add_slide(deck.slide_layouts[6])
        slide.shapes.add_textbox(Inches(.3),Inches(.2),Inches(6),Inches(.5)).text='已有课件文字'
        data=CategoryChartData();data.categories=['对照组','实验组'];data.add_series('响应值',[10,25])
        chart=slide.shapes.add_chart(XL_CHART_TYPE.COLUMN_CLUSTERED,Inches(.3),Inches(1),Inches(5),Inches(3),data).chart
        chart.has_title=True;chart.chart_title.text_frame.text='响应曲线（原单位）'
        if pictures:
            image=self.root/'figure.png';Image.new('RGB',(800,400),'white').save(image)
            slide.shapes.add_picture(str(image),Inches(6),Inches(1),width=Inches(2))
            shape=slide.shapes.add_picture(str(image),Inches(6),Inches(3),width=Inches(2));shape.crop_left=.5
        target=self.root/'图文课件.pptx';deck.save(target)
        return self.s.import_material(self.l['id'],target)['materials'][-1]
    def test_native_chart_data_and_reused_cropped_pictures_are_not_lost(self):
        m=self.deck();self.assertEqual(m['visualInfo']['imageCount'],2);self.assertEqual(m['visualInfo']['nativeCharts'],1)
        self.assertIn('响应曲线（原单位）',m['segments'][0]['text']);self.assertIn('| 实验组 | 25 |',m['segments'][0]['text'])
        images=self.call('material.slide_images',segmentId=m['segments'][0]['id'])['images'];self.assertEqual(len(images),2)
        widths=[Image.open(io.BytesIO(base64.b64decode(item['dataUrl'].split(',')[1]))).width for item in images];self.assertEqual(widths,[800,400])
        self.call('pipeline.enqueue',materialIds=[m['id']]);self.assertEqual(self.call('pipeline.list')[0]['state'],'queued_recognize')
        with self.assertRaisesRegex(ValueError,'图片待识别'):self.call('pipeline.reference_ready',materialId=m['id'])
    def test_native_chart_only_is_available_without_a_paid_image_request(self):
        m=self.deck(False);self.assertEqual(m['visualInfo']['needsRecognition'],0)
        self.call('pipeline.enqueue',materialIds=[m['id']]);self.assertEqual(self.call('pipeline.list')[0]['state'],'queued_proofread')
        self.call('pipeline.reference_ready',materialId=m['id']);self.assertTrue(self.s.lesson(self.l['id'])['materials'][0]['segments'][0]['reviewed'])
    def test_full_slide_image_background_is_not_mistaken_for_empty_slide(self):
        from pptx.oxml import parse_xml
        deck=Presentation();slide=deck.slides.add_slide(deck.slide_layouts[6]);image=self.root/'背景.png';Image.new('RGB',(800,500),'white').save(image)
        picture=slide.shapes.add_picture(str(image),0,0,width=deck.slide_width);rid=picture._element.xpath('.//a:blip')[0].get('{http://schemas.openxmlformats.org/officeDocument/2006/relationships}embed')
        bg=parse_xml(f'<p:bg xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:bgPr><a:blipFill><a:blip r:embed="{rid}"/><a:stretch><a:fillRect/></a:stretch></a:blipFill><a:effectLst/></p:bgPr></p:bg>')
        slide._element.cSld.insert(0,bg);slide.shapes._spTree.remove(picture._element);target=self.root/'背景课件.pptx';deck.save(target)
        m=self.s.import_material(self.l['id'],target)['materials'][0];self.assertEqual(m['visualInfo']['needsRecognition'],1)
        self.call('pipeline.enqueue',materialIds=[m['id']]);self.assertEqual(self.call('pipeline.list')[0]['state'],'queued_recognize')
    def test_slide_vision_adoption_preserves_identity_and_enters_reference_evidence(self):
        m=self.deck();snap=self.call('cloud.snapshot',action='image',materialId=m['id'],automatic=True);self.assertEqual(len(snap['slidePages']),1)
        q=self.call('cloud.quote',snapshot=snap,reserved=.2,model='fixture');self.call('cloud.claim',id=q['id'])
        text=m['segments'][0]['text']+'\n图示说明：膜上的受体与配体结合。'
        self.call('cloud.finish',id=q['id'],result={'segments':[dict(segmentId=m['segments'][0]['id'],page='幻灯片 1',text=text)]},cost=.01);self.call('cloud.adopt',id=q['id'])
        fresh=self.s.lesson(self.l['id'])['materials'][0];self.assertEqual(fresh['segments'][0]['id'],m['segments'][0]['id']);self.assertEqual(fresh['created'],m['created']);self.assertEqual(fresh['visualInfo']['needsRecognition'],0)
        f=self.root/'课堂.txt';f.write_text('老师讲了受体与配体。',encoding='utf-8');transcript=self.s.import_material(self.l['id'],f)['materials'][-1]
        proof=self.call('cloud.snapshot',action='proofread',materialId=transcript['id']);self.assertIn('图示说明',proof['referenceEvidence'][0]['text'])
        # Re-recognition must be used instead of the first saved OCR edition.
        with self.s.db:self.s.db.execute('UPDATE segments SET text=text||?,version=version+1 WHERE id=?',('\n新版图示说明',m['segments'][0]['id']))
        proof=self.call('cloud.snapshot',action='proofread',materialId=transcript['id']);self.assertIn('新版图示说明',proof['referenceEvidence'][0]['text']);self.s.cloud_store.check_snapshot(self.s,proof)
    def test_legacy_slide_metadata_adds_chart_data_without_overwriting_edits(self):
        m=self.deck();key=m['segments'][0]['id']
        with self.s.db:self.s.db.execute('DELETE FROM slide_pages');self.s.db.execute('UPDATE segments SET text=?,original=? WHERE id=?',('人工补充的内容','旧版只提取文字',key))
        new=self.s.lesson(self.l['id'])['materials'][0];self.assertTrue(new['segments'][0]['text'].startswith('人工补充的内容'));self.assertIn('响应曲线',new['segments'][0]['text']);self.assertEqual(new['visualInfo']['imageCount'],2)
        self.assertTrue(self.call('cloud.snapshot',action='image',materialId=m['id'])['slidePages'][0]['preserve_text'].startswith('人工补充的内容'))
    def test_pdf_with_text_and_only_two_vector_paths_is_recognized(self):
        out=self.root/'少量矢量图.pdf';writer=PdfWriter();page=writer.add_blank_page(600,400)
        font=DictionaryObject({NameObject('/Type'):NameObject('/Font'),NameObject('/Subtype'):NameObject('/Type1'),NameObject('/BaseFont'):NameObject('/Helvetica')})
        page[NameObject('/Resources')]=DictionaryObject({NameObject('/Font'):DictionaryObject({NameObject('/F1'):writer._add_object(font)})})
        content=DecodedStreamObject();content.set_data(b'BT /F1 12 Tf 20 350 Td (Existing text) Tj ET 20 20 m 250 20 l S 20 20 m 20 250 l S')
        page[NameObject('/Contents')]=writer._add_object(content);writer.write(out)
        m=self.s.import_material(self.l['id'],out)['materials'][0];self.assertEqual(m['pdfInfo']['needsRecognition'],1);self.assertIn('Existing text',m['segments'][0]['text'])
        with self.s.db:self.s.db.execute('UPDATE pdf_pages SET has_visual=0');self.s.db.execute('DELETE FROM pdf_scan_versions')
        self.assertEqual(self.s.lesson(self.l['id'])['materials'][0]['pdfInfo']['needsRecognition'],1)
    def quote(self,cost=None,done=True):
        q=self.call('cloud.quote',snapshot={'action':'test','target':'connection','evidence':[],'blocks':[]},reserved=2,model='fixture');self.call('cloud.claim',id=q['id'])
        if done:self.call('cloud.finish',id=q['id'],result={'ok':True},cost=cost)
        return q['id']
    def test_white_background_of_a_text_pdf_does_not_consume_vision_budget(self):
        out=self.root/'纯文字背景.pdf';writer=PdfWriter();page=writer.add_blank_page(600,400)
        font=DictionaryObject({NameObject('/Type'):NameObject('/Font'),NameObject('/Subtype'):NameObject('/Type1'),NameObject('/BaseFont'):NameObject('/Helvetica')})
        page[NameObject('/Resources')]=DictionaryObject({NameObject('/Font'):DictionaryObject({NameObject('/F1'):writer._add_object(font)})})
        content=DecodedStreamObject();content.set_data(b'1 1 1 rg 0 0 600 400 re f 0 0 0 rg BT /F1 12 Tf 20 350 Td (Text only) Tj ET')
        page[NameObject('/Contents')]=writer._add_object(content);writer.write(out)
        m=self.s.import_material(self.l['id'],out)['materials'][0];self.assertEqual(m['pdfInfo']['needsRecognition'],0)
        self.call('pipeline.enqueue',materialIds=[m['id']]);self.assertEqual(self.call('pipeline.list')[0]['state'],'queued_proofread')
    def test_bill_snapshot_separates_invoice_estimates_and_unknown_reserves(self):
        known=self.quote(20);unknown=self.quote();running=self.quote(done=False)
        before=self.call('cloud.budget');self.assertEqual(before['used'],24);self.assertIsNone(before['billAmount'])
        bill=self.call('cloud.bill_set',scope='cn-beijing-all-models-month',amount=1.83)
        self.assertEqual(bill['billAmount'],1.83);self.assertEqual(bill['standardEstimate'],20);self.assertAlmostEqual(bill['used'],5.83);self.assertEqual(bill['uncertainReserve'],2);self.assertEqual(bill['runningReserve'],2)
        self.quote(.1);after=self.call('cloud.budget');self.assertAlmostEqual(after['used'],5.93);self.assertAlmostEqual(after['unreconciledEstimate'],.1)
        self.assertEqual(self.call('cloud.job',id=known)['cost'],20);self.assertIsNone(self.call('cloud.job',id=unknown)['cost'])
        self.call('cloud.bill_clear');self.assertAlmostEqual(self.call('cloud.budget')['used'],24.1)
    def test_bill_scope_and_invalid_amounts_cannot_release_budget(self):
        self.quote(20)
        for p in [dict(amount=1.83,scope='one-day'),dict(amount=float('nan'),scope='cn-beijing-all-models-month'),dict(amount=-1,scope='cn-beijing-all-models-month')]:
            with self.assertRaises(ValueError):self.call('cloud.bill_set',**p)
        self.assertEqual(self.call('cloud.budget')['used'],20)
