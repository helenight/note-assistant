import tempfile,unittest
from pathlib import Path
from PIL import Image
from worker.main import Store

class PdfCheckpointTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parents[1]/'.test-artifacts');self.root=Path(self.tmp.name);self.s=Store(self.root/'library')
        c=self.s.create_course('曲线');self.lesson=self.s.create_lesson(c['id'],'一课')['id']
        image=Image.new('RGB',(300,400),'white');file=self.root/'课件.pdf';image.save(file,'PDF',save_all=True,append_images=[image]);image.close()
        self.m=self.s.import_material(self.lesson,file)['materials'][0]
    def tearDown(self):self.s.db.close();self.tmp.cleanup()
    def call(self,method,**params):return self.s.dispatch(method,params)
    def completed_page_then_failure(self):
        snap=self.call('cloud.snapshot',action='image',materialId=self.m['id'],automatic=True)
        q=self.call('cloud.quote',snapshot=snap,reserved=.2,model='fixture');self.call('cloud.claim',id=q['id'])
        segment=dict(segmentId=self.m['segments'][0]['id'],page='第 1 页',text='横轴时间，曲线先升后降。')
        self.call('cloud.checkpoint',id=q['id'],data=dict(kind='pdf-pages-v1',segments=[segment],usage=dict(batchesCompleted=1),knownCost=.01))
        self.call('cloud.finish',id=q['id'],status='unknown',cost=None,error='网络中断',usage=dict(batchesCompleted=1));return q['id'],segment
    def test_retry_loads_checkpoint_after_restart_without_publishing_or_rebilling_previous_page(self):
        job_id,segment=self.completed_page_then_failure();self.s.db.close();self.s=Store(self.root/'library')
        snap=self.call('cloud.snapshot',action='image',materialId=self.m['id'],automatic=True)
        self.assertEqual(snap.get('pdfCheckpoint',{}).get('segments'),[segment])
        self.assertEqual([s['text'] for s in self.s.lesson(self.lesson)['materials'][0]['segments']],['',''])
        self.assertEqual(self.call('cloud.job',id=job_id)['status'],'unknown')
        self.assertIsNone(self.call('cloud.job',id=job_id)['cost'])
    def test_manual_page_change_invalidates_reuse_without_hiding_unknown_old_cost(self):
        job_id,_=self.completed_page_then_failure();self.s.save_segment(self.m['segments'][0]['id'],'我的新校对',1)
        snap=self.call('cloud.snapshot',action='image',materialId=self.m['id'],automatic=True)
        self.assertEqual(snap.get('pdfCheckpoint',{}).get('segments',[]),[])
        self.assertIsNone(self.call('cloud.job',id=job_id)['cost'])
    def test_explicit_fresh_manual_recognition_does_not_reuse_automatic_partial_result(self):
        self.completed_page_then_failure();snap=self.call('cloud.snapshot',action='image',materialId=self.m['id'])
        self.assertNotIn('pdfCheckpoint',snap)
    def test_completed_structured_pages_are_durable_and_model_changes_invalidate_recognition_cache(self):
        snap=self.call('cloud.snapshot',action='image',materialId=self.m['id'],automatic=True)
        q=self.call('cloud.quote',snapshot=snap,reserved=.2,model='fixture');self.call('cloud.claim',id=q['id'])
        facts=dict(version=1,complete=True,facts=[dict(id='axis',kind='axis',text='横轴时间，纵轴响应。',visibleText='时间 响应')])
        segments=[dict(segmentId=p['id'],page=p['page'],text='横轴时间，纵轴响应，曲线先升后降。',pageEvidence=facts) for p in snap['pdfPages']]
        self.call('cloud.finish',id=q['id'],result=dict(segments=segments),cost=0);self.call('cloud.adopt',id=q['id'])
        self.s.db.close();self.s=Store(self.root/'library')
        next_snap=self.call('cloud.snapshot',action='image',materialId=self.m['id'],automatic=True)
        self.assertEqual(len(next_snap['pdfCheckpoint']['segments']),2)
        self.assertEqual(next_snap['pdfCheckpoint']['segments'][0]['pageEvidence']['model'],'fixture')
        self.call('settings.save',key='provider_config',value=dict(visionModel='another-model'))
        changed=self.call('cloud.snapshot',action='image',materialId=self.m['id'],automatic=True)
        self.assertEqual(changed['pdfCheckpoint']['segments'],[])
    def test_local_pdf_region_is_smaller_and_invalid_coordinates_are_rejected(self):
        import base64,io
        key=self.m['segments'][0]['id']
        full=self.call('material.pdf_page',segmentId=key)
        crop=self.call('material.pdf_page',segmentId=key,region=[.1,.1,.6,.6])
        with Image.open(io.BytesIO(base64.b64decode(full['dataUrl'].split(',')[1]))) as first, Image.open(io.BytesIO(base64.b64decode(crop['dataUrl'].split(',')[1]))) as second:
            self.assertLess(second.width,first.width);self.assertLess(second.height,first.height)
        with self.assertRaises(ValueError):self.call('material.pdf_page',segmentId=key,region=[.8,.2,.1,.8])
