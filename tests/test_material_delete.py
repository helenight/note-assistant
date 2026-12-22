import json
import tempfile
import unittest
from pathlib import Path
from worker.main import Store,text_document

class MaterialDeletionTests(unittest.TestCase):
    def setUp(self):
        base=Path(__file__).resolve().parents[1]/'.test-artifacts';base.mkdir(exist_ok=True)
        self.tmp=tempfile.TemporaryDirectory(dir=base);self.root=Path(self.tmp.name)
        self.s=Store(self.root/'library');self.course=self.s.create_course('细胞生物学')
        self.lesson=self.s.create_lesson(self.course['id'],'第一课','第一章')
        self.source=self.root/'课堂.srt';self.source.write_text('1\n00:00:00,000 --> 00:00:01,000\n钙离子调节。',encoding='utf-8')
        self.material=self.s.import_material(self.lesson['id'],self.source)['materials'][0]
        self.span=self.material['segments'][0];self.s.confirm_segment(self.span['id'],1)
        self.block=self.s.add_block(self.lesson['id'])['blocks'][0]
        self.s.save_block(self.block['id'],'钙离子','概念',text_document('保留笔记内容'),[self.span['id']],1)
    def tearDown(self):self.s.db.close();self.tmp.cleanup()
    def call(self,method,**p):return self.s.dispatch(method,p)
    def delete(self,**p):return self.call('trash.delete',**p,signature=self.call('trash.preview',**p)['signature'])
    def attach(self):
        f=self.root/'课堂.mp3';f.write_bytes(b'local-recording-fixture')
        audio=self.s.import_material(self.lesson['id'],f)['materials'][-1]
        self.call('review.audio_link',materialId=self.material['id'],audioId=audio['id'])
        return audio
    def test_delete_preserves_notes_and_owned_files_but_invalidates_sources(self):
        asset=Path(self.s.asset(self.material['id'])['path'])
        q=self.call('cloud.snapshot',action='notes',lessonId=self.lesson['id'])
        removed=self.delete(kind='material',materialId=self.material['id'])
        data=self.s.lesson(self.lesson['id']);self.assertEqual(data['materials'],[])
        self.assertEqual(self.s.document_text(data['blocks'][0]['content']),'保留笔记内容')
        self.assertEqual(data['blocks'][0]['source_stale'],1)
        self.assertTrue(self.source.exists());self.assertTrue(asset.exists())
        self.assertIn('资料已删除',self.s.export_lesson(self.lesson['id'],'markdown')['content'])
        for table,key in [('materials',self.material['id']),('segments',self.span['id'])]:
            with self.assertRaises(ValueError):self.s.exists(table,key)
        with self.assertRaises(ValueError):self.s.asset(self.material['id'])
        with self.assertRaises(ValueError):self.s.cloud_store.check_snapshot(self.s,q)
        self.call('trash.restore',id=removed['id']);data=self.s.lesson(self.lesson['id'])
        self.assertEqual(data['materials'][0]['segments'][0]['start'],0)
        self.assertEqual(data['blocks'][0]['source_stale'],1)
    def test_transcript_delete_includes_unique_audio_and_restore_keeps_timestamps(self):
        audio=self.attach();preview=self.call('trash.preview',kind='material',materialId=self.material['id'])
        self.assertEqual(preview['attached'],[audio['name']]);self.assertEqual(preview['materials'],2)
        removed=self.delete(kind='material',materialId=self.material['id']);self.assertEqual(self.s.lesson(self.lesson['id'])['materials'],[])
        self.call('trash.restore',id=removed['id']);data=self.s.lesson(self.lesson['id'])
        self.assertEqual(data['materials'][0]['linkedAudioId'],audio['id']);self.assertEqual(data['materials'][0]['segments'][0]['end'],1)
    def test_recording_delete_keeps_transcript_and_never_rebinds_deleted_audio(self):
        audio=self.attach();snap=self.call('cloud.snapshot',action='audio',materialId=self.material['id'])
        removed=self.delete(kind='material',materialId=audio['id']);data=self.call('review.match_audio',lessonId=self.lesson['id'])
        self.assertEqual(len(data['materials']),1);self.assertIsNone(data['materials'][0]['linkedAudioId'])
        self.assertEqual(data['materials'][0]['segments'][0]['start'],0)
        with self.assertRaises(ValueError):self.s.cloud_store.check_snapshot(self.s,snap)
        with self.assertRaises(ValueError):self.call('cloud.snapshot',action='audio',materialId=self.material['id'])
        self.call('trash.restore',id=removed['id']);self.assertEqual(self.s.lesson(self.lesson['id'])['materials'][0]['linkedAudioId'],audio['id'])
    def test_shared_recording_not_removed_with_one_transcript(self):
        audio=self.attach();f=self.root/'另一份.txt';f.write_text('另一份文字',encoding='utf-8')
        other=self.s.import_material(self.lesson['id'],f)['materials'][-1]
        self.call('review.audio_link',materialId=other['id'],audioId=audio['id'])
        self.delete(kind='material',materialId=self.material['id'])
        data=self.s.lesson(self.lesson['id']);self.assertEqual(len(data['materials']),2)
        self.assertEqual(next(m for m in data['materials'] if m['id']==other['id'])['linkedAudioId'],audio['id'])
    def test_delete_signature_prevents_losing_later_edits(self):
        p=dict(kind='material',materialId=self.material['id']);preview=self.call('trash.preview',**p)
        self.s.save_segment(self.span['id'],'后来的修改',1)
        with self.assertRaises(ValueError):self.call('trash.delete',**p,signature=preview['signature'])
        self.assertEqual(len(self.s.lesson(self.lesson['id'])['materials']),1)
    def test_deleted_reference_no_longer_used_and_existing_draft_becomes_stale(self):
        f=self.root/'待校对.txt';f.write_text('钙离子调节细胞',encoding='utf-8');other=self.s.import_material(self.lesson['id'],f)['materials'][-1]
        snap=self.call('cloud.snapshot',action='proofread',materialId=other['id'])
        self.assertTrue(snap['referenceEvidence'])
        self.delete(kind='material',materialId=self.material['id'])
        self.assertEqual(self.call('cloud.snapshot',action='proofread',materialId=other['id'])['referenceEvidence'],[])
        with self.assertRaises(ValueError):self.s.cloud_store.check_snapshot(self.s,snap)
    def test_running_job_finishes_billing_without_adopting_deleted_source(self):
        snap=self.call('cloud.snapshot',action='organize',materialId=self.material['id'])
        q=self.call('cloud.quote',snapshot=snap,reserved=.01,model='fixture');self.call('cloud.claim',id=q['id'])
        self.call('pipeline.enqueue',materialIds=[self.material['id']]);self.call('pipeline.step',materialId=self.material['id'],state='organizing',jobId=q['id'])
        self.delete(kind='material',materialId=self.material['id']);self.assertEqual(self.call('pipeline.list'),[])
        job=self.call('cloud.finish',id=q['id'],result={'segments':[{'segmentId':self.span['id'],'text':'钙离子调节。'}]},cost=.01)
        self.assertTrue(job['stale']);self.assertEqual(job['cost'],.01)
        with self.assertRaises(ValueError):self.call('cloud.adopt',id=q['id'])
        with self.assertRaises(ValueError):self.call('pipeline.finish_organize',materialId=self.material['id'])
        self.assertEqual(self.call('cloud.budget')['used'],.01)
    def test_restore_waits_for_parent_and_does_not_restart_queued_paid_work(self):
        self.call('pipeline.enqueue',materialIds=[self.material['id']])
        removed=self.delete(kind='material',materialId=self.material['id'])
        parent=self.delete(kind='lesson',lessonId=self.lesson['id'])
        with self.assertRaises(ValueError):self.call('trash.restore',id=removed['id'])
        self.call('trash.restore',id=parent['id']);self.assertEqual(self.s.lesson(self.lesson['id'])['materials'],[])
        self.call('trash.restore',id=removed['id']);self.assertEqual(self.call('pipeline.list')[0]['state'],'blocked')
    def test_ready_restores_without_another_paid_pipeline(self):
        self.call('pipeline.enqueue',materialIds=[self.material['id']])
        with self.s.db:self.s.db.execute("UPDATE material_pipeline SET state='ready' WHERE material_id=?",(self.material['id'],))
        removed=self.delete(kind='material',materialId=self.material['id']);self.call('trash.restore',id=removed['id'])
        self.assertEqual(self.call('pipeline.list')[0]['state'],'ready')
    def test_existing_note_can_be_edited_without_reusing_deleted_source_in_new_notes(self):
        self.delete(kind='material',materialId=self.material['id'])
        edited=self.s.save_block(self.block['id'],'继续学习','概念',text_document('继续编辑的正文'),[self.span['id']],2)['blocks'][0]
        self.assertEqual(edited['source_stale'],1);self.assertEqual(edited['sources'][0]['version'],1)
        added=self.s.add_block(self.lesson['id'])['blocks'][-1]
        with self.assertRaises(ValueError):self.s.save_block(added['id'],'新笔记','概念',text_document('新正文'),[self.span['id']],1)
        edited=self.s.save_block(edited['id'],edited['title'],edited['kind'],edited['content'],[],edited['version'])['blocks'][0]
        self.assertEqual(edited['source_stale'],0);self.assertEqual(edited['sources'],[])

if __name__=='__main__':unittest.main()
