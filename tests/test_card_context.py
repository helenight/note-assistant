import json
import tempfile
import unittest
from pathlib import Path

from worker import card_context
from worker.main import Store


class CardContextTests(unittest.TestCase):
    def setUp(self):
        base = Path(__file__).resolve().parents[1] / '.test-artifacts'
        base.mkdir(exist_ok=True)
        self.temp = tempfile.TemporaryDirectory(dir=base)
        self.store = Store(Path(self.temp.name) / 'library')
        course = self.store.create_course('循环生理')
        self.lesson = self.store.create_lesson(course['id'], '循环1')
        self.lecture = 'LECTURE'
        self.slides = 'SLIDES'
        with self.store.db:
            self.store.db.execute('INSERT INTO materials VALUES(?,?,?,?,?,?,?,?,?)',
                                  (self.lecture, self.lesson['id'], '课堂.docx', 'text', '', 'confirmed', None, '', '2026-10-30T00:00:00'))
            self.store.db.execute('INSERT INTO materials VALUES(?,?,?,?,?,?,?,?,?)',
                                  (self.slides, self.lesson['id'], '课件.pptx', 'slides', '', 'confirmed', None, '', '2026-10-30T00:00:00'))
            # Courseware is an explicit choice; auto must not guess it from a
            # slide filename any more.
            self.store.db.execute('INSERT INTO material_roles VALUES(?,?,?,?)', (self.slides, 'courseware', 1, 0))
            spans = [('A1', 0, '心输出量的定义。'), ('A2', 1, '前负荷影响搏出量。'),
                     ('B1', 2, '期前收缩由额外刺激引起。'), ('B2', 3, '代偿间歇是较长的舒张期。')]
            for segment_id, position, text in spans:
                self.store.db.execute('INSERT INTO segments VALUES(?,?,?,?,?,?,?,?,1)',
                                      (segment_id, self.lecture, position, '第 %d 段' % (position + 1), text, text, 1, 1))
                self.store.db.execute('INSERT INTO segment_times VALUES(?,?,?,?)',
                                      (segment_id, position * 10, position * 10 + 10, '转写时间戳'))
            for segment_id, title in [('A1', '第一节 心脏'), ('A2', '第一节 心脏'),
                                      ('B1', '第二节 心肌'), ('B2', '第二节 心肌')]:
                self.store.db.execute('INSERT INTO segment_sections VALUES(?,?,?)', (segment_id, title, 0))
            self.store.db.execute('INSERT INTO segments VALUES(?,?,?,?,?,?,?,?,1)',
                                  ('P1', self.slides, 0, '幻灯片 1', '第二节 心肌\n期前收缩与代偿间歇。', '第二节 心肌\n期前收缩与代偿间歇。', 1, 1))
            self.store.db.execute('INSERT INTO segments VALUES(?,?,?,?,?,?,?,?,1)',
                                  ('P2', self.slides, 1, '幻灯片 2', '心输出量\n前负荷与每搏输出量。', '心输出量\n前负荷与每搏输出量。', 1, 1))
            self.store.db.execute('INSERT INTO blocks VALUES(?,?,?,?,?,?,?,?,?,?)',
                                  ('CARD', self.lesson['id'], '期前收缩与代偿间歇', '机制',
                                   json.dumps({'type': 'doc', 'content': []}),
                                   json.dumps([{'segmentId': 'B1', 'version': 1}]), 0, 1, 0, '2026-10-30T00:00:00'))
        self.store.card_context.build(self.store, self.lesson['id'])

    def tearDown(self):
        self.store.db.close()
        self.temp.cleanup()

    def test_ranges_widen_from_cited_lines_to_the_teaching_block(self):
        context = self.store.card_context.get(self.store, self.lesson['id'])['CARD']
        self.assertEqual(context['cited'], [[20.0, 30.0]])
        self.assertEqual(context['ranges'], [[20.0, 40.0]], 'the whole labelled block is playable')

    def test_same_process_different_subject_is_not_an_illustration(self):
        query = '临界浓度与踏车行为\n微丝的组装和解聚。'
        page = dict(title='微管的组装', text='微管的组装，微管蛋白与微管。微管的踏车行为。微管。')
        self.assertTrue(card_context._different_subject(query, page, 1))
        self.assertFalse(card_context._different_subject('微管与微丝比较', page))
        page = dict(title='ATP在聚合中的作用', text='聚合作用。聚合。聚合。聚合。ATP帽。ATP帽。ATP帽。')
        hits = card_context._topic_hits('ATP帽与微丝末端动态', page)
        self.assertEqual(hits, 3)
        self.assertFalse(card_context._different_subject('ATP帽与末端动态', page, hits))

    def test_pages_come_from_the_matching_courseware_page(self):
        context = self.store.card_context.get(self.store, self.lesson['id'])['CARD']
        self.assertTrue(context['pages'], 'a page is suggested')
        self.assertEqual(context['pages'][0]['segmentId'], 'P1')
        self.assertIn('期前收缩', context['pages'][0]['title'])

    def test_distractor_with_matching_process_cannot_fill_a_spare_thumbnail(self):
        doc = dict(type='doc', content=[
            dict(type='paragraph', attrs=dict(field='terms'),
                 content=[dict(type='text', text='踏车行为 ｜ 肌动蛋白单体')]),
            dict(type='paragraph', content=[dict(type='text', text='微丝的组装与解聚。')]),
            dict(type='noteDetails', content=[dict(type='text', text='相关主题：微管')]),
        ])
        with self.store.db:
            self.store.db.execute("UPDATE blocks SET title='微丝的踏车行为',content=? WHERE id='CARD'",
                                  (json.dumps(doc),))
            self.store.db.execute("UPDATE segments SET text=? WHERE id='P1'",
                                  ('微丝的踏车行为\n肌动蛋白单体，微丝的组装与解聚。',))
            self.store.db.execute("UPDATE segments SET text=? WHERE id='P2'",
                                  ('微管的组装\n微管的踏车行为。' + '微管和微管蛋白。' * 6,))
        card_context.build(self.store, self.lesson['id'])
        pages = card_context.get(self.store, self.lesson['id'])['CARD']['pages']
        self.assertEqual([item['segmentId'] for item in pages], ['P1'])

    def test_manual_save_keeps_the_choice_and_rejects_foreign_pages(self):
        saved = self.store.dispatch('cardctx.save', {'blockId': 'CARD', 'ranges': [[20, 45]],
                                                    'pages': [{'segmentId': 'P1', 'page': '幻灯片 1', 'title': '期前收缩'}]})
        self.assertTrue(saved['manual'])
        self.assertEqual(saved['ranges'], [[20.0, 45.0]])
        self.store.card_context.build(self.store, self.lesson['id'])
        kept = self.store.card_context.get(self.store, self.lesson['id'])['CARD']
        self.assertEqual(kept['ranges'], [[20.0, 45.0]], 'a rebuild does not overwrite manual choices')
        with self.assertRaises(ValueError):
            self.store.dispatch('cardctx.save', {'blockId': 'CARD', 'ranges': [[1, 2]],
                                                'pages': [{'segmentId': 'UNKNOWN'}]})

    def test_page_feedback_is_recorded_once_and_ignores_foreign_pages(self):
        first=self.store.dispatch('cardctx.feedback',{'blockId':'CARD','rejected':['P1','P1','P2','UNKNOWN']})
        self.assertEqual(first['recorded'],2)
        self.store.dispatch('cardctx.feedback',{'blockId':'CARD','rejected':['P1']})
        count=self.store.db.execute("SELECT COUNT(*) FROM page_feedback WHERE block_id='CARD' AND verdict='rejected'").fetchone()[0]
        self.assertEqual(count,2)

    def test_merge_ranges_joins_nearby_spans_and_drops_empty_ones(self):
        self.assertEqual(card_context.merge_ranges([(10, 20), (22, 30), (60, 70)]), [[10, 30], [60, 70]])
        self.assertEqual(card_context.merge_ranges([(10, 10)]), [])

    def test_supplement_card_gets_its_time_range_without_a_textbook_section(self):
        with self.store.db:
            self.store.db.execute('INSERT INTO segments VALUES(?,?,?,?,?,?,?,?,1)',
                                  ('C1', self.lecture, 4, '第 5 段', '课堂补充：过氧化物酶体与溶酶体比较。', '课堂补充：过氧化物酶体与溶酶体比较。', 1, 1))
            self.store.db.execute('INSERT INTO segment_times VALUES(?,?,?,?)', ('C1', 40, 50, '转写时间戳'))
            self.store.db.execute('INSERT INTO segment_sections VALUES(?,?,?)', ('C1', '课堂补充（未对应教材节）', 0))
            self.store.db.execute('INSERT INTO blocks VALUES(?,?,?,?,?,?,?,?,?,?)',
                                  ('SUP', self.lesson['id'], '过氧化物酶体比较', '概念',
                                   json.dumps({'type': 'doc', 'content': []}),
                                   json.dumps([{'segmentId': 'C1', 'version': 1}]), 0, 1, 0, '2026-10-30T00:00:00'))
        self.store.card_context.build(self.store, self.lesson['id'])
        context = self.store.card_context.get(self.store, self.lesson['id'])['SUP']
        self.assertEqual(context['ranges'], [[40.0, 50.0]])


if __name__ == '__main__':
    unittest.main()
