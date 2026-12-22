"""A picture-only plan must never overwrite personal note edits or other lessons."""
import tempfile,unittest,json
from pathlib import Path
from pypdf import PdfWriter
from worker.main import Store,text_document
from worker.figure_audit import body_hash

class FigureAuditTests(unittest.TestCase):
 def setUp(self):
  self.tmp=tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parents[1]/'.test-artifacts');self.root=Path(self.tmp.name);self.s=Store(self.root/'library')
  course=self.s.create_course('配图方案测试');self.lesson=self.s.create_lesson(course['id'],'原课');self.other=self.s.create_lesson(course['id'],'另课')
  path=self.root/'课件.pdf';writer=PdfWriter();writer.add_blank_page(960,540);writer.write(path)
  self.material=self.s.import_material(self.lesson['id'],path)['materials'][0]
  self.block=self.s.add_block(self.lesson['id'])['blocks'][0]
  self.s.save_block(self.block['id'],'结构卡','机制',text_document('原有文字 -70 mV，不改写。'),[],self.block['version']);self.block=self.s.lesson(self.lesson['id'])['blocks'][0]
  self.row=dict(cardId=self.block['id'],title=self.block['title'],bodyHash=body_hash(self.block['content']),sourceHash=self.material['hash'],page=1,region=[.2,.2,.7,.6],caption='相关图表')
 def tearDown(self):self.s.db.close();self.tmp.cleanup()
 def apply(self,rows=None,lesson_id=None):
  return self.s.dispatch('note.figure_audit',dict(lessonId=lesson_id or self.lesson['id'],plan=dict(format='note-figure-audit-v1',lessonId=self.lesson['id'],rows=rows or [self.row])))
 def test_crop_import_is_durable_idempotent_and_keeps_prose(self):
  result=self.apply();self.assertEqual(result['report']['changedCards'],1)
  b=result['data']['blocks'][0];self.assertIn('原有文字 -70 mV，不改写。',self.s.document_text(b['content']))
  self.assertEqual(body_hash(b['content']),self.row['bodyHash']);self.assertEqual(self.apply()['report']['changedCards'],0)
  self.s.db.close();self.s=Store(self.root/'library');self.assertEqual(self.s.lesson(self.lesson['id'])['blocks'][0]['content'],b['content'])
 def test_changed_prose_and_personal_picture_are_preserved(self):
  b=self.block;self.s.save_block(b['id'],b['title'],b['kind'],text_document('用户新增批注正文'),[],b['version'])
  result=self.apply();self.assertEqual(result['report']['changedCards'],0);self.assertEqual(len(result['report']['skipped']),1)
 def test_other_lesson_duplicate_rows_and_invalid_regions_cannot_mutate(self):
  with self.assertRaises(ValueError):self.apply(lesson_id=self.other['id'])
  with self.assertRaises(ValueError):self.apply(rows=[self.row,self.row])
  with self.assertRaises(ValueError):self.apply(rows=[{**self.row,'region':[0,0,1,float('nan')]}])
  self.assertEqual(self.s.lesson(self.lesson['id'])['blocks'][0]['content'],self.block['content'])
 def test_user_modified_image_caption_is_not_replaced_by_old_plan(self):
  b=self.apply()['data']['blocks'][0];doc=b['content'];node=next(n for n in doc['content'] if n['type']=='noteFigure');node['attrs']['caption']='我自己添加的截图说明'
  self.s.save_block(b['id'],b['title'],b['kind'],doc,[],b['version']);result=self.apply()
  self.assertEqual(result['report']['changedCards'],0);self.assertIn('我自己添加的截图说明',self.s.document_text(result['data']['blocks'][0]['content']))

if __name__=='__main__':unittest.main()
