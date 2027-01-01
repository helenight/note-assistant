import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path

from worker.main import Store


class NotesWorkflowTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parents[1] / '.test-artifacts')
        self.root = Path(self.temp.name)
        self.store = Store(self.root / 'library')
        course = self.store.create_course('课堂任务验证')
        self.lesson = self.store.create_lesson(course['id'], '跨膜运输')
        self.ready = self.material('课堂.txt', '老师讲解细胞膜的结构和运输过程。', True)

    def tearDown(self):
        self.store.db.close()
        self.temp.cleanup()

    def material(self, name, text, ready=False):
        file = self.root / name
        file.write_text(text, encoding='utf8')
        material = self.store.import_material(self.lesson['id'], file)['materials'][-1]
        if ready:
            for span in material['segments']:
                self.store.confirm_segment(span['id'], span['version'])
        return material

    def call(self, method, **params):
        return self.store.dispatch(method, params)

    def test_course_term_index_uses_only_bilingual_fields_from_current_course(self):
        from worker.cloud_store import course_term_pairs
        course = self.lesson['course_id']
        other = self.store.create_course('另一课程')
        for cid, name in [(course, '形成蛋白'), (other['id'], '无关蛋白')]:
            lid = self.store.create_lesson(cid, '前一节')['id']
            block = self.store.add_block(lid)['blocks'][-1]
            doc = dict(type='doc', content=[
                dict(type='paragraph', attrs=dict(field='terms'), content=[
                    dict(type='text', text=name+'（formin） ｜ 未配对')]),
                dict(type='paragraph', content=[dict(type='text', text='不引用正文（test）')])])
            self.store.save_block(block['id'], name, '概念', doc, [], 1)
        self.assertEqual(course_term_pairs(self.store,course),[dict(zh='形成蛋白',term='formin')])

    def test_user_request_uses_processed_sources_and_reuses_an_active_task(self):
        pending = self.material('未处理.txt', '这部分尚未处理。')
        task = self.call('notes.request', lessonId=self.lesson['id'])
        repeated = self.call('notes.request', lessonId=self.lesson['id'])
        self.assertEqual(task['id'], repeated['id'])
        self.assertEqual(task['state'], 'preparing')
        snap = self.call('cloud.snapshot', action='notes', notesTaskId=task['id'])
        self.assertEqual(snap['notesUsabilityVersion'], 1)
        self.assertEqual([s['id'] for s in snap['evidence']], [self.ready['segments'][0]['id']])
        self.assertNotIn(pending['segments'][0]['id'], [s['id'] for s in snap['evidence']])
        self.assertEqual(self.call('cloud.list'), [])

    def test_deep_notes_review_is_explicit_and_does_not_change_an_existing_snapshot(self):
        task = self.call('notes.request', lessonId=self.lesson['id'])
        initial = self.call('cloud.snapshot', action='notes', notesTaskId=task['id'])
        self.call('settings.save', key='provider_config', value=dict(deepNotesReview=True))
        frozen = self.call('cloud.snapshot', action='notes', notesTaskId=task['id'])
        self.assertEqual(frozen['notesUsabilityVersion'], 1)
        self.lesson = self.store.create_lesson(self.lesson['course_id'], '新课次')
        self.material('下一课课堂.txt', '老师讲解另一段课堂内容。', True)
        next_task = self.call('notes.request', lessonId=self.lesson['id'])
        deep = self.call('cloud.snapshot', action='notes', notesTaskId=next_task['id'])
        self.assertEqual(deep['notesUsabilityVersion'], 0)
        self.assertEqual(initial['notesUsabilityVersion'], 1)

    def test_automatic_continuation_uses_the_saved_edition_without_source_confirmation(self):
        _,previous=self.generate()
        task=self.call('notes.request',lessonId=self.lesson['id'],refineJobId=previous['id'])
        snap=self.call('cloud.snapshot',action='notes',notesTaskId=task['id'])
        self.assertEqual(snap['refinement']['blocks'][0]['title'],'细胞膜的结构')
        self.assertEqual(task['automatic'],1)
        self.assertEqual(snap['notesPolicyVersion'],21)
        self.assertEqual(snap['reviewRevisionVersion'],2)

    def test_waiting_background_request_is_promoted_by_the_user_without_a_second_task(self):
        self.material('未处理.txt', '尚未校对的补充资料。')
        waiting = self.call('notes.request', lessonId=self.lesson['id'], trigger='automatic')
        self.assertEqual(waiting['state'], 'waiting')
        immediate = self.call('notes.request', lessonId=self.lesson['id'])
        self.assertEqual(immediate['id'], waiting['id'])
        self.assertEqual(immediate['state'], 'preparing')

    def test_verified_doubt_packet_is_frozen_with_the_existing_automatic_edition(self):
        _, previous = self.generate()
        packet = dict(version=1, items=[dict(cardKey='membrane')], sources=[])
        task = self.call('notes.request', lessonId=self.lesson['id'], refineJobId=previous['id'], verifiedDoubts=packet)
        snap = self.call('cloud.snapshot', action='notes', notesTaskId=task['id'])
        self.assertEqual(snap['verifiedDoubts'], packet)
        self.assertEqual(snap['refineJobId'], previous['id'])
        self.assertEqual(task['automatic'], 1)

    def test_verified_doubt_packet_survives_automatic_network_retry(self):
        _, previous = self.generate()
        packet = dict(version=1, items=[dict(cardKey='membrane')], sources=[])
        task = self.call('notes.request', lessonId=self.lesson['id'], refineJobId=previous['id'], verifiedDoubts=packet)
        quote, _ = self.quote(task)
        self.call('cloud.finish', id=quote['id'], status='unknown', cost=None, error='响应中断', usage=dict(transientFailure=True))
        self.call('notes.settle', taskId=task['id'])
        retry = self.call('notes.auto_retry', taskId=task['id'])
        snap = self.call('cloud.snapshot', action='notes', notesTaskId=retry['id'])
        self.assertEqual(snap['verifiedDoubts'], packet)
        self.assertEqual(snap['refineJobId'], previous['id'])

    def quote(self, task):
        snap = self.call('cloud.snapshot', action='notes', notesTaskId=task['id'])
        quote = self.call('cloud.quote', snapshot=snap, model='fixture', reserved=.1)
        self.call('cloud.claim', id=quote['id'])
        return quote, snap

    def result(self, snap, title='细胞膜的结构', key='membrane'):
        source = snap['evidence'][0]['id']
        return dict(blocks=[dict(key=key, title=title, kind='概念', text='老师讲解细胞膜的结构和运输过程。', sourceIds=[source])],
                    summary=[dict(title='复习', text='复习结构与运输。', sourceIds=[source])])

    def test_study_notes_saves_metadata_links_and_expanded_details(self):
        task = self.call('notes.request', lessonId=self.lesson['id'])
        quote, snap = self.quote(task)
        source = snap['evidence'][0]['id']
        quote_text = snap['evidence'][0]['text'][:20]
        blocks = [
            dict(key='n1', title='细胞膜结构', kind='概念', text='细胞膜以脂质双分子层为基本骨架。',
                 sourceIds=[source], textbookSection='第一章 / 细胞膜', relatedKeys=['n2'],
                 expandedDetails='### 关键术语\n\n|结构|含义|\n|---|---|\n|磷脂|双分子层|',
                 evidenceQuotes=[dict(sourceId=source, quote=quote_text)]),
            dict(key='n2', title='跨膜运输', kind='机制', text='跨膜运输分为被动运输和主动运输。',
                 sourceIds=[source], textbookSection='第一章 / 物质运输', relatedKeys=['n1']),
        ]
        summary = [dict(title='本课总结', text='1. 细胞膜与运输。', sourceIds=[source]),
                   dict(title='覆盖与出处', text='覆盖：1/1 段（100.0%）。', sourceIds=[source])]
        result = dict(blocks=blocks, summary=summary, quality={'workflow': 'study_notes_v1', 'coverage': {'rate': 1}})
        self.call('cloud.finish', id=quote['id'], result=result, cost=.01)
        self.call('notes.settle', taskId=task['id'])
        data = self.call('lesson.get', lessonId=self.lesson['id'])
        self.assertEqual(len(data['blocks']), 2)
        metadata = {row['topic_key']: row['textbook_section'] for row in self.store.db.execute(
            'SELECT topic_key,textbook_section FROM card_metadata').fetchall()}
        self.assertEqual(metadata, {'n1': '第一章 / 细胞膜', 'n2': '第一章 / 物质运输'})
        self.assertEqual(self.store.db.execute('SELECT COUNT(*) FROM card_links').fetchone()[0], 2)
        content = data['blocks'][0]['content']
        if isinstance(content, str):
            import json
            content = json.loads(content)
        self.assertTrue(any(node['type'] == 'noteDetails' for node in content['content']))
        self.assertTrue(any(node['type'] == 'noteDetails' and any(child['type'] == 'table' for child in node.get('content', []))
                            for node in content['content']))

    def test_unchanged_generated_card_keeps_its_version(self):
        task = self.call('notes.request', lessonId=self.lesson['id'])
        quote, snap = self.quote(task)
        self.call('cloud.finish', id=quote['id'], result=self.result(snap), cost=.01)
        self.call('notes.settle', taskId=task['id'])
        first = self.call('lesson.get', lessonId=self.lesson['id'])['blocks'][0]
        repeated = self.call('notes.request', lessonId=self.lesson['id'])
        quote, snap = self.quote(repeated)
        self.call('cloud.finish', id=quote['id'], result=self.result(snap), cost=.01)
        self.call('notes.settle', taskId=repeated['id'])
        second = self.call('lesson.get', lessonId=self.lesson['id'])['blocks'][0]
        self.assertEqual(second['id'], first['id'])
        self.assertEqual(second['version'], first['version'])

    def test_completed_result_is_saved_once_after_unrelated_material_becomes_ready(self):
        pending = self.material('稍后处理.txt', '新的参考内容。')
        task = self.call('notes.request', lessonId=self.lesson['id'])
        quote, snap = self.quote(task)
        self.store.confirm_segment(pending['segments'][0]['id'], 1)
        self.call('cloud.finish', id=quote['id'], result=self.result(snap), cost=.01)
        self.call('notes.settle', taskId=task['id'])
        self.call('notes.settle', taskId=task['id'])
        self.assertEqual(self.call('notes.task', taskId=task['id'])['state'], 'ready')
        self.assertEqual(len(self.call('lesson.get', lessonId=self.lesson['id'])['blocks']), 1)
        self.assertTrue(self.call('cloud.job', id=quote['id'])['adopted'])

    def test_blocked_review_candidate_is_read_only_and_retained_after_restart(self):
        task=self.call('notes.request',lessonId=self.lesson['id'])
        quote,snap=self.quote(task)
        candidate=self.result(snap)
        candidate['quality']={'outputIncomplete':True,'completion':{'state':'review-blocked'}}
        partial={'candidateNotes':candidate,'reviewBlocked':True,'lastResponse':{'checked':False},'usage':{'prompt_tokens':100}}
        self.call('cloud.checkpoint',id=quote['id'],data=partial)
        self.call('cloud.finish',id=quote['id'],status='failed',cost=.01,error='模型整卡否定没有具体目标')
        job=self.call('cloud.job',id=quote['id'])
        self.assertIsNone(job['result'])
        self.assertEqual(job['candidate'],candidate)
        with self.assertRaises(ValueError):self.call('cloud.adopt',id=quote['id'])
        self.assertEqual(self.call('lesson.get',lessonId=self.lesson['id'])['blocks'],[])
        self.store.db.close()
        self.store=Store(self.root/'library')
        self.assertEqual(self.call('cloud.job',id=quote['id'])['candidate'],candidate)
        self.assertEqual(self.call('cloud.partial',id=quote['id']),partial)

    def generate(self, title='细胞膜的结构'):
        task = self.call('notes.request', lessonId=self.lesson['id'])
        quote, snap = self.quote(task)
        self.call('cloud.finish', id=quote['id'], result=self.result(snap, title), cost=.01)
        self.call('notes.settle', taskId=task['id'])
        return task, quote

    def test_saved_notes_preserve_unresolved_quality_status_without_blocking_or_retrying(self):
        task = self.call('notes.request', lessonId=self.lesson['id'])
        quote, snap = self.quote(task)
        result = self.result(snap)
        result['quality'] = dict(outputIncomplete=True)
        result['professionalVerification'] = dict(partial=True, remaining=1, resolved=0)
        self.call('cloud.finish', id=quote['id'], result=result, cost=.01)
        self.call('notes.settle', taskId=task['id'])
        lesson = self.call('lesson.get', lessonId=self.lesson['id'])
        self.assertEqual(lesson['automaticNotes']['state'], 'ready')
        self.assertTrue(lesson['automaticNotes']['qualityPending'])
        self.assertEqual(lesson['automaticNotes']['unresolvedDoubts'], 1)
        self.assertEqual(len(lesson['blocks']), 1)
        self.assertEqual(len(self.call('cloud.list')), 1)

    def test_study_notes_partial_critic_and_doubts_are_visible_after_save(self):
        task = self.call('notes.request', lessonId=self.lesson['id'])
        quote, snap = self.quote(task)
        result = self.result(snap)
        result['quality'] = dict(workflow='study_notes_v1', outputIncomplete=True, evidenceReport=dict(remaining=1))
        result['warnings'] = ['独立核查有 1 批未完成。']
        self.call('cloud.finish', id=quote['id'], result=result, cost=.01)
        self.call('notes.settle', taskId=task['id'])
        state = self.call('lesson.get', lessonId=self.lesson['id'])['automaticNotes']
        self.assertTrue(state['qualityPending'])
        self.assertEqual(state['qualityWarnings'], result['warnings'])
        self.assertEqual(state['unresolvedDoubts'], 1)
        self.assertEqual(state['state'], 'ready')

    def test_regeneration_preserves_annotations_and_manual_links_when_the_title_changes(self):
        self.generate('膜运输')
        old = self.call('lesson.get', lessonId=self.lesson['id'])['blocks'][0]
        self.call('card.annotation_add', blockId=old['id'], text='我的长期补充')
        other = self.store.add_block(self.lesson['id'])['blocks'][-1]
        self.call('card.link_add', blockId=other['id'], targetId=old['id'], label='个人关联')
        self.generate('细胞膜的运输机制')
        current = self.call('lesson.get', lessonId=self.lesson['id'])['blocks']
        preserved = next((b for b in current if b['id'] == old['id']), None)
        self.assertIsNotNone(preserved, '有个人补充的旧卡不能因标题改变而隐藏')
        self.assertEqual(preserved['annotations'][0]['text'], '我的长期补充')
        linked = next(b for b in current if b['id'] == other['id'])
        self.assertEqual(linked['links'][0]['targetId'], old['id'])

    def test_local_save_failure_rolls_back_the_whole_edition_and_can_finish_without_regeneration(self):
        self.generate('原来的笔记')
        original = self.call('lesson.get', lessonId=self.lesson['id'])['blocks'][0]
        task = self.call('notes.request', lessonId=self.lesson['id'])
        quote, snap = self.quote(task)
        self.call('cloud.finish', id=quote['id'], result=self.result(snap, '新的笔记'), cost=.01)
        with patch.object(self.store.card_store, 'generated', side_effect=RuntimeError('模拟本机保存中断')):
            with self.assertRaisesRegex(RuntimeError, '本机保存中断'):
                self.call('notes.settle', taskId=task['id'])
        self.assertEqual([b['id'] for b in self.call('lesson.get', lessonId=self.lesson['id'])['blocks']], [original['id']])
        self.assertEqual(self.call('versions.list', lessonId=self.lesson['id']), [])
        self.call('notes.settle', taskId=task['id'])
        current = self.call('lesson.get', lessonId=self.lesson['id'])
        self.assertEqual([b['title'] for b in current['blocks']], ['新的笔记'])
        self.assertEqual(len(self.call('versions.list', lessonId=self.lesson['id'])), 1)
        self.assertEqual(len(self.call('cloud.list')), 2)

    def test_restart_finishes_a_received_result_without_a_new_cloud_job(self):
        task = self.call('notes.request', lessonId=self.lesson['id'])
        quote, snap = self.quote(task)
        self.call('cloud.finish', id=quote['id'], result=self.result(snap), cost=.01)
        root = self.store.root
        self.store.db.close()
        self.store = Store(root)
        self.call('cloud.recover')
        self.call('notes.recover')
        self.assertEqual(self.call('notes.task', taskId=task['id'])['state'], 'ready')
        self.assertEqual(len(self.call('cloud.list')), 1)

    def test_received_batches_survive_source_changes_but_old_results_are_not_adopted(self):
        task = self.call('notes.request', lessonId=self.lesson['id'])
        quote, snap = self.quote(task)
        self.call('notes.stage_start', taskId=task['id'], stage=1)
        span = self.ready['segments'][0]
        self.store.save_segment(span['id'], '用户改了本轮来源。', span['version'])
        response = dict(usage=dict(prompt_tokens=100, completion_tokens=10), choices=[dict(message=dict(content='{"topics":[]}'))])
        self.call('notes.stage_received', taskId=task['id'], stage=1, response=response)
        self.assertEqual(self.call('notes.stage_read', taskId=task['id'], stage=1)['response'], response)
        self.call('cloud.finish', id=quote['id'], result=self.result(snap), cost=.01)
        with self.assertRaises(ValueError):
            self.call('notes.settle', taskId=task['id'])
        saved = self.call('cloud.job', id=quote['id'])
        self.assertEqual(saved['cost'], .01)
        self.assertIsNotNone(saved['result'])
        self.assertFalse(saved['adopted'])

    def test_unknown_paid_stage_is_not_automatically_resumed(self):
        task = self.call('notes.request', lessonId=self.lesson['id'])
        quote, _ = self.quote(task)
        self.call('notes.stage_start', taskId=task['id'], stage=1)
        self.call('cloud.recover')
        resumable = self.call('notes.recover')
        self.assertNotIn(task['id'], [t['id'] for t in resumable])
        self.assertEqual(self.call('notes.task', taskId=task['id'])['state'], 'interrupted')
        with self.assertRaisesRegex(ValueError, '结果尚未确定'):
            self.call('notes.resume', taskId=task['id'])

    def test_interrupted_optional_verification_is_not_repaid_and_does_not_block_resuming_notes(self):
        task = self.call('notes.request', lessonId=self.lesson['id'])
        quote, _ = self.quote(task)
        self.call('notes.stage_start', taskId=task['id'], stage=1, optionalVerification=True)
        self.call('cloud.recover')
        resumable = self.call('notes.recover')
        self.assertIn(task['id'], [t['id'] for t in resumable])
        receipt = self.call('notes.stage_read', taskId=task['id'], stage=1)
        self.assertEqual(receipt['state'], 'received')
        self.assertEqual(receipt['response']['_optionalFailure'], 'previous_optional_response_unknown')
        self.assertNotIn('usage', receipt['response'], '未知收费请求不能记成免费')
        self.call('notes.resume', taskId=task['id'])

    def test_unpaid_web_evidence_is_saved_atomically_without_a_dispatching_paid_receipt(self):
        task = self.call('notes.request', lessonId=self.lesson['id'])
        self.quote(task)
        response=dict(localStage=True, choices=[dict(message=dict(content='{"pages":[]}'))])
        self.call('notes.stage_local', taskId=task['id'], stage=1, response=response)
        self.assertEqual(self.call('notes.stage_read', taskId=task['id'], stage=1)['response'], response)
        self.call('notes.stage_start', taskId=task['id'], stage=2)
        with self.assertRaisesRegex(ValueError, '已有收费请求'):
            self.call('notes.stage_local', taskId=task['id'], stage=2, response=response)

    def test_online_permission_is_frozen_at_task_creation(self):
        self.call('settings.save', key='provider_config', value=dict(onlineVerification=False))
        task = self.call('notes.request', lessonId=self.lesson['id'])
        self.call('settings.save', key='provider_config', value=dict(onlineVerification=True))
        self.assertFalse(self.call('cloud.snapshot', action='notes', notesTaskId=task['id'])['professionalVerificationEnabled'])

    def legacy_job(self, complete):
        snap = self.call('cloud.snapshot', action='notes', lessonId=self.lesson['id'], automaticNotes=True)
        quote = self.call('cloud.quote', snapshot=snap, model='fixture', reserved=.1)
        self.call('cloud.claim', id=quote['id'])
        self.call('pipeline.notes_step', lessonId=self.lesson['id'], state='running', jobId=quote['id'],
                  fingerprint=self.store.pipeline_store.notes_fingerprint(self.store, self.lesson['id']))
        if complete:
            self.call('cloud.finish', id=quote['id'], result=self.result(snap), cost=.01)
        self.call('cloud.recover')
        return quote

    def test_upgrade_locally_saves_a_complete_legacy_reply_without_creating_a_request(self):
        quote = self.legacy_job(True)
        self.assertEqual(self.call('notes.recover'), [])
        self.assertTrue(self.call('cloud.job', id=quote['id'])['adopted'])
        self.assertEqual(len(self.call('lesson.get', lessonId=self.lesson['id'])['blocks']), 1)
        self.assertEqual(len(self.call('cloud.list')), 1)
        self.assertEqual(self.call('notes.recover'), [])

    def test_upgrade_does_not_resend_an_unknown_legacy_request_without_receipts(self):
        self.legacy_job(False)
        self.assertEqual(self.call('notes.recover'), [])
        self.assertEqual(self.call('notes.state', lessonId=self.lesson['id'])['state'], 'interrupted')

    def test_transient_failure_has_two_bounded_new_attempts_and_preserves_unknown_bills(self):
        import json
        task=self.call('notes.request',lessonId=self.lesson['id'])
        for attempt in range(3):
            snap=self.call('cloud.snapshot',action='notes',notesTaskId=task['id'])
            self.assertEqual(snap.get('automaticRetry',{}).get('attempt',0),attempt)
            job=self.call('cloud.quote',snapshot=snap,model='fixture',reserved=1)
            self.call('cloud.claim',id=job['id']);self.call('cloud.finish',id=job['id'],status='unknown',cost=None,costUpperBound=.6,error='网络响应中断',usage=dict(transientFailure=True));self.call('notes.settle',taskId=task['id'])
            next_task=self.call('notes.auto_retry',taskId=task['id'])
            self.assertIsNone(self.call('cloud.job',id=job['id'])['cost']);self.assertEqual(self.call('cloud.job',id=job['id'])['status'],'unknown')
            if attempt<2:
                self.assertIsNotNone(next_task);self.assertIsNone(self.call('notes.auto_retry',taskId=task['id']));task=next_task
            else:self.assertIsNone(next_task)

    def test_non_transient_failure_is_not_automatically_repeated(self):
        task=self.call('notes.request',lessonId=self.lesson['id']);snap=self.call('cloud.snapshot',action='notes',notesTaskId=task['id']);job=self.call('cloud.quote',snapshot=snap,model='fixture',reserved=1)
        self.call('cloud.claim',id=job['id']);self.call('cloud.finish',id=job['id'],status='failed',cost=0,error='密钥无效',usage=dict(transientFailure=False));self.call('notes.settle',taskId=task['id'])
        self.assertIsNone(self.call('notes.auto_retry',taskId=task['id']))

    @patch('worker.notes_store.stamp',return_value='2026-10-18T00:00:00.000000+00:00')
    def test_three_automatic_linked_editions_replace_untouched_cards_without_personalizing_their_links(self,_stamp):
        # Cached generations can finish within the same system-clock tick.
        # Timestamp ties must still replace the most recently created edition.
        previous_job=None
        for generation in range(3):
            task=self.call('notes.request',lessonId=self.lesson['id']);quote,snap=self.quote(task);sid=snap['evidence'][0]['id']
            self.assertEqual(snap.get('replaceJobId'),previous_job)
            blocks=[dict(key='a',title='课堂主题甲',kind='机制',text='课堂完整解释甲。',sourceIds=[sid],relatedKeys=['b']),dict(key='b',title='课堂主题乙',kind='机制',text='课堂完整解释乙。',sourceIds=[sid],relatedKeys=['a'])]
            result=dict(blocks=blocks,summary=[dict(title='复习',text='课堂复习。',sourceIds=[sid])]);self.call('cloud.finish',id=quote['id'],result=result,cost=.01);self.call('notes.settle',taskId=task['id'])
            active=self.call('lesson.get',lessonId=self.lesson['id'])['blocks'];self.assertEqual(len(active),2)
            for b in active:self.assertFalse(self.store.card_store.has_personal_content(self.store,b['id']))
            previous_job=quote['id']

    def test_network_retry_preserves_the_same_automatic_edition_review_intent(self):
        import json
        _,base=self.generate()
        task=self.call('notes.request',lessonId=self.lesson['id'],refineJobId=base['id']);quote,snap=self.quote(task)
        self.assertEqual(snap['refineJobId'],base['id']);self.call('cloud.finish',id=quote['id'],status='unknown',cost=None,error='响应中断',usage=dict(transientFailure=True));self.call('notes.settle',taskId=task['id'])
        retry=self.call('notes.auto_retry',taskId=task['id']);next_snap=self.call('cloud.snapshot',action='notes',notesTaskId=retry['id'])
        self.assertEqual(next_snap['refineJobId'],base['id']);self.assertEqual(next_snap['refinement'],snap['refinement'])


if __name__ == '__main__':
    unittest.main()
