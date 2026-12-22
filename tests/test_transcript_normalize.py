import tempfile
import unittest
from pathlib import Path
from worker.main import Store


class NormalizeSegmentsTests(unittest.TestCase):
    def setUp(self):
        base = Path(__file__).resolve().parents[1] / '.test-artifacts'; base.mkdir(exist_ok=True)
        self.temp = tempfile.TemporaryDirectory(dir=base); self.root = Path(self.temp.name)
        self.store = Store(self.root / 'library')
        course = self.store.create_course('细胞生物学')
        self.lesson = self.store.create_lesson(course['id'], '接口')
        path = self.root / '课堂.txt'
        path.write_text('呃这个细胞膜啊，由脂质组成。\n\n这个这个蛋白质呢，负责运输。', encoding='utf-8')
        self.material = self.store.import_material(self.lesson['id'], path)['materials'][-1]
        self.segments = self.material['segments']
        for span in self.segments: self.store.confirm_segment(span['id'], span['version'])

    def tearDown(self):
        self.store.db.close(); self.temp.cleanup()

    def call(self, method, **params): return self.store.dispatch(method, params)

    def test_confirmed_segments_keep_their_confirmation_and_record_the_pass(self):
        first, second = self.segments
        result = self.call('review.normalize_segments', materialId=self.material['id'], items=[
            {'segmentId': first['id'], 'text': '细胞膜由脂质组成。'},
            {'segmentId': second['id'], 'text': '蛋白质负责运输。'},
        ])
        self.assertEqual(result['changed'], 2)
        data = self.store.lesson(self.lesson['id'])
        material = next(item for item in data['materials'] if item['id'] == self.material['id'])
        after = {span['id']: span for span in material['segments']}
        self.assertEqual(after[first['id']]['text'], '细胞膜由脂质组成。')
        self.assertEqual(after[second['id']]['text'], '蛋白质负责运输。')
        self.assertEqual(after[first['id']]['reviewed'], 1)
        self.assertGreater(after[first['id']]['version'], first['version'])
        self.assertEqual(material['status'], 'ready')
        mode = self.store.db.execute('SELECT mode FROM segment_review_mode WHERE segment_id=?', (first['id'],)).fetchone()
        self.assertEqual(mode['mode'], 'automatic')

    def test_confirmed_cleanup_clears_a_stale_awaiting_review_state(self):
        self.store.db.execute("INSERT OR REPLACE INTO material_pipeline(material_id,state,applied,updated) VALUES(?,'awaiting_review',2,'legacy')", (self.material['id'],))
        self.store.db.commit()
        result = self.call('review.normalize_segments', materialId=self.material['id'], items=[], confirmClean=True)
        self.assertEqual(result['confirmed'], 0)
        row = self.store.db.execute('SELECT state FROM material_pipeline WHERE material_id=?', (self.material['id'],)).fetchone()
        self.assertEqual(row['state'], 'ready')

    def test_unknown_segments_and_blank_text_change_nothing(self):
        first = self.segments[0]
        result = self.call('review.normalize_segments', materialId=self.material['id'], items=[
            {'segmentId': 'missing', 'text': '内容'},
            {'segmentId': first['id'], 'text': '   '},
        ])
        self.assertEqual(result['changed'], 0)
        self.assertEqual(self.store.exists('segments', first['id'])['text'], first['text'])

    def test_confirm_clean_leaves_only_the_marked_lines_for_a_person(self):
        first, second = self.segments
        self.call('review.normalize_segments', materialId=self.material['id'], items=[
            {'segmentId': first['id'], 'text': '细胞膜由脂质组成。'},
            {'segmentId': second['id'], 'text': '蛋白质负责运输〔?〕。'},
        ], confirmClean=True)
        data = self.store.lesson(self.lesson['id'])
        material = next(item for item in data['materials'] if item['id'] == self.material['id'])
        after = {span['id']: span for span in material['segments']}
        self.assertEqual(after[first['id']]['reviewed'], 1)
        self.assertEqual(after[second['id']]['reviewed'], 0)
        self.assertEqual(material['status'], 'review')


if __name__ == '__main__':
    unittest.main()
