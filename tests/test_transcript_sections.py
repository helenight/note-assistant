import sqlite3
import tempfile
import unittest
from pathlib import Path
from worker.main import Store


class TranscriptSectionTests(unittest.TestCase):
    def setUp(self):
        base = Path(__file__).resolve().parents[1] / '.test-artifacts'; base.mkdir(exist_ok=True)
        self.temp = tempfile.TemporaryDirectory(dir=base); self.root = Path(self.temp.name)
        self.store = Store(self.root / 'library')
        course = self.store.create_course('循环生理')
        self.lesson = self.store.create_lesson(course['id'], '循环1')
        path = self.root / '课堂.txt'
        path.write_text('课堂转写占位。', encoding='utf-8')
        self.material = self.store.import_material(self.lesson['id'], path)['materials'][-1]

    def tearDown(self):
        self.store.db.close(); self.temp.cleanup()

    def build(self):
        """Replace the single placeholder span with timed sentence spans."""
        material = self.material['id']
        with self.store.db:
            self.store.db.execute('DELETE FROM segments WHERE material_id=?', (material,))
            rows = [('S1', 0, 0, 20, '那么这一节我们先讲心输出量。'),
                    ('S2', 1, 21, 40, '影响心输出量的因素主要有前负荷。'),
                    ('S3', 2, 41, 60, '后负荷也会影响每搏输出量。'),
                    ('S4', 3, 200, 240, '接下来我们看心肌工作细胞的动作电位。'),
                    ('S5', 4, 241, 280, '静息电位主要由钾离子决定。')]
            for key, position, start, end, text in rows:
                self.store.db.execute('INSERT INTO segments(id,material_id,position,page,original,text) VALUES(?,?,?,?,?,?)',
                                      (key, material, position, '第 %d 段' % (position + 1), text, text))
                self.store.db.execute('INSERT OR REPLACE INTO segment_times VALUES(?,?,?,?)', (key, start, end, '转写时间戳'))
            self.store.db.execute('UPDATE segments SET reviewed=1 WHERE material_id=?', (material,))
        return material

    def test_units_are_minutes_long_and_new_grouping_keeps_confirmations(self):
        material = self.build()
        result = self.store.dispatch('review.group_sections', {'materialId': material})
        self.assertEqual(result['segments'], 5)
        self.assertGreaterEqual(result['units'], 2, 'a real pause and a "next topic" move split the transcript')
        self.assertTrue(all('（' in title and '–' in title for title in result['titles']))
        reviewed = self.store.db.execute('SELECT COUNT(*) FROM segments WHERE material_id=? AND reviewed=1', (material,)).fetchone()[0]
        self.assertEqual(reviewed, 5, 're-cutting only changes section labels; confirmed text stays confirmed')
        sections = self.store.db.execute('SELECT COUNT(DISTINCT section_title) FROM segment_sections WHERE segment_id IN (SELECT id FROM segments WHERE material_id=?)', (material,)).fetchone()[0]
        self.assertEqual(sections, result['units'])

    def test_a_short_pause_does_not_split_a_teaching_unit(self):
        material = self.build()
        result = self.store.dispatch('review.group_sections', {'materialId': material})
        first = self.store.db.execute("SELECT section_index FROM segment_sections WHERE segment_id='S1'").fetchone()[0]
        second = self.store.db.execute("SELECT section_index FROM segment_sections WHERE segment_id='S2'").fetchone()[0]
        self.assertEqual(first, second)
        fourth = self.store.db.execute("SELECT section_index FROM segment_sections WHERE segment_id='S4'").fetchone()[0]
        self.assertGreater(fourth, first, 'a 140-second gap starts a new unit')


    def test_a_late_return_to_an_earlier_chapter_is_not_pushed_into_the_next_one(self):
        """The lecture ends inside 血管生理; the one-pass order alignment would
        otherwise call the last minutes 器官循环, a chapter never taught."""
        book = self.root / '课本.txt'
        book.write_text('课本占位。', encoding='utf-8')
        textbook = self.store.import_material(self.lesson['id'], book)['materials'][-1]
        material = self.build()
        with self.store.db:
            self.store.db.execute('DELETE FROM segments WHERE material_id=?', (textbook['id'],))
            pages = ['第一节 甲章\n一、甲要点\n甲甲甲甲。', '第二节 乙章\n一、乙要点\n乙乙乙乙。', '第三节 丙章\n一、丙要点\n丙丙丙丙。']
            for index, text in enumerate(pages):
                self.store.db.execute('INSERT INTO segments(id,material_id,position,page,original,text) VALUES(?,?,?,?,?,?)',
                                      ('T%d' % index, textbook['id'], index, '第 %d 页' % (index + 1), text, text))
            self.store.db.execute('DELETE FROM segments WHERE material_id=?', (material,))
            spans = [('S1', 0, 0, 30, '甲甲甲甲。'), ('S2', 1, 30, 60, '甲甲甲甲。'),
                     ('S3', 2, 60, 90, '乙乙乙乙。'), ('S4', 3, 90, 120, '乙乙乙乙。'),
                     ('S5', 4, 120, 150, '丙丙丙丙。'), ('S6', 5, 150, 180, '丙丙丙丙。'),
                     ('S7', 6, 200, 230, '甲甲甲甲。'), ('S8', 7, 230, 260, '甲甲甲甲。')]
            for key, position, start, end, text in spans:
                self.store.db.execute('INSERT INTO segments(id,material_id,position,page,original,text) VALUES(?,?,?,?,?,?)',
                                      (key, material, position, '第 %d 段' % (position + 1), text, text))
                self.store.db.execute('INSERT OR REPLACE INTO segment_times VALUES(?,?,?,?)', (key, start, end, '转写时间戳'))
        result = self.store.dispatch('review.group_sections', {'materialId': material, 'textbookMaterialId': textbook['id']})
        self.assertEqual(result.get('source'), 'syllabus')
        last = self.store.db.execute("SELECT section_title FROM segment_sections WHERE segment_id='S8'").fetchone()[0]
        self.assertTrue(last.startswith('第一节 甲章'), 'the late return keeps the earlier chapter: ' + last)
        second = self.store.db.execute("SELECT section_title FROM segment_sections WHERE segment_id='S3'").fetchone()[0]
        self.assertTrue(second.startswith('第二节 乙章'), second)


if __name__ == '__main__':
    unittest.main()
