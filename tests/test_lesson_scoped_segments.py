import tempfile
import unittest
from pathlib import Path

from worker.main import Store


class ScopedLessonSegments(unittest.TestCase):
    def setUp(self):
        base = Path(__file__).resolve().parents[1] / '.test-artifacts'
        base.mkdir(exist_ok=True)
        self.temp = tempfile.TemporaryDirectory(dir=base)
        self.root = Path(self.temp.name)
        self.store = Store(self.root / 'library')
        course = self.store.create_course('细胞生物学')
        self.lesson = self.store.create_lesson(course['id'], '跨膜运输')['id']
        first = self.root / '讲义.txt'
        first.write_text('第一段。\n\n第二段。', encoding='utf-8')
        second = self.root / '教材.txt'
        second.write_text('教材一。\n\n教材二。', encoding='utf-8')
        self.first = self.store.import_material(self.lesson, first)['importedIds'][0]
        self.second = self.store.import_material(self.lesson, second)['importedIds'][0]
        with self.store.db:
            self.store.db.execute('UPDATE segments SET reviewed=1 WHERE material_id=?', (self.second,))

    def tearDown(self):
        self.store.db.close()
        self.temp.cleanup()

    def test_counts_survive_segment_payload_trimming(self):
        data = self.store.lesson(self.lesson, segments_for=self.first)
        first = next(item for item in data['materials'] if item['id'] == self.first)
        second = next(item for item in data['materials'] if item['id'] == self.second)
        self.assertEqual(len(first['segments']), 2)
        self.assertEqual(second['segments'], [])
        self.assertEqual(second['archivedSegments'], [])
        self.assertEqual(second['segmentCount'], 2)
        self.assertEqual(second['reviewedCount'], 2)
        self.assertEqual(second['usageReport']['totalSegments'], 2)
        self.assertEqual(second['usageReport']['reviewedSegments'], 2)
        self.assertEqual(second['usageReport']['pageCount'], 2)


if __name__ == '__main__':
    unittest.main()
