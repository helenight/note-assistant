import json
import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path
from worker.main import Store, text_document, document_text
from worker import cloud_store


class CloudStoreTests(unittest.TestCase):
    def setUp(self):
        base = Path(__file__).resolve().parents[1] / '.test-artifacts'
        base.mkdir(exist_ok=True)
        self.tmp = tempfile.TemporaryDirectory(dir=base)
        self.root = Path(self.tmp.name)
        self.store = Store(self.root / 'library')
        self.course = self.store.create_course('动物生理学')
        self.lesson = self.store.create_lesson(self.course['id'], '第一课', '第一章')
        source = self.root / '转写.txt'
        source.write_text('课堂讲解：神经调节。', encoding='utf-8')
        self.segment = self.store.import_material(self.lesson['id'], source)['materials'][0]['segments'][0]
        self.store.confirm_segment(self.segment['id'], 1)

    def tearDown(self):
        self.store.db.close()
        self.tmp.cleanup()

    def call(self, name, **p):
        return self.store.dispatch('cloud.' + name, p)

    def create(self, action='notes', amount=.1, **kwargs):
        p = dict(action=action, lessonId=self.lesson['id'], courseId=self.course['id'], **kwargs)
        snap = self.call('snapshot', **p)
        quote = self.call('quote', snapshot=snap, model='fixture', reserved=amount)
        self.call('claim', id=quote['id'])
        return quote['id'], snap

    def notes(self):
        point = {'title': '神经调节', 'kind': '机制', 'text': '课堂确认内容。', 'sourceIds': [self.segment['id']]}
        return {'blocks': [point], 'summary': [point]}

    def study_notes(self, kind='机制', source=None, quote=None, offset=0):
        from worker.note_finalizer import card_hash
        source = source or self.segment['id']
        quote = quote or self.segment['text']
        blocks = []
        summaries = []
        for index in range(12):
            number = index + 1 + offset
            key = 'n%d' % number
            text = '第%d条课堂笔记：神经调节过程完整保留条件与结果。' % number
            block = {
                'key': key, 'title': '神经调节%d' % number, 'kind': kind, 'text': text,
                'sourceIds': [source], 'textbookSection': '第一章 / 神经调节',
                'expandedDetails': '### 关键术语\n\n|术语|含义|\n|---|---|\n|神经|调节|',
                'relatedKeys': ['n%d' % (number + 1)] if index < 11 else [],
                'evidenceQuotes': [{'sourceId': source, 'quote': quote}, {'sourceId': source, 'quote': '模型编造的引用'}],
            }
            blocks.append(block)
            summaries.append(dict(title=block['title'], text=text, cardKeys=[key], cardHash=card_hash(block), sourceIds=[source]))
        extras = [
            dict(title='本课总结', text='1. 神经调节。', sourceIds=[source]),
            dict(title='覆盖与出处', text='覆盖：1/1 段（100.0%）。未归属：无。', sourceIds=[source]),
        ]
        return {'blocks': blocks, 'summary': extras + summaries,
                'quality': {'workflow': 'study_notes_v1', 'coverage': {'rate': 1, 'coveredSegments': 1, 'totalSegments': 1}}}

    def test_study_notes_result_keeps_atomic_cards_extras_and_verbatim_quotes(self):
        job, _ = self.create(automaticNotes=True)
        response = self.call('finish', id=job, result=self.study_notes(), cost=.02)
        self.assertEqual(response['status'], 'completed', response.get('error'))
        stored = self.call('job', id=job)['result']
        self.assertEqual(len(stored['blocks']), 12)
        self.assertEqual(stored['quality']['workflow'], 'study_notes_v1')
        self.assertEqual(stored['blocks'][0]['evidenceStatus'], 'verbatim')
        self.assertEqual([q['quote'] for q in stored['blocks'][0]['evidenceQuotes']], [self.segment['text']])
        titles = [item['title'] for item in stored['summary']]
        self.assertEqual(titles[:2], ['本课总结', '覆盖与出处'])
        self.assertEqual(len(titles), 14)
        self.call('adopt', id=job)
        data = self.store.lesson(self.lesson['id'])
        self.assertEqual(len(data['blocks']), 12)
        self.assertTrue(all(block['sources'] for block in data['blocks']))

    def test_study_notes_result_rejects_non_enum_kind_and_out_of_range_sources(self):
        job, _ = self.create(automaticNotes=True)
        response = self.call('finish', id=job, result=self.study_notes(kind='过程'))
        self.assertEqual(response['status'], 'failed')
        self.assertIn('分类无效', response['error'])
        self.assertEqual(self.store.lesson(self.lesson['id'])['blocks'], [])
        job, _ = self.create(automaticNotes=True)
        response = self.call('finish', id=job, result=self.study_notes(source='invented-id'))
        self.assertEqual(response['status'], 'failed')
        self.assertIn('无效出处', response['error'])
        self.assertEqual(self.store.lesson(self.lesson['id'])['blocks'], [])

    def test_adoption_is_atomic_idempotent_and_preserves_manual_notes(self):
        manual = self.store.add_block(self.lesson['id'])['blocks'][0]
        self.store.save_block(manual['id'], '人工笔记', '概念', text_document('用户自己的正文'), [], 1)
        job, _ = self.create()
        self.call('finish', id=job, result=self.notes(), cost=.02)
        self.assertEqual(len(self.store.lesson(self.lesson['id'])['blocks']), 1)
        self.call('adopt', id=job)
        self.call('adopt', id=job)
        data = self.store.lesson(self.lesson['id'])
        self.assertEqual(len(data['blocks']), 2)
        self.assertEqual(document_text(data['blocks'][0]['content']), '用户自己的正文')
        generated = data['blocks'][1]
        self.store.save_block(generated['id'], generated['title'], generated['kind'], text_document('手动修订'), [self.segment['id']], 1)
        self.assertTrue(self.call('job', id=job)['stale'])

    def test_invalid_citations_record_cost_and_never_create_blocks(self):
        job, _ = self.create()
        result = self.notes()
        result['blocks'][0]['sourceIds'] = ['invented-id']
        response = self.call('finish', id=job, result=result, cost=.03)
        self.assertEqual(response['status'], 'failed')
        self.assertEqual(response['cost'], .03)
        with self.assertRaises(ValueError): self.call('adopt', id=job)
        self.assertEqual(self.store.lesson(self.lesson['id'])['blocks'], [])

    def test_source_edit_prevents_adoption_even_if_later_reconfirmed(self):
        job, _ = self.create()
        self.call('finish', id=job, result=self.notes(), cost=.02)
        self.store.save_segment(self.segment['id'], '修订后的资料', 1)
        self.store.confirm_segment(self.segment['id'], 2)
        with self.assertRaisesRegex(ValueError, '重新生成'): self.call('adopt', id=job)
        self.assertEqual(self.store.lesson(self.lesson['id'])['blocks'], [])
        current, _ = self.create()
        self.call('finish', id=current, result=self.notes(), cost=.02)
        self.call('adopt', id=current)
        self.assertEqual(len(self.store.lesson(self.lesson['id'])['blocks']), 1)

    def test_legacy_zero_budget_does_not_block_concurrent_tasks(self):
        self.store.setting('provider_config', {'monthlyBudget': 0})
        first, snap = self.create(amount=.1)
        second = self.call('quote', snapshot=snap, reserved=.1, model='fixture')['id']
        self.call('claim', id=second)
        self.assertAlmostEqual(self.call('budget')['used'], .2)
        self.assertFalse(self.call('budget')['limitEnforced'])
        self.call('finish', id=first, result=self.notes(), cost=.02)
        self.assertAlmostEqual(self.call('budget')['used'], .12)
        with self.assertRaisesRegex(ValueError, '已开始'): self.call('claim', id=second)

    def test_unknown_charge_is_reported_but_does_not_block_independent_work(self):
        self.store.setting('provider_config',{'monthlyBudget':.15})
        first, snap = self.create()
        self.call('recover')
        self.assertEqual(self.call('job', id=first)['status'], 'unknown')
        second = self.call('quote', snapshot=snap, reserved=.04, model='fixture')['id']
        self.call('claim',id=second);self.assertAlmostEqual(self.call('budget')['used'],.14)
        third=self.call('quote',snapshot=snap,reserved=.02,model='fixture')['id']
        self.call('claim',id=third);self.assertAlmostEqual(self.call('budget')['used'],.16)
        self.call('reconcile', id=first, cost=.04)
        self.assertAlmostEqual(self.call('budget')['used'], .10)

    def test_calendar_month_reset_preserves_previous_usage_history(self):
        first, snap = self.create()
        self.call('finish', id=first, result=self.notes(), cost=49)
        quote = self.call('quote', snapshot=snap, reserved=2, model='fixture')['id']
        with patch.object(self.store.cloud_store, 'month_key', return_value='2099-01'):
            self.assertEqual(self.call('budget')['used'], 0)
            self.call('claim', id=quote)
            self.assertEqual(self.call('budget')['used'], 2)
        self.assertEqual(self.call('job', id=first)['cost'], 49)

    def test_large_actual_estimate_and_unknown_reserves_do_not_limit_usage(self):
        first,snap=self.create(amount=100)
        self.call('finish',id=first,result=self.notes(),cost=80)
        unknown,_=self.create(amount=100);self.call('recover')
        next_job=self.call('quote',snapshot=snap,reserved=500,model='fixture')['id']
        self.call('claim',id=next_job)
        self.assertEqual(self.call('budget')['used'],680)
        self.assertEqual(self.call('job',id=unknown)['status'],'unknown')

    def test_recognition_keeps_old_text_and_invalidates_old_citations(self):
        image = self.root / '教材.png'
        image.write_bytes(b'image-fixture')
        material = self.store.import_material(self.lesson['id'], image)['materials'][-1]
        old = material['segments'][0]
        self.store.save_segment(old['id'], '用户填写的初稿', 1)
        quote, _ = self.create(action='image', materialId=material['id'])
        self.call('finish', id=quote, result={'segments':[{'page':'新识别稿', 'text':'新识别结果'}]}, cost=.01)
        self.call('adopt', id=quote)
        data = self.store.lesson(self.lesson['id'])
        updated = data['materials'][-1]['segments'][0]
        self.assertEqual(updated['original'], '新识别结果')
        self.assertEqual(self.store.exists('segments', old['id'])['text'], '用户填写的初稿')
        self.assertEqual(self.store.exists('segments', old['id'])['active'], 0)
        self.assertTrue(image.exists())
        self.store.confirm_segment(updated['id'], 1)
        self.assertTrue(image.exists())
        with self.assertRaises(ValueError): self.store.asset(material['id'])

    def test_unconfirmed_and_uncertain_sources_are_excluded_from_quiz(self):
        source = self.root / '疑问.txt'; source.write_text('待确认：这个机制不清楚', encoding='utf-8')
        unclear = self.store.import_material(self.lesson['id'], source)['materials'][-1]['segments'][0]
        self.store.confirm_segment(unclear['id'], 1)
        snap = self.call('snapshot', action='quiz', courseId=self.course['id'], lessonIds=[self.lesson['id']], types=['单选'], count=1, difficulty='基础')
        self.assertEqual([x['id'] for x in snap['evidence']], [self.segment['id']])

    def test_map_validation_export_and_new_material_staleness(self):
        job, _ = self.create(action='map')
        nodes = [{'id':'chapter','parentId':None,'title':'第一章','text':'课程章节','sourceIds':[self.segment['id']]}, {'id':'point','parentId':'chapter','title':'神经调节','text':'机制要点','sourceIds':[self.segment['id']]}]
        self.call('finish', id=job, result={'nodes':nodes}, cost=.02)
        self.call('adopt', id=job)
        exported = self.store.export_map(self.course['id'])['content']
        self.assertTrue(exported.startswith('<map version="1.0.1">'))
        self.assertIn('机制要点', exported)
        source = self.root / '第二份.txt'; source.write_text('新增确认内容', encoding='utf-8')
        segment = self.store.import_material(self.lesson['id'], source)['materials'][-1]['segments'][0]
        self.store.confirm_segment(segment['id'], 1)
        self.assertTrue(self.call('job', id=job)['stale'])
        cycle, _ = self.create(action='map')
        nodes[0]['parentId'] = 'point'
        response = self.call('finish', id=cycle, result={'nodes':nodes}, cost=.01)
        self.assertEqual(response['status'], 'failed')

    def test_quiz_objective_grading_and_changed_answer_rejects_ai_grade(self):
        job, _ = self.create(action='quiz', lessonIds=[self.lesson['id']], types=['单选', '简答'], count=2, difficulty='理解')
        base = {'prompt':'根据课堂解释神经调节','answer':'课堂参考答案','explanation':'课堂依据','points':['要点1','要点2'],'sourceIds':[self.segment['id']]}
        questions = [{**base,'type':'单选','options':['甲','乙','丙','丁'],'answer':'A'},{**base,'type':'简答'}]
        self.call('finish', id=job, result={'questions':questions}, cost=.01)
        self.call('adopt', id=job)
        correct = self.call('answer', id=job, index=0, answer='A')
        self.assertEqual(correct['responses']['0']['score'], 1)
        self.call('answer', id=job, index=1, answer='我的理解')
        grade, _ = self.create(action='grade', quizId=job, questionIndex=1)
        self.call('finish', id=grade, result={'points':[{'earned':1,'reason':'包含要点1'},{'earned':0,'reason':'遗漏要点2'}],'feedback':'补充第二点'}, cost=.01)
        self.call('adopt', id=grade)
        score = self.call('answer', id=job, index=1, answer='我的理解', manualScore=1.5)
        self.assertTrue(score['responses']['1']['manual'])
        self.assertEqual(score['responses']['1']['score'], 1.5)
        with self.assertRaises(ValueError): self.call('answer', id=job, index=1, answer='我的理解', manualScore=4)
        pending, _ = self.create(action='grade', quizId=job, questionIndex=1)
        self.call('finish', id=pending, result={'points':[{'earned':1,'reason':'要点1'},{'earned':0,'reason':'遗漏要点2'}],'feedback':'补充第二点'}, cost=.01)
        self.call('answer', id=job, index=1, answer='新答案')
        with self.assertRaisesRegex(ValueError, '作答已修改'): self.call('adopt', id=pending)
        self.assertNotIn('score', self.call('job', id=job)['responses']['1'])

    def test_cancelled_manual_preview_cannot_resume_or_bypass_new_edits(self):
        params = dict(lessonId=self.lesson['id'], preview=True)
        task = self.store.dispatch('notes.request', params)
        snap = self.call('snapshot', action='notes', notesTaskId=task['id'])
        quote = self.call('quote', snapshot=snap, model='fixture', reserved=.1)
        self.call('quote_cancel', id=quote['id'])
        self.assertEqual(self.store.dispatch('notes.recover', {}), [])
        self.assertIsNone(self.store.lesson(self.lesson['id'])['automaticNotes'])
        self.store.save_segment(self.segment['id'], '新的人工修订。', 1)
        with self.assertRaisesRegex(ValueError, '未确认'):
            self.store.dispatch('notes.request', params)

    def test_cancelling_a_notes_preview_resets_its_task(self):
        task = self.store.dispatch('notes.request', dict(lessonId=self.lesson['id']))
        snap = self.call('snapshot', action='notes', notesTaskId=task['id'])
        quote = self.call('quote', snapshot=snap, model='fixture', reserved=.1)
        self.assertEqual(self.store.dispatch('notes.task', dict(taskId=task['id']))['state'], 'quoted')
        self.call('quote_cancel', id=quote['id'])
        self.assertEqual(self.store.dispatch('notes.task', dict(taskId=task['id']))['state'], 'preparing')
        self.assertEqual(self.store.db.execute('SELECT 1 FROM cloud_jobs WHERE id=?', (quote['id'],)).fetchone(), None)

    def test_light_list_returns_status_without_snapshot_or_result(self):
        job, _ = self.create()
        self.call('finish', id=job, result=self.notes(), cost=.02, usage={'calls': 2, 'prompt_tokens': 10})
        items = self.store.dispatch('cloud.list', {'light': True})
        item = next(value for value in items if value['id'] == job)
        self.assertIsNone(item['result'])
        self.assertNotIn('snapshot', item)
        self.assertEqual(item['usage'], {})
        self.assertEqual(item['notesTaskId'], self.store.db.execute(
            'SELECT notes_task_id FROM cloud_jobs WHERE id=?', (job,)).fetchone()[0])
        self.assertEqual(self.store.dispatch('cloud.job', {'id': job, 'light': True})['usage']['calls'], 2)

    def test_review_note_kinds_accept_comparison_and_experiment(self):
        result = {'blocks': [{'title': '比较', 'kind': '比较', 'text': '正文', 'sourceIds': ['s1'], 'priority': 4}], 'summary': []}
        # validate_result still requires at least one summary point for notes.
        result['summary'] = [{'title': '摘要', 'text': '正文', 'sourceIds': ['s1']}]
        out = cloud_store.validate_result({'action': 'notes', 'evidence': [{'id': 's1'}]}, result)
        self.assertEqual(out['blocks'][0]['kind'], '比较')
        self.assertEqual(out['blocks'][0]['priority'], 2)

    def test_review_pack_snapshot_uses_lesson_scope_and_notes_evidence(self):
        snap = self.call('snapshot', action='review_pack', lessonId=self.lesson['id'])
        self.assertEqual(snap['action'], 'review_pack')
        self.assertEqual(snap['target'], self.lesson['id'])
        self.assertEqual(snap['lessonId'], self.lesson['id'])
        self.assertEqual(snap['richCardVersion'], 1)
        self.assertEqual(snap['reviewPackVersion'], 1)
        self.assertEqual([lesson['id'] for lesson in snap['lessons']], [self.lesson['id']])
        self.assertEqual(len(snap['notesEvidence']), 1)
        self.assertEqual(snap['notesEvidence'][0]['lessonId'], self.lesson['id'])
        self.assertIsNone(snap['notesEvidence'][0]['jobId'])
        self.assertTrue(snap['notesEvidence'][0]['fingerprint'])
        self.assertEqual(snap['blocks'], [])
        self.assertTrue(snap['evidence'])
        self.assertIn('blocks', snap)

    def test_review_pack_snapshot_filters_course_lessons_and_targets_the_course(self):
        second = self.store.create_lesson(self.course['id'], '第二课', '第二章')
        source = self.root / '第二课转写.txt'
        source.write_text('第二课课堂讲解：循环调节。', encoding='utf-8')
        segment = self.store.import_material(second['id'], source)['materials'][0]['segments'][0]
        self.store.confirm_segment(segment['id'], 1)
        snap = self.call('snapshot', action='review_pack', courseId=self.course['id'],
                         lessonIds=[self.lesson['id']])
        self.assertEqual(snap['action'], 'review_pack')
        self.assertEqual(snap['target'], self.course['id'])
        self.assertNotIn('lessonId', snap)
        self.assertEqual([lesson['id'] for lesson in snap['lessons']], [self.lesson['id']])
        self.assertEqual([entry['lessonId'] for entry in snap['notesEvidence']], [self.lesson['id']])
        self.assertTrue(snap['notesEvidence'][0]['fingerprint'])
        self.assertTrue(snap['evidence'])
        with self.assertRaises(ValueError):
            self.call('snapshot', action='review_pack', courseId=self.course['id'],
                      lessonIds=['missing-lesson'])

    def test_review_pack_stale_tracks_latest_adopted_notes_identity(self):
        notes, _ = self.create()
        self.call('finish', id=notes, result=self.notes(), cost=.02)
        self.call('adopt', id=notes)
        fingerprint = self.store.pipeline_store.notes_fingerprint(self.store, self.lesson['id'])
        kinds = ('priority', 'termsEnZh', 'definitions', 'mcq', 'fill', 'judge', 'short', 'comparisons', 'cheatSheet')
        result = {kind: [] for kind in kinds}
        result['meta'] = {'lessonId': self.lesson['id'], 'lessonIds': [self.lesson['id']],
                          'notesJobId': 'not-the-adopted-notes-job', 'notesFingerprint': fingerprint}
        pack, _ = self.create(action='review_pack')
        self.call('finish', id=pack, result=result, cost=.01)
        self.assertTrue(self.call('job', id=pack)['stale'])
        result['meta']['notesJobId'] = notes
        fresh, _ = self.create(action='review_pack')
        self.call('finish', id=fresh, result=result, cost=.01)
        self.assertFalse(self.call('job', id=fresh)['stale'])
        # An unused newer draft must not invalidate a pack built from adopted notes.
        draft, _ = self.create()
        self.call('finish', id=draft, result=self.notes(), cost=.02)
        self.assertFalse(self.call('job', id=fresh)['stale'])
        result['meta']['notesFingerprint'] = 'stale-fingerprint'
        changed, _ = self.create(action='review_pack')
        self.call('finish', id=changed, result=result, cost=.01)
        self.assertTrue(self.call('job', id=changed)['stale'])

    def test_note_priority_keeps_valid_values_and_normalizes_others(self):
        result = {'blocks': [
            {'title': '甲', 'kind': '概念', 'text': '正文', 'sourceIds': ['s1'], 'priority': 1},
            {'title': '乙', 'kind': '实验', 'text': '正文', 'sourceIds': ['s1'], 'priority': 3},
            {'title': '丙', 'kind': '比较', 'text': '正文', 'sourceIds': ['s1'], 'priority': '3'},
        ], 'summary': [{'title': '摘要', 'text': '正文', 'sourceIds': ['s1']}]}
        out = cloud_store.validate_result({'action': 'notes', 'evidence': [{'id': 's1'}]}, result)
        self.assertEqual([b['priority'] for b in out['blocks']], [1, 3, 2])
        self.assertEqual(out['blocks'][1]['kind'], '实验')

    def test_review_pack_sources_keep_lesson_id_for_duplicate_titles(self):
        second = self.store.create_lesson(self.course['id'], self.lesson['title'], '第二章')
        source = self.root / '第二课转写.txt'
        source.write_text('第二课课堂讲解：循环调节。', encoding='utf-8')
        segment = self.store.import_material(second['id'], source)['materials'][0]['segments'][0]
        self.store.confirm_segment(segment['id'], 1)
        snap = self.call('snapshot', action='review_pack', lessonId=second['id'])
        self.assertTrue(snap['evidence'])
        self.assertTrue(all(entry['lessonId'] == second['id'] for entry in snap['evidence']))
        self.assertTrue(all(entry['lesson'] == self.lesson['title'] for entry in snap['evidence']))
        quote = self.call('quote', snapshot=snap, model='fixture', reserved=.1)
        self.call('claim', id=quote['id'])
        kinds = ('priority', 'termsEnZh', 'definitions', 'mcq', 'fill', 'judge', 'short', 'comparisons', 'cheatSheet')
        self.call('finish', id=quote['id'], result={kind: [] for kind in kinds}, cost=.01)
        job = self.call('job', id=quote['id'])
        self.assertTrue(job['sources'])
        self.assertTrue(all(source['lessonId'] == second['id'] for source in job['sources']))

    def test_second_review_pack_snapshot_is_rejected_while_one_is_running(self):
        self.create(action='review_pack')
        with self.assertRaisesRegex(ValueError, '本课复习包正在生成'):
            self.call('snapshot', action='review_pack', lessonId=self.lesson['id'])

    def test_added_card_marks_an_existing_review_pack_stale(self):
        notes, _ = self.create()
        self.call('finish', id=notes, result=self.notes(), cost=.02)
        self.call('adopt', id=notes)
        fingerprint = self.store.pipeline_store.notes_fingerprint(self.store, self.lesson['id'])
        kinds = ('priority', 'termsEnZh', 'definitions', 'mcq', 'fill', 'judge', 'short', 'comparisons', 'cheatSheet')
        result = {kind: [] for kind in kinds}
        result['meta'] = {'lessonId': self.lesson['id'], 'lessonIds': [self.lesson['id']],
                          'notesJobId': notes, 'notesFingerprint': fingerprint}
        pack, snap = self.create(action='review_pack')
        self.call('finish', id=pack, result=result, cost=.01)
        self.assertFalse(self.call('job', id=pack)['stale'])
        self.assertTrue(snap.get('cardFingerprint'))
        manual = self.store.add_block(self.lesson['id'])['blocks'][-1]
        with self.store.db:
            self.store.db.execute('UPDATE blocks SET sources=? WHERE id=?', (
                json.dumps([{'segmentId': self.segment['id'], 'version': 1}]), manual['id']))
        self.assertTrue(self.call('job', id=pack)['stale'], 'an added card changes the card fingerprint')

    def test_list_action_filter_returns_an_old_pack_beyond_the_mixed_window(self):
        columns = 'id,action,target,status,month,reserved,cost,model,snapshot,result,adopted,created,usage,responses'
        old_id = 'old-review-pack'
        with self.store.db:
            self.store.db.execute('INSERT INTO cloud_jobs(' + columns + ') VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)', (
                old_id, 'review_pack', self.lesson['id'], 'completed', '2026-11', 0, 0, 'fixture',
                '{}', '{}', 0, '2020-01-01T00:00:00+00:00', '{}', '{}'))
            for index in range(100):
                self.store.db.execute('INSERT INTO cloud_jobs(' + columns + ') VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)', (
                    'newer-%d' % index, 'quiz', self.lesson['id'], 'completed', '2026-11', 0, 0, 'fixture',
                    '{}', '{}', 0, '2026-11-09T10:%02d:%02d+00:00' % (index // 60, index % 60), '{}', '{}'))
        items = self.call('list', action='review_pack', light=True, limit=500)
        self.assertEqual([item['id'] for item in items], [old_id])
        # The same mixed window still hides it without the action filter.
        self.assertNotIn(old_id, [item['id'] for item in self.call('list', light=True, limit=100)])

    def test_review_pack_evidence_and_cards_are_lecture_only(self):
        from worker import material_roles
        source = self.root / '教材.txt'
        source.write_text('教材核对内容：线粒体。', encoding='utf-8')
        imported = self.store.import_material(self.lesson['id'], source)
        material = next(item for item in imported['materials'] if item['id'] == imported['importedIds'][0])
        textbook_segment = material['segments'][0]
        self.store.confirm_segment(textbook_segment['id'], 1)
        current = material_roles.purpose(self.store, self.store.exists('materials', material['id']))
        material_roles.assign(self.store, {'materialId': material['id'], 'role': 'textbook',
                                           'expectedVersion': current['version']})
        lecture_only = self.store.add_block(self.lesson['id'])['blocks'][-1]
        mixed = self.store.add_block(self.lesson['id'])['blocks'][-1]
        with self.store.db:
            self.store.db.execute('UPDATE blocks SET sources=? WHERE id=?', (
                json.dumps([{'segmentId': self.segment['id'], 'version': 1}]), lecture_only['id']))
            self.store.db.execute('UPDATE blocks SET sources=? WHERE id=?', (
                json.dumps([{'segmentId': self.segment['id'], 'version': 1},
                            {'segmentId': textbook_segment['id'], 'version': 1}]), mixed['id']))
        snap = self.call('snapshot', action='review_pack', lessonId=self.lesson['id'])
        evidence_ids = {entry['id'] for entry in snap['evidence']}
        self.assertIn(self.segment['id'], evidence_ids)
        self.assertNotIn(textbook_segment['id'], evidence_ids, 'textbook evidence is excluded')
        self.assertEqual([block['id'] for block in snap['blocks']], [lecture_only['id']])
        kinds = ('priority', 'termsEnZh', 'definitions', 'mcq', 'fill', 'judge', 'short', 'comparisons', 'cheatSheet')
        result = {kind: [] for kind in kinds}
        result['cheatSheet'] = [{'label': '教材页', 'value': '内容', 'stars': 2,
                                 'sourceIds': [textbook_segment['id']]}]
        with self.assertRaises(ValueError):
            cloud_store.validate_result(snap, result)

    def test_review_pack_uses_the_current_notes_edition_and_cited_evidence(self):
        first, _ = self.create(automaticNotes=True)
        self.call('finish', id=first, result=self.study_notes(), cost=.02)
        self.call('adopt', id=first)
        old = self.store.lesson(self.lesson['id'])['blocks'][0]
        # A user edit keeps this superseded card in the lesson after the next
        # edition adopts; the review pack must still use only the current edition.
        self.store.save_block(old['id'], old['title'], old['kind'],
                              text_document('用户修订后的旧版卡片'), [self.segment['id']], 1)
        second_source = self.root / '第二段.txt'
        second_source.write_text('课堂讲解：激素调节。', encoding='utf-8')
        imported = self.store.import_material(self.lesson['id'], second_source)
        second_material = next(item for item in imported['materials']
                               if item['id'] == imported['importedIds'][0])
        second_segment = second_material['segments'][0]
        from worker import material_roles
        purpose = material_roles.purpose(self.store, self.store.exists('materials', second_material['id']))
        material_roles.assign(self.store, {'materialId': second_material['id'], 'role': 'lecture',
                                           'expectedVersion': purpose['version']})
        self.store.confirm_segment(second_segment['id'], 1)
        second, _ = self.create(automaticNotes=True)
        self.call('finish', id=second, result=self.study_notes(
            source=second_segment['id'], quote=second_segment['text'], offset=12), cost=.02)
        self.call('adopt', id=second)
        snap = self.call('snapshot', action='review_pack', lessonId=self.lesson['id'])
        snapshot = self.store.db.execute(
            'SELECT snapshot FROM cloud_jobs WHERE id=?', (second,)).fetchone()['snapshot']
        if isinstance(snapshot, str):
            snapshot = json.loads(snapshot)
        current = set(snapshot['generatedBlockIds'])
        self.assertEqual({block['id'] for block in snap['blocks']}, current)
        self.assertNotIn(old['id'], {block['id'] for block in snap['blocks']})
        evidence_ids = {entry['id'] for entry in snap['evidence']}
        self.assertIn(second_segment['id'], evidence_ids)
        self.assertNotIn(self.segment['id'], evidence_ids, 'superseded evidence is not sent')

    def test_notes_accept_a_quote_found_in_raw_or_clean_text(self):
        snap = {'action': 'notes', 'automaticNotes': True, 'evidence': [
            {'id': 's1', 'text': '原始文本：SRP识别信号肽。', 'cleanText': '清理文本：SRP识别信号肽。'}]}
        result = {'blocks': [{
            'title': '信号肽', 'kind': '概念', 'text': '正文', 'sourceIds': ['s1'],
            'evidenceQuotes': [
                {'sourceId': 's1', 'quote': '原始文本：SRP识别'},
                {'sourceId': 's1', 'quote': '清理文本：SRP识别'},
                {'sourceId': 's1', 'quote': '两种文本都没有'},
            ],
        }], 'summary': [{'title': '摘要', 'text': '正文', 'sourceIds': ['s1']}]}
        out = cloud_store.validate_result(snap, result)
        self.assertEqual([item['quote'] for item in out['blocks'][0]['evidenceQuotes']],
                         ['原始文本：SRP识别', '清理文本：SRP识别'])
        self.assertEqual(out['blocks'][0]['evidenceStatus'], 'verbatim')


if __name__ == '__main__': unittest.main()
