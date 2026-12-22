import tempfile
import unittest
from pathlib import Path
from pptx import Presentation
from pptx.util import Inches
from worker.main import Store, text_document


class WorkflowTests(unittest.TestCase):
    def setUp(self):
        base = Path(__file__).resolve().parents[1] / '.test-artifacts'
        base.mkdir(exist_ok=True)
        self.temp = tempfile.TemporaryDirectory(dir=base)
        self.root = Path(self.temp.name)
        self.store = Store(self.root / 'library')
        self.course = self.store.create_course('动物生理学')
        self.lesson = self.store.create_lesson(self.course['id'], '第一课', '第一章')

    def tearDown(self):
        self.store.db.close()
        self.temp.cleanup()

    def block(self, sources):
        block = self.store.add_block(self.lesson['id'])['blocks'][-1]
        return self.store.save_block(block['id'], '笔记', '概念', text_document('人工正文'), sources, 1)['blocks'][-1]

    def deck(self):
        file = self.root / '批量课件.pptx'
        deck = Presentation()
        for text in ('神经调节', '体液调节', ''):
            slide = deck.slides.add_slide(deck.slide_layouts[6])
            if text: slide.shapes.add_textbox(Inches(1), Inches(1), Inches(4), Inches(1)).text = text
        deck.save(file)
        return self.store.import_material(self.lesson['id'], file)['materials'][-1]

    def entries(self, material):
        return [dict(segmentId=span['id'], text=span['text'], expectedVersion=span['version']) for span in material['segments']]

    def test_bulk_slides_preserve_pages_skip_empty_and_invalidate_changed_citations(self):
        material = self.deck()
        with self.store.db: self.store.db.execute('UPDATE segments SET original=?,text=? WHERE id=?', ('备注：', '备注：', material['segments'][2]['id']))
        material = self.store.lesson(self.lesson['id'])['materials'][-1]
        self.store.review_material(material['id'], self.entries(material), True)
        material = self.store.lesson(self.lesson['id'])['materials'][-1]
        self.assertEqual([s['reviewed'] for s in material['segments']], [1, 1, 0])
        self.assertEqual(material['status'], 'review')
        block = self.block(sources=[material['segments'][0]['id']])
        entries = self.entries(material)
        entries[0]['text'] = '已修订的神经调节'
        data = self.store.review_material(material['id'], entries, True)
        self.assertEqual(data['materials'][-1]['segments'][0]['original'], '神经调节')
        self.assertEqual(data['materials'][-1]['segments'][0]['version'], 2)
        self.assertEqual(data['blocks'][0]['id'], block['id'])
        self.assertEqual(data['blocks'][0]['source_stale'], 1)
        updated = data['materials'][-1]
        entries = self.entries(updated)
        entries[2]['text'] = '用户补充图表文字'
        data = self.store.review_material(material['id'], entries, True)
        self.assertEqual(data['materials'][-1]['status'], 'confirmed')
        self.assertEqual([s['id'] for s in data['materials'][-1]['segments']], [s['id'] for s in material['segments']])

    def test_bulk_conflict_and_duplicate_ids_never_partially_save(self):
        material = self.deck()
        entries = self.entries(material)
        entries[0]['text'] = '不应保存'
        entries[1]['expectedVersion'] = 0
        with self.assertRaisesRegex(ValueError, '本次修改未保存'):
            self.store.review_material(material['id'], entries, True)
        self.assertEqual(self.store.lesson(self.lesson['id'])['materials'][-1]['segments'], material['segments'])
        entries = self.entries(material)
        entries[1]['segmentId'] = entries[0]['segmentId']
        with self.assertRaises(ValueError): self.store.review_material(material['id'], entries, True)
        self.assertEqual(self.store.lesson(self.lesson['id'])['materials'][-1]['segments'], material['segments'])

    def test_mp3_import_is_audio_and_keeps_original(self):
        file = self.root / '录音.MP3'
        file.write_bytes(b'ID3-test-fixture')
        material = self.store.import_material(self.lesson['id'], file)['materials'][-1]
        self.assertEqual(material['kind'], 'audio')
        self.assertEqual(material['status'], 'needs_ai')
        copied = Path(self.store.asset(material['id'])['path'])
        self.assertEqual(copied.suffix, '.mp3')
        self.assertEqual(copied.read_bytes(), file.read_bytes())
        self.assertTrue(file.exists())

    def test_progress_persists_preserves_task_id_and_completes_without_error_message(self):
        file = self.root / '录音.mp3'
        file.write_bytes(b'fixture')
        material = self.store.import_material(self.lesson['id'], file)['materials'][-1]
        snap = self.store.dispatch('cloud.snapshot', dict(action='audio', materialId=material['id']))
        key = self.store.dispatch('cloud.quote', dict(snapshot=snap, reserved=.1, model='fixture'))['id']
        self.store.dispatch('cloud.claim', dict(id=key))
        self.store.dispatch('cloud.progress', dict(id=key, taskId='existing-task', stage='transcribe', message='排队', remoteStatus='PENDING'))
        self.store.dispatch('cloud.progress', dict(id=key, stage='transcribe', message='处理中', remoteStatus='RUNNING'))
        record = self.store.dispatch('cloud.job', dict(id=key))
        self.assertIsNone(record['error'])
        self.assertEqual(record['progress']['remoteStatus'], 'RUNNING')
        self.assertNotIn('task_id', record)
        started = record['progress']['startedAt']
        self.store.dispatch('cloud.recover', {})
        self.assertTrue(self.store.dispatch('cloud.job', dict(id=key))['canResume'])
        resumed = self.store.dispatch('cloud.resume', dict(id=key))
        self.assertEqual(resumed['task_id'], 'existing-task')
        record = self.store.dispatch('cloud.finish', dict(id=key, cost=.02, result={'segments':[{'page':'00:00–00:02','text':'完整转写'}]}))
        self.assertEqual(record['progress']['stage'], 'completed')
        self.assertEqual(record['progress']['startedAt'], started)
        self.assertIsNone(record['error'])

    def organize_job(self, material, result=None):
        snap = self.store.dispatch('cloud.snapshot', dict(action='organize', materialId=material['id']))
        key = self.store.dispatch('cloud.quote', dict(snapshot=snap, reserved=.1, model='fixture'))['id']
        self.store.dispatch('cloud.claim', dict(id=key))
        if result is None:
            result = {'segments': [dict(segmentId=s['id'], page=s['page'], text='知识点\n• '+s['text']) for s in material['segments'] if s['text'].strip()]}
        record = self.store.dispatch('cloud.finish', dict(id=key, cost=.02, result=result))
        return key, record

    def test_organize_unconfirmed_pages_keep_original_locations_and_require_review(self):
        material = self.deck()
        key, record = self.organize_job(material)
        self.assertEqual(record['status'], 'completed')
        self.assertEqual(self.store.lesson(self.lesson['id'])['materials'][0]['segments'], material['segments'])
        self.store.dispatch('cloud.adopt', dict(id=key))
        updated = self.store.lesson(self.lesson['id'])['materials'][0]
        for index, span in enumerate(updated['segments']):
            original = material['segments'][index]
            self.assertEqual((span['id'],span['page'],span['original']), (original['id'],original['page'],original['original']))
            self.assertEqual(span['reviewed'], 0)
            self.assertEqual(span['version'], 2 if original['text'] else 1)
        self.assertEqual(updated['status'], 'review')
        # Adopting again is idempotent.
        self.store.dispatch('cloud.adopt', dict(id=key))
        self.assertEqual(self.store.lesson(self.lesson['id'])['materials'][0], updated)

    def test_organize_confirmed_source_invalidates_citations_and_preserves_time(self):
        file = self.root / '转写.txt'; file.write_text('原文：刺激产生兴奋。', encoding='utf-8')
        material = self.store.import_material(self.lesson['id'], file)['materials'][0]
        span = material['segments'][0]
        with self.store.db: self.store.db.execute('UPDATE segments SET page=? WHERE id=?', ('00:00–01:00',span['id']))
        self.store.confirm_segment(span['id'], 1)
        self.block([span['id']])
        material = self.store.lesson(self.lesson['id'])['materials'][0]
        key, record = self.organize_job(material)
        self.store.dispatch('cloud.adopt', dict(id=key))
        data = self.store.lesson(self.lesson['id'])
        self.assertEqual(data['materials'][0]['segments'][0]['page'], '00:00–01:00')
        self.assertEqual(data['materials'][0]['segments'][0]['reviewed'], 0)
        self.assertEqual(data['blocks'][0]['source_stale'], 1)

    def test_organize_missing_duplicate_foreign_and_wrong_page_results_are_not_adopted(self):
        material = self.deck()
        result = [dict(segmentId=s['id'],page=s['page'],text='• '+s['text']) for s in material['segments'][:2]]
        for invalid in [result[:1], [result[0],result[0]], [result[0],{**result[1],'segmentId':'foreign'}], [result[0],{**result[1],'page':'错误页码'}]]:
            key, record = self.organize_job(material, {'segments':invalid})
            self.assertEqual(record['status'], 'failed')
            self.assertIsNone(record['result'])
            with self.assertRaises(ValueError): self.store.dispatch('cloud.adopt', dict(id=key))
        self.assertEqual(self.store.lesson(self.lesson['id'])['materials'][0]['segments'], material['segments'])

    def test_organize_material_edited_after_generation_rejects_stale_draft(self):
        material = self.deck()
        key, _ = self.organize_job(material)
        self.store.save_segment(material['segments'][0]['id'], '人工修改', 1)
        self.assertTrue(self.store.dispatch('cloud.job', dict(id=key))['stale'])
        with self.assertRaises(ValueError): self.store.dispatch('cloud.adopt', dict(id=key))
        self.assertEqual(self.store.lesson(self.lesson['id'])['materials'][0]['segments'][1], material['segments'][1])
