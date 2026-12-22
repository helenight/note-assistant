import json
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

from worker.main import Store


class CardLengthMigrationTests(unittest.TestCase):
    def setUp(self):
        parent = Path(__file__).resolve().parents[1] / '.test-artifacts'
        self.temp = tempfile.TemporaryDirectory(dir=parent)
        self.store = Store(Path(self.temp.name) / 'library')
        course = self.store.create_course('长度迁移')
        self.lesson = self.store.create_lesson(course['id'], '长卡')

    def tearDown(self):
        self.store.db.close()
        self.temp.cleanup()

    def test_existing_long_card_is_split_locally_without_losing_text(self):
        long_text = '步骤内容。' * 240
        doc = {'type': 'doc', 'content': [
            {'type': 'paragraph', 'content': [{'type': 'text', 'text': '核心结论。'}]},
            {'type': 'heading', 'attrs': {'level': 2}, 'content': [{'type': 'text', 'text': '机制'}]},
            {'type': 'paragraph', 'content': [{'type': 'text', 'text': long_text}]},
            {'type': 'paragraph', 'content': [{'type': 'text', 'text': '最后一个例子。'}]},
        ]}
        with self.store.db:
            self.store.db.execute('INSERT INTO blocks VALUES(?,?,?,?,?,?,?,1,0,?)', (
                'a' * 32, self.lesson['id'], '长卡', '机制', json.dumps(doc, ensure_ascii=False), '[]', 0,
                datetime.now(timezone.utc).isoformat(),
            ))
        changed = self.store.card_presentation.compact_lesson(self.store, self.lesson['id'], 700)
        self.assertEqual(changed, 1)
        row = self.store.db.execute('SELECT content FROM blocks WHERE id=?', ('a' * 32,)).fetchone()
        content = json.loads(row['content'])
        self.assertEqual(content['content'][0]['type'], 'paragraph')
        self.assertTrue(any(node['type'] == 'noteDetails' for node in content['content']))
        body = ''.join(
            node.get('text', '') + ''.join(child.get('text', '') for child in node.get('content', []))
            for node in content['content'] if node['type'] != 'noteDetails'
        )
        self.assertLessEqual(len(''.join(body.split())), 700)
        def text(node):
            return str(node.get('text', '')) + ''.join(text(child) for child in node.get('content', []))
        details = ''.join(text(node) for node in content['content'] if node['type'] == 'noteDetails')
        self.assertIn('步骤内容', details)
        self.assertIn('最后一个例子', details)


class ExpandedDetailsRenderingTests(unittest.TestCase):
    def setUp(self):
        parent = Path(__file__).resolve().parents[1] / '.test-artifacts'
        self.temp = tempfile.TemporaryDirectory(dir=parent)
        self.store = Store(Path(self.temp.name) / 'library')
        course = self.store.create_course('正文折叠')
        self.lesson = self.store.create_lesson(course['id'], '渲染')

    def tearDown(self):
        self.store.db.close()
        self.temp.cleanup()

    def test_expanded_details_are_rendered_as_one_collapsible_section(self):
        block = dict(title='机制', kind='机制', text='核心结论。\n\n## 机制\n正文。',
                     expandedDetails='## 例子\n这里是完整例子。', sourceIds=[], verifiedVisualFields=[])
        doc = self.store.card_presentation.document(self.store, block, self.lesson['id'], enabled=True)
        details = [node for node in doc['content'] if node['type'] == 'noteDetails']
        self.assertEqual(len(details), 1)
        self.assertEqual(details[0]['attrs']['title'], '展开完整解释、步骤与例子')

    def test_study_details_keep_their_headings_and_comparison_table(self):
        block = dict(title='线粒体蛋白输入', kind='机制', text='核心结论。\n\n## 机制\n正文。',
                     expandedDetails='### 关键术语\n\nTOM20 是外膜受体。\n\n## 横向对比\n\n|对象|TOM20|TOM40|\n|---|---|---|\n|位置|外膜|外膜通道|\n|作用|识别|转运|',
                     sourceIds=[], verifiedVisualFields=[])
        doc = self.store.card_presentation.document(self.store, block, self.lesson['id'], enabled=True)
        details = [node for node in doc['content'] if node['type'] == 'noteDetails']
        self.assertEqual(len(details), 1)
        inner = details[0]['content']
        self.assertTrue(any(node['type'] == 'heading' for node in inner))
        self.assertTrue(any(node['type'] == 'table' for node in inner))
        self.assertIn('横向对比', ''.join(
            child.get('text', '') for node in inner if node['type'] == 'heading'
            for child in node.get('content', [])))


if __name__ == '__main__':
    unittest.main()
