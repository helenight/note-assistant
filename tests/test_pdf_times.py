import base64,json,tempfile,unittest
from pathlib import Path
from PIL import Image
from worker.main import Store,text_document

class PdfAndTimeTests(unittest.TestCase):
    def setUp(self):
        base=Path(__file__).resolve().parents[1]/'.test-artifacts';base.mkdir(exist_ok=True)
        self.tmp=tempfile.TemporaryDirectory(dir=base);self.root=Path(self.tmp.name);self.s=Store(self.root/'library');self.c=self.s.create_course('细胞生物学');self.l=self.s.create_lesson(self.c['id'],'第一课','第一章')
    def tearDown(self):self.s.db.close();self.tmp.cleanup()
    def call(self,m,**p):return self.s.dispatch(m,p)
    def scan(self):
        f=self.root/'扫描页.pdf';im=Image.new('RGB',(600,800),'white');im.save(f,'PDF',save_all=True,append_images=[im]);im.close();return self.s.import_material(self.l['id'],f)['materials'][-1]
    def test_scanned_pdf_can_render_and_enqueues_recognition_before_proofreading(self):
        m=self.scan();self.assertEqual(m['pdfInfo']['needsRecognition'],2)
        self.assertTrue(self.call('material.pdf_page',segmentId=m['segments'][0]['id'])['dataUrl'].startswith('data:image/jpeg;base64,'))
        self.call('pipeline.enqueue',materialIds=[m['id']]);self.assertEqual(self.call('pipeline.list')[0]['state'],'queued_recognize')
        snap=self.call('cloud.snapshot',action='image',materialId=m['id']);self.assertEqual([p['page'] for p in snap['pdfPages']],['第 1 页','第 2 页'])
    def test_pdf_adoption_preserves_page_ids_import_time_and_stops_stale_adoption(self):
        m=self.scan();snap=self.call('cloud.snapshot',action='image',materialId=m['id']);q=self.call('cloud.quote',snapshot=snap,reserved=.02,model='fixture');self.call('cloud.claim',id=q['id'])
        spans=[dict(segmentId=p['id'],page=p['page'],text='识别的公式 $Ca^{2+}$ 与图表说明。') for p in snap['pdfPages']]
        self.call('cloud.finish',id=q['id'],result={'segments':spans},cost=.02);self.call('cloud.adopt',id=q['id'])
        new=self.s.lesson(self.l['id'])['materials'][0];self.assertEqual(new['created'],m['created']);self.assertEqual([p['id'] for p in new['segments']],[p['id'] for p in m['segments']]);self.assertEqual(new['pdfInfo']['needsRecognition'],0);self.assertEqual(new['segments'][0]['original'],spans[0]['text'])
        old=self.call('cloud.snapshot',action='image',materialId=m['id']);self.s.save_segment(new['segments'][0]['id'],'手工校对',2)
        with self.assertRaises(ValueError):self.s.cloud_store.check_snapshot(self.s,old)
    def test_pdf_rejects_omitted_or_wrong_pages_and_accounts_for_usage(self):
        m=self.scan();snap=self.call('cloud.snapshot',action='image',materialId=m['id']);q=self.call('cloud.quote',snapshot=snap,reserved=.01,model='fixture');self.call('cloud.claim',id=q['id'])
        job=self.call('cloud.finish',id=q['id'],result={'segments':[dict(segmentId=snap['pdfPages'][0]['id'],page='第 1 页',text='不完整')]},cost=.01)
        self.assertEqual(job['status'],'failed');self.assertEqual(self.s.lesson(self.l['id'])['materials'][0]['segments'][0]['text'],'');self.assertEqual(job['cost'],.01)
    def test_generation_and_creation_times_survive_edits_versions_trash_and_restart(self):
        f=self.root/'文字.txt';f.write_text('膜蛋白运输',encoding='utf-8');m=self.s.import_material(self.l['id'],f)['materials'][0];span=m['segments'][0];self.s.confirm_segment(span['id'],1)
        snap=self.call('cloud.snapshot',action='notes',lessonId=self.l['id']);q=self.call('cloud.quote',snapshot=snap,reserved=.01,model='fixture');self.call('cloud.claim',id=q['id'])
        point=dict(title='膜运输',kind='机制',text='确认文字',sourceIds=[span['id']]);self.call('cloud.finish',id=q['id'],result={'blocks':[point],'summary':[point]},cost=.01);self.call('cloud.adopt',id=q['id'])
        b=self.s.lesson(self.l['id'])['blocks'][0];self.assertTrue(b['generatedAt']);created=b['createdAt'];generated=b['generatedAt']
        updated=self.s.save_block(b['id'],b['title'],b['kind'],text_document('编辑的内容'),[span['id']],b['version'])['blocks'][0];self.assertEqual(updated['generatedAt'],generated)
        p=dict(kind='block',blockId=b['id']);removed=self.call('trash.delete',**p,signature=self.call('trash.preview',**p)['signature']);self.call('trash.restore',id=removed['id'])
        self.s.db.close();self.s=Store(self.root/'library');new=self.s.lesson(self.l['id'])['blocks'][0];self.assertEqual(new['createdAt'],created);self.assertEqual(new['generatedAt'],generated)
    def test_legacy_time_is_labelled_instead_of_fabricating_generation(self):
        b=self.s.add_block(self.l['id'])['blocks'][0]
        with self.s.db:self.s.db.execute('DELETE FROM block_timestamps WHERE block_id=?',(b['id'],))
        self.s.db.close();self.s=Store(self.root/'library');b=self.s.lesson(self.l['id'])['blocks'][0];self.assertEqual(b['timeOrigin'],'legacy');self.assertIsNone(b['generatedAt'])
    def test_upgrade_matches_previously_imported_share_transcript_without_reupload(self):
        f=self.root/'课堂内容_分享原文.txt';f.write_text('已有转写文字',encoding='utf-8');m=self.s.import_material(self.l['id'],f)['materials'][0]
        other=self.root/'其他参考.txt';other.write_text('参考',encoding='utf-8');self.s.import_material(self.l['id'],other)
        a=self.root/'课堂内容.mp3';a.write_bytes(b'local audio fixture');audio=self.s.import_material(self.l['id'],a)['materials'][-1]
        with self.s.db:self.s.db.execute("DELETE FROM settings WHERE key='audio_pairing_v036'")
        self.s.db.close();self.s=Store(self.root/'library');data=self.s.lesson(self.l['id']);self.assertEqual(next(x for x in data['materials'] if x['id']==m['id'])['linkedAudioId'],audio['id'])
    def test_pdf_text_normalizes_compatibility_ideographs(self):
        from worker.pdf_material import _searchable
        self.assertEqual(_searchable('第⼀节 ⽅式'), '第一节 方式')
