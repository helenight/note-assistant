import unittest
from types import SimpleNamespace
from worker import card_presentation, note_document, review_cards
from worker.main import validate_document


class ReadingTest(unittest.TestCase):
    def test_index_first_core_hidden_review_still_available(self):
        store = SimpleNamespace(cloud_store=SimpleNamespace(note_document=note_document))
        block = dict(readingLayout=2, core='摘要', text='摘要\n\n## 结构\n- **成分：**甲\n- 特点\n\n## 过程\n1. 开始\n2. 结束',
                     terms=[dict(term='甲', meaning=''), dict(term='肌动蛋白', meaning='actin')],
                     confusion='易混判据', cues=['线索'], questions=[dict(q='问题', a='答案')])
        doc = card_presentation.rich_document(store, block, 'lesson')
        validate_document(doc)
        nodes = doc['content']
        self.assertEqual(card_presentation.text(nodes[0]), '专业名词')
        self.assertEqual(card_presentation.text(nodes[1]), '甲 ｜ 肌动蛋白（actin）')
        self.assertNotIn('摘要', card_presentation.text(doc))
        self.assertEqual([c['type'] for c in nodes[2:6]], ['heading','bulletList','heading','orderedList'])
        self.assertEqual(nodes[-1]['attrs']['title'], '复习材料')
        questions, cues, _ = review_cards._structured_fields({}, doc)
        self.assertEqual(questions, [('问题', '答案')])
        self.assertEqual(cues, ['线索'])
        self.assertNotIn('actin', review_cards._prose_text(doc))
