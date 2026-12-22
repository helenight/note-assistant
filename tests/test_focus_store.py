import json
import tempfile
import unittest
from pathlib import Path
from worker import focus_store
from worker.main import Store, text_document


def ai_text(node):
    if node.get('type') == 'text' and any(mark.get('type') == 'aiHighlight' for mark in node.get('marks', [])):
        return node.get('text', '')
    return ''.join(ai_text(child) for child in node.get('content', []))


def yellow_text(node):
    if node.get('type') == 'text' and any(mark.get('type') == 'highlight' for mark in node.get('marks', [])):
        return node.get('text', '')
    return ''.join(yellow_text(child) for child in node.get('content', []))


def plain(node):
    if node.get('type') == 'text':
        return node.get('text', '')
    return ''.join(plain(child) for child in node.get('content', []))


def paragraph(*texts):
    return {'type': 'doc', 'content': [{'type': 'paragraph', 'content': [
        {'type': 'text', 'text': text} if isinstance(text, str) else text for text in texts]}]}


class FocusStoreTests(unittest.TestCase):
    def setUp(self):
        base = Path(__file__).resolve().parents[1] / '.test-artifacts'
        base.mkdir(exist_ok=True)
        self.tmp = tempfile.TemporaryDirectory(dir=base)
        self.root = Path(self.tmp.name)
        self.s = Store(self.root / 'library')
        self.course = self.s.create_course('动物生理学')
        self.lesson = self.s.create_lesson(self.course['id'], '第一课', '第一章')
        file = self.root / '课堂.txt'
        file.write_text('老师说：这是重点，反复强调。', encoding='utf-8')
        self.segment = self.s.import_material(self.lesson['id'], file)['materials'][0]['segments'][0]
        self.s.confirm_segment(self.segment['id'], 1)
        self.block = self.s.add_block(self.lesson['id'])['blocks'][0]
        self.s.save_block(self.block['id'], '神经调节', '概念',
                          text_document('神经调节通过刺激产生兴奋并传递信息。这是重点，请理解调节机制。'),
                          [self.segment['id']], 1)

    def tearDown(self):
        self.s.db.close()
        self.tmp.cleanup()

    def test_mark_quote_cross_nodes_preserves_marks_and_text(self):
        doc = paragraph({'type': 'text', 'text': '神经调节通过', 'marks': [{'type': 'bold'}]},
                        {'type': 'text', 'text': '刺激产生兴奋并传递信息'})
        marked = focus_store.mark_quote(doc, '神经调节通过刺激产生兴奋')
        self.assertEqual(ai_text(marked), '神经调节通过刺激产生兴奋')
        self.assertEqual(plain(marked), plain(doc))
        first = marked['content'][0]['content'][0]
        self.assertIn({'type': 'bold'}, first['marks'])
        self.assertIn({'type': 'aiHighlight'}, first['marks'])

    def test_mark_quote_skips_yellow_and_missing_text(self):
        doc = paragraph({'type': 'text', 'text': '这是重点，请理解', 'marks': [{'type': 'highlight'}]})
        self.assertEqual(ai_text(focus_store.mark_quote(doc, '这是重点')), '')
        self.assertEqual(ai_text(focus_store.mark_quote(doc, '不存在的句子')), '')

    def test_render_strips_legacy_blue_before_injecting(self):
        doc = paragraph({'type': 'text', 'text': '旧蓝色', 'marks': [{'type': 'aiHighlight'}]},
                        {'type': 'text', 'text': '新句子'})
        rendered = focus_store.render(doc, ['新句子'])
        self.assertEqual(ai_text(rendered), '新句子')
        self.assertEqual(plain(rendered), '旧蓝色新句子')

    def test_replace_and_prune_follow_card_text(self):
        with self.s.db:
            focus_store.replace_for_lesson(self.s, self.lesson['id'], [
                {'blockId': self.block['id'], 'quote': '这是重点，请理解调节机制', 'title': '建议重点', 'focusIndex': 1},
                {'blockId': self.block['id'], 'quote': '整张卡片都不应被高亮' * 20, 'title': '无效', 'focusIndex': 1},
            ], 'job-1')
        self.assertEqual(focus_store.for_lesson(self.s, self.lesson['id'])[self.block['id']], ['这是重点，请理解调节机制'])
        self.s.save_block(self.block['id'], '神经调节', '概念', text_document('完全改写后的内容'), [self.segment['id']], 2)
        self.assertNotIn(self.block['id'], focus_store.for_lesson(self.s, self.lesson['id']))

    def _legacy_block(self, version=1, ai=True, marker=True):
        block_id = 'legacy-focus-' + str(version) + '-' + str(ai)
        text = {'type': 'text', 'text': '旧版自动重点内容'}
        if ai: text['marks'] = [{'type': 'aiHighlight'}]
        content = {'type': 'doc', 'content': [{'type': 'paragraph', 'content': [text]}]}
        with self.s.db:
            self.s.db.execute('INSERT OR REPLACE INTO blocks VALUES(?,?,?,?,?,?,?,?,?,?)',
                              (block_id, self.lesson['id'], '旧重点', '概念', json.dumps(content, ensure_ascii=False),
                               json.dumps([{'segmentId': self.segment['id'], 'version': 1}]), 9, version, 0,
                               '2026-01-01T00:00:00+00:00'))
            if marker:
                self.s.db.execute('INSERT OR REPLACE INTO block_flags VALUES(?,?,?,?)',
                                  (block_id, 2, '老师原话：这是重点\n判断理由：旧版自动重点', '2026-01-01T00:00:00+00:00'))
        return block_id

    def test_migration_retires_only_old_focus_cards(self):
        legacy = self._legacy_block()
        keep = self._legacy_block(version=2)
        with self.s.db:
            self.s.db.execute('DELETE FROM settings WHERE key=?', (focus_store.FOCUS_REWORK_MARKER,))
        focus_store.migrate(self.s, lesson_id=self.lesson['id'])
        blocks = {block['id'] for block in self.s.lesson(self.lesson['id'])['blocks']}
        self.assertNotIn(legacy, blocks)
        self.assertIn(keep, blocks)
        self.assertEqual(self.s.flag_for(legacy), None)
        self.assertEqual(self.s.flag_for(keep), None)
        trash = self.s.rows('SELECT * FROM trash_items WHERE title LIKE ?', ('旧版自动重点卡片%',))
        self.assertEqual(len(trash), 1)
        self.assertIsNotNone(focus_store._setting(self.s, focus_store.FOCUS_REWORK_MARKER))
        self.s.features_store.restore_trash(self.s, trash[0]['id'])
        restored = self.s.lesson(self.lesson['id'])['blocks']
        self.assertIn(legacy, {block['id'] for block in restored})
        restored_block = next(block for block in restored if block['id'] == legacy)
        self.assertEqual(ai_text(restored_block['content']), '')
        self.assertEqual(restored_block['important'], 0)

    def test_automatic_flags_are_not_personal_content(self):
        block_id = self._legacy_block()
        self.assertFalse(self.s.card_store.has_personal_content(self.s, block_id))
        with self.s.db:
            self.s.db.execute('INSERT OR REPLACE INTO block_flags VALUES(?,?,?,?)',
                              (block_id, 1, '', '2026-01-01T00:00:00+00:00'))
        self.assertTrue(self.s.card_store.has_personal_content(self.s, block_id))

    def test_generated_signature_ignores_blue_but_not_yellow(self):
        doc = paragraph('神经调节')
        base = {'title': '神经调节', 'kind': '概念', 'content': doc}
        blue = paragraph({'type': 'text', 'text': '神经调节', 'marks': [{'type': 'aiHighlight'}]})
        yellow = paragraph({'type': 'text', 'text': '神经调节', 'marks': [{'type': 'highlight'}]})
        self.assertEqual(self.s.generated_blocks.signature(base),
                         self.s.generated_blocks.signature({**base, 'content': blue}))
        self.assertNotEqual(self.s.generated_blocks.signature(base),
                            self.s.generated_blocks.signature({**base, 'content': yellow}))
