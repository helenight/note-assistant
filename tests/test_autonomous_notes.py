import json
import tempfile
import unittest
from pathlib import Path
from worker.main import Store


class AutonomousNotesTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parents[1]/'.test-artifacts');self.root=Path(self.temp.name);self.store=Store(self.root/'library')
        c=self.store.create_course('细胞生物学');self.lesson=self.store.create_lesson(c['id'],'跨膜运输')
        file=self.root/'课堂.txt';file.write_text('传地信息。神经调结。',encoding='utf-8');self.material=self.store.import_material(self.lesson['id'],file)['materials'][-1]
    def tearDown(self):self.store.db.close();self.temp.cleanup()
    def call(self,method,**p):return self.store.dispatch(method,p)
    def current(self):return self.store.lesson(self.lesson['id'])
    def job(self,snap,result):
        q=self.call('cloud.quote',snapshot=snap,reserved=.1,model='fixture');self.call('cloud.claim',id=q['id']);return self.call('cloud.finish',id=q['id'],result=result,cost=.01)
    def ready(self):
        s=self.material['segments'][0];snap=self.call('cloud.snapshot',action='proofread',materialId=self.material['id'],automatic=True,handsFree=True)
        edits=[dict(start=0,end=2,before='传地',after='传递',kind='文字',confidence='较确定',reason='错字',sourceIds=[]),dict(start=5,end=9,before='神经调结',after='神经调节',kind='术语',confidence='较确定',reason='模型遗漏出处',sourceIds=[])]
        self.call('pipeline.enqueue',materialIds=[self.material['id']]);job=self.job(snap,{'segments':[dict(segmentId=s['id'],page=s['page'],edits=edits)]})
        self.assertEqual(job['status'],'completed',job['error']);self.call('pipeline.step',materialId=self.material['id'],state='proofreading',jobId=job['id']);self.call('pipeline.finish_proofread',materialId=self.material['id']);self.call('pipeline.organize_local',materialId=self.material['id'])
    def notes(self,**changes):
        row=self.call('pipeline.notes_next');self.assertIsNotNone(row)
        snap=self.call('cloud.snapshot',action='notes',lessonId=self.lesson['id'],automaticNotes=True,replaceJobId=row['replaceJobId']);source=snap['evidence'][0]
        block=dict(title='神经调节',kind='概念',text='传递信息。未确认的专业术语按原文保留。',sourceIds=[source['id']],evidenceQuotes=[dict(sourceId=source['id'],quote='传递信息。')]);block.update(changes)
        job=self.job(snap,dict(blocks=[block],summary=[dict(title='复习',text='传递信息。',sourceIds=[source['id']])]))
        self.assertEqual(job['status'],'completed',job['error']);self.call('pipeline.notes_step',lessonId=row['lessonId'],fingerprint=row['fingerprint'],state='running',jobId=job['id'])
        self.call('pipeline.finish_notes',lessonId=self.lesson['id']);return job

    def test_stale_reference_context_does_not_turn_review_logs_into_lecture_evidence(self):
        file=self.root/'教材补充.txt';file.write_text('参考资料新增了可核对的专业术语。',encoding='utf8')
        book=self.store.import_material(self.lesson['id'],file)['materials'][-1]
        for span in book['segments']:self.store.confirm_segment(span['id'],span['version'])
        self.ready()
        span=self.store.exists('segments',book['segments'][0]['id'])
        self.store.save_segment(span['id'],span['text']+' 参考版本已更新。',span['version'])
        self.store.confirm_segment(span['id'],span['version']+1)
        source=next(e for e in self.call('cloud.snapshot',action='notes',lessonId=self.lesson['id'],automaticNotes=True)['evidence'] if e['materialId']==self.material['id'])
        self.assertNotIn('[待确认',source['text'])
        self.assertNotIn('AI 建议',source['text'])
        self.assertEqual(source['text'],'传递信息。神经调结。')
        self.assertTrue(source['uncertainties'])

    def test_unadopted_recording_transcription_is_a_separate_frozen_witness(self):
        audio=self.root/'课堂.mp3';audio.write_bytes(b'ID3')
        recording=self.store.import_material(self.lesson['id'],audio)['materials'][-1]
        self.call('review.audio_link',materialId=self.material['id'],audioId=recording['id'])
        self.ready()
        audio_snap=self.call('cloud.snapshot',action='audio',materialId=self.material['id'])
        job=self.job(audio_snap,dict(segments=[dict(page='00:00–00:02',text='录音中可以恢复的完整术语。',start=0,end=2)]))
        self.assertFalse(job['adopted'])
        snap=self.call('cloud.snapshot',action='notes',lessonId=self.lesson['id'],automaticNotes=True)
        self.assertEqual(snap['recordingWitnesses'][0]['jobId'],job['id'])
        self.assertEqual(snap['recordingWitnesses'][0]['segments'][0]['text'],'录音中可以恢复的完整术语。')
        self.assertNotIn('录音中可以恢复',snap['evidence'][0]['text'])
        self.assertEqual(snap['notesPolicyVersion'],21)
        self.assertEqual(snap['reviewRevisionVersion'],2)
        from worker.cloud_store import check_snapshot
        self.call('review.audio_link',materialId=self.material['id'],audioId=None)
        # The witness is frozen with the snapshot. Its evidence still names the
        # audio, so removing the live link must not invalidate an existing note
        # generation or silently replace the transcription it was built from.
        check_snapshot(self.store,snap)

    def direct(self):
        snap=self.call('cloud.snapshot',action='notes',lessonId=self.lesson['id'],automaticNotes=True,directNotes=True)
        q=self.call('cloud.quote',snapshot=snap,reserved=.1,model='fixture');self.call('cloud.claim',id=q['id'])
        return q,snap

    def finish_direct(self,q,snap):
        source=snap['evidence'][0]
        result=dict(blocks=[dict(title='已处理课堂内容',kind='概念',text='根据当前已处理的课堂文字整理。',sourceIds=[source['id']])],summary=[dict(title='摘要',text='已处理内容摘要。',sourceIds=[source['id']])])
        self.call('cloud.finish',id=q['id'],result=result,cost=.01);self.call('pipeline.finish_notes',lessonId=self.lesson['id'])

    def test_direct_generation_uses_processed_sources_and_does_not_wait_for_pending_materials(self):
        self.ready();file=self.root/'未处理.txt';file.write_text('未完成校对，不应混入本次结果。',encoding='utf8');pending=self.store.import_material(self.lesson['id'],file)['materials'][-1]
        self.call('pipeline.enqueue',materialIds=[pending['id']]);q,snap=self.direct()
        self.assertEqual([s['id'] for s in snap['evidence']],[self.material['segments'][0]['id']])
        self.assertEqual(self.current()['automaticNotes']['state'],'running')
        # Completing unrelated pending content during generation must not discard
        # a valid result grounded in the already selected, unchanged source.
        self.store.confirm_segment(pending['segments'][0]['id'],1)
        self.finish_direct(q,snap);self.assertEqual(self.current()['automaticNotes']['state'],'ready')
        self.assertEqual(len(self.current()['blocks']),1)

    def test_direct_generation_refuses_duplicate_start_and_keeps_unknown_jobs_for_explicit_retry(self):
        self.ready();q,snap=self.direct()
        with self.assertRaisesRegex(ValueError,'正在生成'):self.direct()
        self.call('cloud.recover');self.call('pipeline.recover')
        self.assertEqual(self.current()['automaticNotes']['state'],'interrupted')
        self.assertEqual(self.call('cloud.job',id=q['id'])['status'],'unknown')

    def test_direct_regeneration_replaces_previous_automatic_cards_but_preserves_manual_changes(self):
        self.ready();manual=self.store.add_block(self.lesson['id'])['blocks'][0]
        from worker.main import text_document
        self.store.save_block(manual['id'],'人工补充','概念',text_document('人工修改应保留。'),[],1)
        q,snap=self.direct();self.finish_direct(q,snap);first_ids={b['id'] for b in self.current()['blocks'] if b['id']!=manual['id']}
        next_q,next_snap=self.direct();self.assertEqual(next_snap['replaceJobId'],q['id']);self.finish_direct(next_q,next_snap)
        data=self.current();self.assertEqual(len(data['blocks']),2);self.assertIn(manual['id'],{b['id'] for b in data['blocks']});self.assertFalse(first_ids&{b['id'] for b in data['blocks']})

    def test_direct_completed_result_is_adopted_after_restart_without_another_paid_request(self):
        self.ready();q,snap=self.direct();source=snap['evidence'][0]
        result=dict(blocks=[dict(title='课堂内容',kind='概念',text='已处理课堂内容。',sourceIds=[source['id']])],summary=[dict(title='摘要',text='摘要。',sourceIds=[source['id']])])
        self.call('cloud.finish',id=q['id'],result=result,cost=.01);self.call('pipeline.recover')
        self.assertEqual(self.current()['automaticNotes']['state'],'finish_notes');self.call('pipeline.finish_notes',lessonId=self.lesson['id'])
        self.assertTrue(self.call('cloud.job',id=q['id'])['adopted']);self.assertEqual(len(self.call('cloud.list')),2)
    def test_no_confirmation_proofread_and_notes_finish_with_unknown_term_preserved(self):
        self.ready();m=self.current()['materials'][0];self.assertEqual(m['pipeline']['state'],'ready');self.assertEqual(m['pipeline']['applied'],1)
        self.assertTrue(m['segments'][0]['reviewed']);self.assertIn('神经调结',m['segments'][0]['text']);self.assertNotIn('[待确认：',m['segments'][0]['text']);self.assertEqual(m['segments'][0]['original'],'传地信息。神经调结。')
        review=self.call('proofread.list',materialId=m['id']);self.assertFalse(any(e['state']=='pending' for s in review['segments'] for e in s['edits']))
        job=self.notes();self.assertEqual(self.current()['automaticNotes']['state'],'ready');self.assertEqual(len(self.current()['blocks']),1);self.assertTrue(job['cost']>0);self.assertIsNone(self.call('pipeline.notes_next'))
    def test_invalid_quote_is_removed_but_source_location_remains(self):
        self.ready();job=self.notes(evidenceQuotes=[dict(sourceId=self.material['segments'][0]['id'],quote='模型编造引文')]);self.assertEqual(self.current()['blocks'][0]['kind'],'概念');self.assertEqual(job['result']['blocks'][0]['evidenceQuotes'],[]);self.assertEqual(job['result']['blocks'][0]['evidenceStatus'],'source_location');self.assertNotIn('含待确认内容',job['result']['summary'][0]['text'])
    def test_failed_or_ambiguous_notes_are_not_automatically_retried(self):
        self.ready();row=self.call('pipeline.notes_next');self.call('pipeline.notes_step',lessonId=row['lessonId'],fingerprint=row['fingerprint'],state='failed',error='费用待核对')
        self.assertIsNone(self.call('pipeline.notes_next'));self.call('pipeline.notes_retry',lessonId=self.lesson['id']);self.assertIsNotNone(self.call('pipeline.notes_next'))
    def test_explicit_regeneration_uses_current_sources_and_preserves_previous_edition(self):
        self.ready();previous=self.notes();self.assertIsNone(self.call('pipeline.notes_next'));self.call('pipeline.notes_regenerate',lessonId=self.lesson['id']);row=self.call('pipeline.notes_next');self.assertEqual(row['replaceJobId'],previous['id'])
        latest=self.notes();self.assertEqual(len(self.current()['blocks']),1);self.assertEqual(len(self.call('versions.list',lessonId=self.lesson['id'])),1);self.assertFalse(self.call('cloud.job',id=latest['id'])['stale'])
    def test_cached_refinement_only_reuses_this_lesson_and_unchanged_sources(self):
        self.ready();previous=self.notes();snap=self.call('cloud.snapshot',action='notes',lessonId=self.lesson['id'],automaticNotes=True,refineJobId=previous['id']);self.assertEqual(snap['refinement']['blocks'][0]['title'],'神经调节')
        span=self.current()['materials'][0]['segments'][0];self.store.save_segment(span['id'],span['text']+'新内容',span['version']);self.store.confirm_segment(span['id'],span['version']+1)
        with self.assertRaisesRegex(ValueError,'资料已有变化'):self.call('cloud.snapshot',action='notes',lessonId=self.lesson['id'],automaticNotes=True,refineJobId=previous['id'])
    def test_edition_update_preserves_human_edit_and_archives_untouched_old_auto_blocks(self):
        self.ready();self.notes();first=self.current()['blocks'][0]
        # Re-generate after a source update; old untouched automatic block is archived.
        span=self.current()['materials'][0]['segments'][0];self.store.save_segment(span['id'],span['text']+' 新内容。',span['version']);self.store.confirm_segment(span['id'],span['version']+1)
        self.notes();self.assertTrue(self.store.features_store.is_deleted(self.store,'blocks',first['id']));self.assertEqual(len(self.current()['blocks']),1)
        edited=self.current()['blocks'][0]
        from worker.main import text_document
        self.store.save_block(edited['id'],'我改的标题',edited['kind'],text_document('人工改写后的正文。'),[r['segmentId'] for r in edited['sources']],edited['version'])
        span=self.current()['materials'][0]['segments'][0];self.store.save_segment(span['id'],span['text']+' 第二次更新。',span['version']);self.store.confirm_segment(span['id'],span['version']+1)
        self.notes();self.assertFalse(self.store.features_store.is_deleted(self.store,'blocks',edited['id']));self.assertEqual(len(self.current()['blocks']),2);self.assertEqual(len(self.call('versions.list',lessonId=self.lesson['id'])),2)
    def test_source_change_or_deletion_before_adoption_prevents_old_draft(self):
        self.ready();row=self.call('pipeline.notes_next');snap=self.call('cloud.snapshot',action='notes',lessonId=self.lesson['id'],automaticNotes=True);sid=snap['evidence'][0]['id']
        job=self.job(snap,dict(blocks=[dict(title='知识',kind='概念',text='传递信息',sourceIds=[sid])],summary=[dict(title='复习',text='摘要',sourceIds=[sid])]))
        self.call('pipeline.notes_step',lessonId=row['lessonId'],fingerprint=row['fingerprint'],state='running',jobId=job['id']);s=self.store.exists('segments',sid);self.store.save_segment(sid,'最新人工稿',s['version'])
        with self.assertRaisesRegex(ValueError,'资料已变化'):self.call('pipeline.finish_notes',lessonId=self.lesson['id'])
        self.assertEqual(self.current()['blocks'],[])
    def test_upgrade_does_not_charge_for_previously_ready_lesson_and_restart_does_not_duplicate(self):
        self.ready();self.store.db.execute("DELETE FROM settings WHERE key='automatic_notes_v037'");self.store.db.commit();self.store.db.close();self.store=Store(self.root/'library')
        self.assertIsNone(self.call('pipeline.notes_next'));self.assertEqual(self.current()['automaticNotes']['state'],'baseline')

    def test_large_untimed_text_is_split_without_losing_content_or_inventing_timestamps(self):
        content=('😀Ca2+。这一句是课堂讲解。\n'*900).strip();file=self.root/'长课文.txt';file.write_text(content,encoding='utf-8')
        material=self.store.import_material(self.lesson['id'],file)['materials'][-1]
        self.assertGreater(len(material['segments']),1);self.assertEqual(''.join(s['original'] for s in material['segments']),content)
        self.assertTrue(all(len(s['text'])<=6000 and 'start' not in s for s in material['segments']))

    def test_changed_source_failure_is_persisted_and_filtered_qa_does_not_select_other_lesson(self):
        self.ready();row=self.call('pipeline.notes_next');self.call('pipeline.notes_step',lessonId=row['lessonId'],fingerprint=row['fingerprint'],state='running')
        span=self.current()['materials'][0]['segments'][0];self.store.save_segment(span['id'],span['text']+' 新稿。',span['version'])
        self.call('pipeline.notes_step',lessonId=row['lessonId'],fingerprint=row['fingerprint'],state='failed',error='资料已变化')
        self.assertEqual(self.current()['automaticNotes']['state'],'failed')
        other=self.store.create_lesson(self.lesson['course_id'],'其他课');self.assertIsNone(self.call('pipeline.notes_next',lessonId=other['id']))

    def test_noop_pending_and_bad_anchors_do_not_block_automatic_pipeline(self):
        s=self.material['segments'][0];snap=self.call('cloud.snapshot',action='proofread',materialId=self.material['id'],automatic=True,handsFree=True)
        edits=[dict(start=0,end=2,before='传地',after='传地',kind='文字',confidence='较确定',reason='未实际修改',sourceIds=[]),dict(start=5,end=9,before='神经调结',after='神经调节',kind='待确认',confidence='较确定',reason='格式不一致',sourceIds=[]),dict(start=0,end=2,before='不存在的词',after='替换',kind='文字',confidence='较确定',reason='原文未引用',sourceIds=[])]
        job=self.job(snap,dict(segments=[dict(segmentId=s['id'],page=s['page'],edits=edits)]));self.assertEqual(job['status'],'completed',job['error']);self.assertEqual(len(job['result']['segments'][0]['edits']),1);self.assertEqual(job['result']['segments'][0]['edits'][0]['after'],'神经调结')
        self.call('pipeline.enqueue',materialIds=[self.material['id']]);self.call('pipeline.step',materialId=self.material['id'],state='proofreading',jobId=job['id']);self.call('pipeline.finish_proofread',materialId=self.material['id']);self.call('pipeline.organize_local',materialId=self.material['id']);self.assertEqual(self.current()['materials'][0]['pipeline']['state'],'ready')
        source=self.call('cloud.snapshot',action='notes',lessonId=self.lesson['id'],automaticNotes=True)['evidence'][0];self.assertEqual(source['text'],'传地信息。神经调结。');self.assertTrue(source['uncertainties']);self.assertNotIn('[待确认',source['text'])
