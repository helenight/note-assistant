import json
import tempfile
import unittest
from pathlib import Path
from xml.etree import ElementTree as ET
from docx import Document
from pptx import Presentation
from pptx.util import Inches
from pypdf import PdfWriter
from pypdf.generic import DictionaryObject, NameObject, DecodedStreamObject
from worker.main import Store, text_document, document_text, validate_document


class StoreTests(unittest.TestCase):
    def setUp(self):
        workspace = Path(__file__).resolve().parents[1]
        artifacts = workspace / '.test-artifacts'
        artifacts.mkdir(exist_ok=True)
        self.temp = tempfile.TemporaryDirectory(dir=artifacts)
        self.root = Path(self.temp.name)
        self.store = Store(self.root / 'library')
        self.course = self.store.create_course('动物生理学')
        self.lesson = self.store.create_lesson(self.course['id'], '第一课', '第一章')

    def tearDown(self):
        self.store.db.close()
        self.temp.cleanup()

    def import_text(self, text='课堂原文', encoding='utf-8'):
        path = self.root / ('课堂资料' + str(len(list(self.root.glob('*.txt')))) + '.txt')
        path.write_text(text, encoding=encoding)
        data = self.store.import_material(self.lesson['id'], path)
        return data['materials'][-1]['segments'][0]

    def block(self, text='笔记', sources=()):
        block = self.store.add_block(self.lesson['id'])['blocks'][-1]
        data = self.store.save_block(block['id'], '知识点 & <检查>', '概念', text_document(text), list(sources), 1)
        return next(b for b in data['blocks'] if b['id'] == block['id'])

    def test_chinese_encodings_and_original_is_immutable(self):
        for encoding in ['utf-8-sig', 'utf-16', 'gb18030']:
            segment = self.import_text('细胞生物学：膜与运输', encoding)
            self.assertEqual(segment['text'], '细胞生物学：膜与运输')
            saved = self.store.save_segment(segment['id'], '修订文字', 1)
            self.assertEqual(saved['original'], '细胞生物学：膜与运输')
            self.assertEqual(saved['version'], 2)

    def test_changed_source_invalidates_review_and_citations(self):
        segment = self.import_text()
        self.store.confirm_segment(segment['id'], 1)
        block = self.block(sources=[segment['id']])
        self.store.save_segment(segment['id'], '重新校对的原文', 1)
        data = self.store.lesson(self.lesson['id'])
        self.assertEqual(data['materials'][0]['segments'][0]['reviewed'], 0)
        self.assertEqual(data['blocks'][0]['source_stale'], 1)
        self.assertIn('需重新核对', self.store.citation_text(data['blocks'][0]))
        self.assertEqual(data['blocks'][0]['content'], block['content'])
        self.store.confirm_segment(segment['id'], 2)
        self.assertEqual(self.store.lesson(self.lesson['id'])['blocks'][0]['source_stale'], 1)
        updated = self.store.save_block(block['id'], block['title'], block['kind'], block['content'], [segment['id']], block['version'])['blocks'][0]
        self.assertEqual(updated['source_stale'], 0)
        self.assertEqual(updated['sources'][0]['version'], 2)

    def test_optimistic_conflict_does_not_overwrite(self):
        block = self.block('已保存版本')
        with self.assertRaisesRegex(ValueError, '版本发生变化'):
            self.store.save_block(block['id'], '过期修改', '概念', text_document('冲突'), [], 1)
        self.assertEqual(self.store.lesson(self.lesson['id'])['blocks'][0]['content'], block['content'])
        segment = self.import_text()
        self.store.save_segment(segment['id'], '新文字', 1)
        with self.assertRaises(ValueError): self.store.save_segment(segment['id'], '旧文字', 1)

    def test_sources_must_be_confirmed_and_from_this_lesson(self):
        segment = self.import_text()
        with self.assertRaises(ValueError): self.block(sources=[segment['id']])
        self.store.confirm_segment(segment['id'], 1)
        other = self.store.create_lesson(self.course['id'], '第二课')
        block = self.store.add_block(other['id'])['blocks'][0]
        with self.assertRaises(ValueError): self.store.save_block(block['id'], '跨课引用', '概念', text_document('正文'), [segment['id']], 1)

    def test_photo_cleanup_never_deletes_user_original(self):
        original = self.root / '课本照片.png'
        original.write_bytes(b'fixture-original')
        material = self.store.import_material(self.lesson['id'], original)['materials'][0]
        segment = material['segments'][0]
        copied = Path(self.store.asset(material['id'])['path'])
        with self.assertRaises(ValueError): self.store.confirm_segment(segment['id'], 1)
        self.store.save_segment(segment['id'], '已人工校对的图中文字', 1)
        self.store.confirm_segment(segment['id'], 2)
        self.assertTrue(original.is_file())
        self.assertEqual(original.read_bytes(), b'fixture-original')
        self.assertFalse(copied.exists())
        with self.assertRaises(ValueError): self.store.asset(material['id'])
        material = self.store.lesson(self.lesson['id'])['materials'][0]
        self.assertEqual(material['status'], 'confirmed')
        self.assertNotIn('path', material)

    def test_reorder_restart_and_history_restore(self):
        first = self.block('旧稿')
        second = self.block('第二点')
        self.store.move_block(second['id'], 'up')
        self.store.save_block(first['id'], '新标题', '机制', text_document('新稿'), [], first['version'])
        revision = next(r for r in self.store.revisions(first['id']) if r['snapshot']['version'] == first['version'])
        self.store.restore(first['id'], revision['id'], first['version'] + 1)
        self.store.db.close()
        self.store = Store(self.root / 'library')
        data = self.store.lesson(self.lesson['id'])
        self.assertEqual(data['blocks'][0]['id'], second['id'])
        restored = data['blocks'][1]
        self.assertEqual(document_text(restored['content']), '旧稿')
        self.assertEqual(restored['version'], 4)
        self.assertEqual(restored['sources'], [])
        self.assertEqual(len(self.store.revisions(first['id'])), 3)

    def test_course_map_uses_textbook_section_hierarchy_beneath_topic_cards(self):
        segment = self.import_text('课堂原文')
        self.store.confirm_segment(segment['id'], 1)
        self.store.db.execute('INSERT INTO segment_sections VALUES(?,?,?)',
                              (segment['id'], '第二节 免疫应答 / 一、抗原 · 第 3 段', 0))
        block = self.block('抗原呈递', sources=[segment['id']])
        data = self.store.card_store.course_map(self.store, self.course['id'])
        nodes = {node['id']: node for node in data['nodes']}
        sections = [node for node in data['nodes'] if node['blockId'] is None and node['title'] in {'第二节 免疫应答', '一、抗原'}]
        self.assertEqual(len(sections), 2)
        top = next(node for node in sections if node['title'] == '第二节 免疫应答')
        leaf = next(node for node in sections if node['title'] == '一、抗原')
        self.assertEqual(leaf['parentId'], top['id'])
        card = nodes[block['id']]
        self.assertEqual(card['title'], block['title'])
        self.assertEqual(card['parentId'], leaf['id'])
        self.assertNotIn('第 3 段', top['title'] + leaf['title'])

    def test_freemind_native_header_stable_ids_and_notes(self):
        block = self.block('说明：A < B & C\n第二行')
        text = self.store.export_map(self.course['id'])['content']
        self.assertTrue(text.startswith('<map version="1.0.1">'))
        root = ET.fromstring(text)
        nodes = list(root.iter('node'))
        self.assertEqual(len(nodes), 5)
        self.assertEqual(len({n.attrib['ID'] for n in nodes}), 5)
        point = nodes[-1]
        self.assertEqual(point.attrib['ID'], 'ID_' + block['id'])
        self.assertEqual(point.attrib['TEXT'], block['title'])
        self.assertEqual(point.attrib['LINK'],'note-assistant://card/'+block['id'])
        self.assertIn('说明：A < B & C', ''.join(point.find('richcontent').itertext()))
        self.assertEqual(text, self.store.export_map(self.course['id'])['content'])

    def test_all_text_exports_escape_html_and_word_is_editable(self):
        segment = self.import_text('<script>课程文字</script>')
        self.store.confirm_segment(segment['id'], 1)
        block = self.block('<script>alert(1)</script> & 中文', [segment['id']])
        exported = self.store.export_lesson(self.lesson['id'], 'html')['content']
        self.assertNotIn('<script>', exported)
        self.assertIn('&lt;script&gt;', exported)
        self.assertIn('课堂资料', exported)
        markdown = self.store.export_lesson(self.lesson['id'], 'markdown')['content']
        self.assertIn('\\<script\\>', markdown)
        target = self.root / '笔记.docx'
        self.store.export_docx(self.lesson['id'], target)
        doc = Document(target)
        body = '\n'.join(p.text for p in doc.paragraphs)
        self.assertIn(block['title'], body)
        self.assertIn('<script>alert(1)</script> & 中文', body)
        self.assertIn('出处：课堂资料', body)
        self.assertIn('Heading 1', [p.style.name for p in doc.paragraphs])

    def test_document_parser_preserves_lists_and_breaks(self):
        doc = {'type': 'doc', 'content': [{'type': 'orderedList', 'content': [text_document('第一步')['content'][0], text_document('第二步')['content'][0]]}]}
        self.assertIn('第二步', document_text(doc))
        from worker.main import render_markdown
        self.assertIn('1. 第一步', render_markdown(doc))
        self.assertIn('2. 第二步', render_markdown(doc))
        self.assertEqual(document_text({'type': 'paragraph', 'content': [{'type': 'text', 'text': '甲'}, {'type': 'hardBreak'}, {'type': 'text', 'text': '乙'}]}), '甲\n乙')

    def test_office_and_pdf_imports_and_bad_file_error(self):
        word = Document()
        word.add_paragraph('Word 课件文字')
        word.add_table(rows=1, cols=1).cell(0, 0).text = '表格内容'
        word_path = self.root / '课件.docx'
        word.save(word_path)
        word_data = self.store.import_material(self.lesson['id'], word_path)['materials'][-1]
        self.assertIn('表格内容', word_data['segments'][0]['text'])
        slides = Presentation()
        slide = slides.slides.add_slide(slides.slide_layouts[6])
        slide.shapes.add_textbox(Inches(1), Inches(1), Inches(5), Inches(1)).text = 'PPTX 课程文字'
        slide.notes_slide.notes_text_frame.text = '教师备注'
        ppt_path = self.root / '课件.pptx'
        slides.save(ppt_path)
        ppt_data = self.store.import_material(self.lesson['id'], ppt_path)['materials'][-1]
        self.assertIn('教师备注', ppt_data['segments'][0]['text'])
        pdf = PdfWriter()
        page = pdf.add_blank_page(width=595, height=842)
        font = DictionaryObject({NameObject('/Type'): NameObject('/Font'), NameObject('/Subtype'): NameObject('/Type1'), NameObject('/BaseFont'): NameObject('/Helvetica')})
        page[NameObject('/Resources')] = DictionaryObject({NameObject('/Font'): DictionaryObject({NameObject('/F1'): pdf._add_object(font)})})
        stream = DecodedStreamObject()
        stream.set_data(b'BT /F1 12 Tf 40 780 Td (Lecture fixture text) Tj ET')
        page[NameObject('/Contents')] = pdf._add_object(stream)
        pdf_path = self.root / '课件.pdf'
        pdf.write(pdf_path)
        pdf_data = self.store.import_material(self.lesson['id'], pdf_path)['materials'][-1]
        self.assertIn('Lecture fixture text', pdf_data['segments'][0]['text'])
        pdf_path.write_bytes(b'not a pdf')
        bad_data = self.store.import_material(self.lesson['id'], pdf_path)['materials'][-1]
        self.assertEqual(bad_data['status'], 'failed')
        self.assertTrue(bad_data['error'])

    def test_audio_storage_without_fake_transcription(self):
        path = self.root / '录音.m4a'
        path.write_bytes(b'fixture audio storage')
        material = self.store.import_material(self.lesson['id'], path)['materials'][0]
        self.assertEqual(material['status'], 'needs_ai')
        self.assertEqual(material['segments'], [])
        self.assertEqual(Path(self.store.asset(material['id'])['path']).read_bytes(), path.read_bytes())

    def test_dispatch_validation_and_unsupported_rich_nodes(self):
        with self.assertRaises(ValueError): self.store.dispatch('arbitrary.command', {})
        with self.assertRaises(ValueError): self.store.setting('../unsafe', {})
        with self.assertRaises(ValueError): validate_document({'type': 'doc', 'content': [{'type': 'image', 'attrs': {'src': 'file:///secret'}}]})
        with self.assertRaises(ValueError): validate_document({'type': 'doc', 'content': [{'type': 'text', 'text': '链接', 'marks': [{'type': 'link', 'attrs': {'href': 'javascript:alert(1)'}}]}]})
        with self.assertRaises(ValueError): self.store.export_map(self.course['id'])


if __name__ == '__main__':
    unittest.main()
