import sqlite3
import tempfile
import unittest
import uuid
from pathlib import Path

from pptx import Presentation
from pptx.enum.shapes import MSO_SHAPE, MSO_CONNECTOR

from worker.main import Store
from worker import recognition_reuse, slide_vector


class RecognitionReuseTests(unittest.TestCase):
    def setUp(self):
        base = Path(__file__).resolve().parents[1] / '.test-artifacts'
        base.mkdir(exist_ok=True)
        self.temp = tempfile.TemporaryDirectory(dir=base)
        self.store = Store(Path(self.temp.name) / 'library')
        self.course = self.store.create_course('测试课程')
        self.lesson = self.store.create_lesson(self.course['id'], '测试课次')
        self.hash = 'a' * 64

    def tearDown(self):
        self.store.db.close()
        self.temp.cleanup()

    def material(self, name, recognized, text, version=1, reviewed=0, native='原页'):
        material_id = uuid.uuid4().hex
        self.store.db.execute(
            'INSERT INTO materials(id,lesson_id,name,kind,path,status,created,hash) VALUES(?,?,?,?,?,?,?,?)',
            (material_id, self.lesson['id'], name, 'slides', None, 'review', '2026-11-04', self.hash))
        segment_id = uuid.uuid4().hex
        self.store.db.execute(
            'INSERT INTO segments(id,material_id,position,page,original,text,reviewed,version) VALUES(?,?,?,?,?,?,?,?)',
            (segment_id, material_id, 0, '幻灯片 1', native, text, reviewed, version))
        self.store.db.execute(
            'INSERT INTO slide_pages VALUES(?,?,?,?)',
            (segment_id, native, '{"images":[{"id":"image-1"}]}', int(recognized)))
        self.store.db.commit()
        return material_id, segment_id

    def test_identical_material_inherits_recognized_page_text(self):
        source_id, _ = self.material('source.pptx', True, '识别后的文字', version=2)
        current_id, current_segment = self.material('copy.pptx', False, '原页')
        material = self.store.exists('materials', current_id)
        reused = recognition_reuse.reuse(self.store, material, 'slide_pages')
        self.assertEqual(reused, 1)
        row = self.store.db.execute(
            'SELECT s.text,s.version,p.recognized FROM segments s JOIN slide_pages p ON p.segment_id=s.id WHERE s.id=?',
            (current_segment,)).fetchone()
        self.assertEqual(row['text'], '识别后的文字')
        self.assertEqual(row['version'], 2)
        self.assertEqual(row['recognized'], 1)

    def test_edited_current_page_is_not_overwritten(self):
        self.material('source.pptx', True, '识别后的文字', version=2)
        current_id, current_segment = self.material('copy.pptx', False, '人工改过的文字', version=2)
        material = self.store.exists('materials', current_id)
        self.assertEqual(recognition_reuse.reuse(self.store, material, 'slide_pages'), 0)
        row = self.store.db.execute('SELECT text FROM segments WHERE id=?', (current_segment,)).fetchone()
        self.assertEqual(row['text'], '人工改过的文字')

    def test_only_plain_text_boxes_are_not_treated_as_visuals(self):
        deck = Presentation()
        slide = deck.slides.add_slide(deck.slide_layouts[6])
        text = slide.shapes.add_textbox(0, 0, 1000000, 500000)
        text.text_frame.text = '标题'
        slide.shapes.add_shape(MSO_SHAPE.RECTANGLE, 0, 0, 1000000, 500000)
        self.assertEqual(slide_vector.vector_shapes(slide), [])
        slide.shapes.add_connector(MSO_CONNECTOR.STRAIGHT, 0, 0, 1000000, 500000)
        self.assertEqual(len(slide_vector.vector_shapes(slide)), 1)


if __name__ == '__main__':
    unittest.main()
