import tempfile
import unittest
from pathlib import Path
from zipfile import ZipFile
from worker.main import Store,document_text,render_html,render_markdown,validate_document
from worker.note_document import document,cells,normalize_content
from worker.title_text import short_title,display_title


class NoteDocumentTests(unittest.TestCase):
    def test_short_card_titles_keep_the_label_not_the_definition(self):
        self.assertEqual(short_title('微循环血流阻力 微循环中血流形式一般为层流， 其血流量与微动脉、 微静脉之间的血压差'),'微循环血流阻力')
        self.assertEqual(short_title('毛细血管有效流体静压 毛细血管有效流体静压即毛细血管血压与组织液静水压的差值， 是 · 概念与组成'),'毛细血管有效流体静压')
        self.assertEqual(short_title('T 细胞和细胞免疫应答 · 双光子显微镜观察树突细胞与T细胞的接触和运动'),'双光子显微镜观察树突细胞与T细胞的接触和运动')
        self.assertEqual(short_title('CO_{2} 的运输形式'),'CO_{2} 的运输形式')
        self.assertEqual(short_title('知识点一 · 整理后的课堂内容'),'知识点一 · 整理后的课堂内容')
        self.assertEqual(short_title('“4”期自动去极化速度'),'“4”期自动去极化速度')
        self.assertEqual(short_title('“微循环血流阻力”'),'微循环血流阻力')
    def test_export_title_uses_plain_unicode_scripts(self):
        self.assertEqual(display_title('CO_{2} 的运输形式'),'CO₂ 的运输形式')
        self.assertEqual(display_title('Ca^{2+} 的运输'),'Ca²⁺ 的运输')
        self.assertEqual(display_title('影响 CO$_2$ 运输的因素'),'影响 CO₂ 运输的因素')
        self.assertEqual(display_title('$CO_2$ 的运输'),'CO₂ 的运输')
    def test_headings_bold_lists_and_math_survive_without_literal_markdown(self):
        doc=document('### 机制\n- **结合** 后 $x_{1}$ 改变\n- 第二步\n前 $$y^{2}$$ 后')
        validate_document(doc);self.assertEqual([n['type'] for n in doc['content']],['heading','bulletList','paragraph'])
        self.assertIn('<strong>结合</strong>',render_html(doc));self.assertIn('前 $y^{2}$ 后',document_text(doc));self.assertNotIn('**',document_text(doc))
    def test_tables_preserve_literal_and_math_pipes_and_native_formula(self):
        self.assertEqual(cells(r'|A|a\||'),['A','a|']);self.assertEqual(cells('|A|$|x|$|'),['A','$|x|$'])
        doc=document('|项目|内容|\n|---|---|\n|离子|$\\mathrm{Ca}^{2+}$|\n|符号|$|x|$|');validate_document(doc)
        self.assertEqual(doc['content'][0]['type'],'table');self.assertEqual(render_html(doc).count('<td>'),4)
        md=render_markdown(doc);self.assertIn('| --- | --- |',md);self.assertIn(r'\mathrm{Ca}^{2+}',md);self.assertIn(r'\vert x\vert ',md)
        restored=document(md);self.assertEqual(restored['content'][0]['type'],'table')
    def test_malformed_tables_keep_extra_text_and_invalid_rich_rows_are_rejected(self):
        doc=document('|A|B|\n|---|---|\n|一|二|三|\n末尾。');self.assertIn('三',document_text(doc));self.assertIn('末尾',document_text(doc))
        with self.assertRaises(ValueError):validate_document({'type':'doc','content':[{'type':'table','content':[]}]})
    def test_inline_subscripts_superscripts_and_italics_become_native_marks(self):
        doc=document('CO_{2} 与 Ca^{2+}，*可逆*，**重点**，H<sub>2</sub>O')
        validate_document(doc)
        self.assertIn('<sub>2</sub>',render_html(doc))
        self.assertIn('<sup>2+</sup>',render_html(doc))
        self.assertIn('<em>可逆</em>',render_html(doc))
        self.assertIn('<strong>重点</strong>',render_html(doc))
        text=document_text(doc)
        self.assertIn('CO2',text)
        self.assertIn('Ca2+',text)
        self.assertNotIn('_{2}',text)
        self.assertNotIn('^{2+}',text)
        self.assertNotIn('*可逆*',text)
    def test_legacy_saved_text_markers_are_normalized_without_rewriting_the_note(self):
        stored={'type':'doc','content':[{'type':'paragraph','content':[{'type':'text','text':'CO_{2} 与 Ca^{2+}，*可逆*'}]}]}
        normalized=normalize_content(stored)
        self.assertIn('<sub>2</sub>',render_html(normalized))
        self.assertIn('<sup>2+</sup>',render_html(normalized))
        self.assertIn('<em>可逆</em>',render_html(normalized))
        self.assertEqual(stored['content'][0]['content'][0]['text'],'CO_{2} 与 Ca^{2+}，*可逆*')
    def test_orphan_math_scripts_become_native_marks(self):
        stored={'type':'doc','content':[{'type':'paragraph','content':[
            {'type':'text','text':'CO'},{'type':'inlineMath','attrs':{'latex':'_2'}},
            {'type':'text','text':' 与 Ca'},{'type':'inlineMath','attrs':{'latex':'^{2+}'}},
        ]}]}
        normalized=normalize_content(stored)
        html=render_html(normalized)
        self.assertIn('<sub>2</sub>',html)
        self.assertIn('<sup>2+</sup>',html)
        self.assertNotIn('$',render_markdown(normalized))
    def test_word_export_has_editable_table_cells_and_native_math_and_sources(self):
        base=Path(__file__).resolve().parents[1]/'.test-artifacts'
        with tempfile.TemporaryDirectory(dir=base) as folder:
            s=Store(Path(folder)/'library')
            try:
                lesson=s.create_lesson(s.create_course('细胞生物学')['id'],'表格笔记');s.add_block(lesson['id']);block=s.lesson(lesson['id'])['blocks'][0]
                content=document('|类型|作用|\n|---|---|\n|钙泵|$\\mathrm{Ca}^{2+}$ 转运|')
                s.save_block(block['id'],'泵比较','机制',content,[],block['version'])
                file=Path(folder)/'笔记.docx';s.export_docx(lesson['id'],file,{r'\mathrm{Ca}^{2+}':'<math xmlns="http://www.w3.org/1998/Math/MathML"><msup><mi mathvariant="normal">Ca</mi><mrow><mn>2</mn><mo>+</mo></mrow></msup></math>'})
                with ZipFile(file) as z:xml=z.read('word/document.xml').decode()
                self.assertIn('<w:tbl>',xml);self.assertIn('钙泵',xml);self.assertIn('<m:oMath>',xml);self.assertIn('<w:tblHeader',xml);self.assertIn('出处',xml)
            finally:s.db.close()
