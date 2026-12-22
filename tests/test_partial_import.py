import tempfile
import unittest
from pathlib import Path
from worker.main import Store


class PartialImportTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parents[1]/'.test-artifacts')
        self.root=Path(self.tmp.name);self.s=Store(self.root/'library')
        c=self.s.create_course('部分导入验证');self.lesson=self.s.create_lesson(c['id'],'一课')
        f=self.root/'课堂转写.txt';f.write_text('同学们我们来看膜转运机制。',encoding='utf8')
        self.good=self.s.import_material(self.lesson['id'],f)['materials'][-1]
        f=self.root/'损坏.pdf';f.write_bytes(b'not a pdf')
        self.bad=self.s.import_material(self.lesson['id'],f)['materials'][-1]

    def tearDown(self):self.s.db.close();self.tmp.cleanup()
    def call(self,method,**p):return self.s.dispatch(method,p)

    def ready(self):
        self.call('pipeline.enqueue',materialIds=[self.good['id']])
        snap=self.call('cloud.snapshot',action='proofread',materialId=self.good['id'],automatic=True,handsFree=True)
        q=self.call('cloud.quote',snapshot=snap,reserved=.1,model='fixture');self.call('cloud.claim',id=q['id'])
        self.call('cloud.finish',id=q['id'],result={'segments':[dict(segmentId=self.good['segments'][0]['id'],edits=[])]},cost=0)
        self.call('pipeline.step',materialId=self.good['id'],state='proofreading',jobId=q['id'])
        self.call('pipeline.finish_proofread',materialId=self.good['id']);self.call('pipeline.organize_local',materialId=self.good['id'])

    def test_failed_import_does_not_block_notes_from_ready_classroom_material(self):
        self.ready()
        self.assertIsNotNone(self.call('pipeline.notes_next',lessonId=self.lesson['id']))
        self.assertTrue(self.s.notes_store.all_ready(self.s,self.lesson['id']))

    def test_failed_import_is_not_queued_even_when_batch_contains_its_id(self):
        self.call('pipeline.enqueue',materialIds=[self.good['id'],self.bad['id']])
        self.assertEqual([r['material_id'] for r in self.call('pipeline.list')],[self.good['id']])

    def test_an_unprocessed_valid_material_still_blocks_automatic_notes(self):
        self.ready();f=self.root/'待处理课件.txt';f.write_text('这份合法资料尚未处理',encoding='utf8')
        self.s.import_material(self.lesson['id'],f)
        self.assertFalse(self.s.notes_store.all_ready(self.s,self.lesson['id']))
        self.assertIsNone(self.call('pipeline.notes_next',lessonId=self.lesson['id']))

    def test_only_failed_imports_never_start_notes(self):
        c=self.s.create_course('全部失败');lesson=self.s.create_lesson(c['id'],'失败资料')
        f=self.root/'损坏.pdf';data=self.s.import_material(lesson['id'],f)
        self.call('pipeline.enqueue',materialIds=data['importedIds'])
        self.assertFalse(self.s.notes_store.all_ready(self.s,lesson['id']))
        self.assertIsNone(self.call('notes.next',lessonId=lesson['id']))

    def test_each_import_reports_its_exact_new_identity_including_parser_failures(self):
        f=self.root/'新的课堂.txt';f.write_text('课堂已有内容。',encoding='utf8')
        data=self.s.import_material(self.lesson['id'],f)
        self.assertEqual(len(data['importedIds']),1);self.assertNotIn(data['importedIds'][0],[self.good['id'],self.bad['id']])
        f=self.root/'坏文档.docx';f.write_bytes(b'not a word document');data=self.s.import_material(self.lesson['id'],f)
        failed=next(m for m in data['materials'] if m['id']==data['importedIds'][0]);self.assertEqual(failed['status'],'failed')

    def test_old_successes_without_a_queue_are_recoverable_without_failed_files(self):
        self.assertEqual(self.s.lesson(self.lesson['id'])['unprocessedImportIds'],[self.good['id']])
        self.call('pipeline.enqueue',materialIds=[self.good['id']])
        self.assertEqual(self.s.lesson(self.lesson['id'])['unprocessedImportIds'],[])

    def test_an_existing_cloud_attempt_is_never_mistaken_for_an_unscheduled_import(self):
        snap=self.call('cloud.snapshot',action='proofread',materialId=self.good['id'])
        self.call('cloud.quote',snapshot=snap,reserved=.1,model='fixture')
        self.assertEqual(self.s.lesson(self.lesson['id'])['unprocessedImportIds'],[])

    def test_failed_namesake_transcript_does_not_prevent_audio_pairing_or_notes(self):
        f=self.root/'课堂转写.docx';f.write_bytes(b'broken word file')
        failed=self.s.import_material(self.lesson['id'],f)['importedIds'][0]
        f=self.root/'课堂.m4a';f.write_bytes(b'audio fixture')
        audio=self.s.import_material(self.lesson['id'],f)['importedIds'][0]
        data=self.call('review.match_audio',lessonId=self.lesson['id'])
        good=next(m for m in data['materials'] if m['id']==self.good['id'])
        self.assertEqual(good['linkedAudioId'],audio)
        self.assertFalse(self.s.db.execute('SELECT 1 FROM material_audio WHERE material_id=?',(failed,)).fetchone())
        self.ready();self.assertTrue(self.s.notes_store.all_ready(self.s,self.lesson['id']))

    def test_two_valid_namesake_transcripts_still_require_an_unambiguous_audio_choice(self):
        f=self.root/'课堂转写.md';f.write_text('同学们我们继续看运输机制。',encoding='utf8')
        self.s.import_material(self.lesson['id'],f)
        f=self.root/'课堂.m4a';f.write_bytes(b'audio fixture');self.s.import_material(self.lesson['id'],f)
        self.call('review.match_audio',lessonId=self.lesson['id'])
        self.assertFalse(self.s.db.execute('SELECT 1 FROM material_audio').fetchone())


if __name__=='__main__':unittest.main()
