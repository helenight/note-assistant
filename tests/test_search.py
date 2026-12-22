import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock
from worker.main import Store
from worker import search


class SearchTests(unittest.TestCase):
    def setUp(self):
        base = Path(__file__).resolve().parents[1] / '.test-artifacts'; base.mkdir(exist_ok=True)
        self.temp = tempfile.TemporaryDirectory(dir=base)
        self.store = Store(Path(self.temp.name) / 'library')
        course = self.store.create_course('搜索测试')
        self.lesson = self.store.create_lesson(course['id'], '循环1')
        with self.store.db:
            self.store.db.execute('INSERT INTO materials VALUES(?,?,?,?,?,?,?,?,?)',
                                  ('M', self.lesson['id'], '课堂.docx', 'text', '', 'confirmed', None, '', '2026-10-31T00:00:00'))
            for position, text in enumerate(['心肌细胞的跨膜电位。', '血压是血液对血管壁的侧压力。']):
                self.store.db.execute('INSERT INTO segments VALUES(?,?,?,?,?,?,?,?,1)',
                                      ('S%d' % position, 'M', position, '第 %d 段' % (position + 1), text, text, 1, 1))

    def tearDown(self):
        self.store.db.close(); self.temp.cleanup()

    def test_three_character_search_and_rebuild_only_when_content_changes(self):
        with mock.patch.object(search, 'rebuild', wraps=search.rebuild) as rebuild:
            first = search.query(self.store, '心肌细胞', self.lesson['id'])
            second = search.query(self.store, '心肌细胞', self.lesson['id'])
        self.assertEqual(len(first), 1)
        self.assertEqual(len(second), 1)
        self.assertEqual(rebuild.call_count, 1, 'unchanged content reuses the FTS index')
        with self.store.db:
            self.store.db.execute("UPDATE segments SET text=?,version=version+1 WHERE id='S1'", ('新的血压说明。',))
        with mock.patch.object(search, 'rebuild', wraps=search.rebuild) as rebuild:
            search.query(self.store, '新的血压', self.lesson['id'])
        self.assertEqual(rebuild.call_count, 1, 'an edited segment invalidates the index')

    def test_two_character_fallback_finds_chinese_text(self):
        rows = search.query(self.store, '血压', self.lesson['id'])
        self.assertTrue(rows)
        self.assertIn('<mark>血压</mark>', rows[0]['snippet'])


if __name__ == '__main__':
    unittest.main()
