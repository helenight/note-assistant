import tempfile
import unittest
from pathlib import Path
from worker.main import Store


class SegmentRemovalTests(unittest.TestCase):
    def setUp(self):
        base = Path(__file__).resolve().parents[1] / '.test-artifacts'; base.mkdir(exist_ok=True)
        self.temp = tempfile.TemporaryDirectory(dir=base); self.root = Path(self.temp.name)
        self.store = Store(self.root / 'library')
        course = self.store.create_course('细胞生物学')
        self.lesson = self.store.create_lesson(course['id'], '删除句子')
        path = self.root / '课堂.txt'
        path.write_text('第一句课堂内容。\n第二句课堂内容。', encoding='utf-8')
        self.material = self.store.import_material(self.lesson['id'], path)['materials'][-1]
        if len(self.material['segments']) == 1:
            self.store.dispatch('review.split', {'materialId': self.material['id'], 'expectedVersion': self.material['segments'][0]['version']})
            self.material = next(item for item in self.store.lesson(self.lesson['id'])['materials'] if item['id'] == self.material['id'])
        self.spans = self.material['segments']

    def tearDown(self):
        self.store.db.close(); self.temp.cleanup()

    def call(self, method, **params): return self.store.dispatch(method, params)

    def test_removing_a_line_takes_it_out_of_the_working_transcript_and_back(self):
        span = self.spans[0]
        fresh = self.store.exists('segments', span['id'])
        data = self.call('review.segment_remove', segmentId=span['id'], expectedVersion=fresh['version'])
        material = next(item for item in data['materials'] if item['id'] == self.material['id'])
        self.assertEqual([item['id'] for item in material['segments']], [self.spans[1]['id']])
        self.assertIn(span['id'], [item['id'] for item in material['archivedSegments']])
        rows = self.store.rows('SELECT id FROM segments WHERE material_id=? AND active=1', (self.material['id'],))
        self.assertNotIn(span['id'], [row['id'] for row in rows])
        removed = self.call('review.removed', materialId=self.material['id'])
        self.assertEqual([row['id'] for row in removed], [span['id']])
        restored = self.call('review.segment_restore', segmentId=span['id'], expectedVersion=fresh['version'])
        material = next(item for item in restored['materials'] if item['id'] == self.material['id'])
        self.assertEqual(len(material['segments']), 2)
        self.assertNotIn(span['id'], [item['id'] for item in material['archivedSegments']])
        self.assertEqual(self.call('review.removed', materialId=self.material['id']), [])

    def test_archived_old_text_cannot_be_restored_from_the_removal_list(self):
        span = self.spans[0]
        with self.store.db:
            self.store.db.execute('UPDATE segments SET active=0 WHERE id=?', (span['id'],))
        with self.assertRaisesRegex(ValueError, '不属于在本页删除'):
            self.call('review.segment_restore', segmentId=span['id'], expectedVersion=self.store.exists('segments', span['id'])['version'])

    def test_a_stale_version_cannot_delete_the_wrong_line(self):
        span = self.spans[0]
        with self.assertRaisesRegex(ValueError, '文字已变化'):
            self.call('review.segment_remove', segmentId=span['id'], expectedVersion=(self.store.exists('segments', span['id'])['version'] or 0) + 5)
        self.assertTrue(self.store.exists('segments', span['id'])['active'])


if __name__ == '__main__':
    unittest.main()
