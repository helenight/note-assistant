import json
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

from worker.main import Store


def doc(*parts):
    return {'type': 'doc', 'content': list(parts)}


def paragraph(text):
    return {'type': 'paragraph', 'content': [{'type': 'text', 'text': text}]}


def heading(text):
    return {'type': 'heading', 'attrs': {'level': 2}, 'content': [{'type': 'text', 'text': text}]}


class ReviewCardTests(unittest.TestCase):
    def setUp(self):
        parent = Path(__file__).resolve().parents[1] / '.test-artifacts'
        self.temp = tempfile.TemporaryDirectory(dir=parent)
        self.store = Store(Path(self.temp.name) / 'library')
        course = self.store.create_course('原子卡验证')
        self.lesson = self.store.create_lesson(course['id'], '膜运输')
        self.course = course

    def tearDown(self):
        self.store.db.close()
        self.temp.cleanup()

    def block(self, title, text, kind='机制', position=0, block_id=None):
        block_id = block_id or ('b' * 31 + str(position))
        content = doc(
            paragraph('核心结论：' + text),
            heading('机制步骤'),
            paragraph('首先发生构象变化，然后底物结合，最后释放到细胞质。'),
            heading('能量来源'),
            paragraph('该过程消耗 ATP，泵每循环转运 3 个钠离子和 2 个钾离子。'),
        )
        with self.store.db:
            self.store.db.execute(
                'INSERT INTO blocks VALUES(?,?,?,?,?,?,?,1,0,?)',
                (block_id, self.lesson['id'], title, kind, json.dumps(content, ensure_ascii=False), '[]', position, datetime.now(timezone.utc).isoformat()),
            )
        return block_id

    def test_generation_is_local_bounded_and_skips_fallback(self):
        self.block('钠钾泵的工作机制', '钠钾泵维持细胞膜两侧的离子梯度。', position=0)
        self.block('课堂原文', '本单元整理未完整返回，保留课堂原文：老师说了很多话。', kind='待确认', position=1)
        report = self.store.dispatch('atomic.generate', {'lessonId': self.lesson['id']})
        self.assertGreaterEqual(report['active'], 1)
        items = self.store.dispatch('atomic.list', {'lessonId': self.lesson['id']})
        self.assertTrue(items)
        self.assertTrue(all(item['blockId'] != 'b' * 31 + '1' for item in items))
        self.assertTrue(all(item['kind'] in {'qa', 'cloze', 'order', 'compare'} for item in items))
        self.assertTrue(all(item['prompt'] and item['answer'] for item in items))

    def test_every_topic_gets_a_question_before_second_round(self):
        ids = {self.block('膜运输机制'+str(i), '钠钾泵维持细胞膜两侧的离子梯度。', position=i) for i in range(18)}
        self.store.dispatch('atomic.generate', {'lessonId': self.lesson['id']})
        items = self.store.dispatch('atomic.list', {'lessonId': self.lesson['id']})
        self.assertEqual(len(items), 25)
        self.assertEqual({row['blockId'] for row in items}, ids)

    def test_again_returns_soon_and_good_schedules_later(self):
        block_id = self.block('钠钾泵的工作机制', '钠钾泵维持细胞膜两侧的离子梯度。')
        self.store.dispatch('atomic.generate', {'lessonId': self.lesson['id']})
        item = self.store.dispatch('atomic.list', {'lessonId': self.lesson['id']})[0]
        again = self.store.dispatch('atomic.grade', {'id': item['id'], 'rating': 1})
        self.assertLess(again['intervalDays'], 0.02)
        self.assertEqual(again['lapses'], 1)
        good = self.store.dispatch('atomic.grade', {'id': item['id'], 'rating': 3})
        self.assertGreater(good['intervalDays'], again['intervalDays'])
        self.assertEqual(good['reps'], 2)
        self.assertEqual(good['blockId'], block_id)

    def test_missing_block_does_not_leave_stale_items_active(self):
        block_id = self.block('钠钾泵的工作机制', '钠钾泵维持细胞膜两侧的离子梯度。')
        self.store.dispatch('atomic.generate', {'lessonId': self.lesson['id']})
        with self.store.db:
            self.store.db.execute("INSERT INTO deleted_records VALUES('blocks',?, 'test')", (block_id,))
        report = self.store.dispatch('atomic.generate', {'lessonId': self.lesson['id']})
        self.assertEqual(report['active'], 0)
        self.assertEqual(self.store.dispatch('atomic.list', {'lessonId': self.lesson['id']}), [])


if __name__ == '__main__':
    unittest.main()
