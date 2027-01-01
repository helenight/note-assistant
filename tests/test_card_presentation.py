import json
import tempfile
import unittest
from pathlib import Path
from worker import card_presentation
from worker.main import Store


class CardPresentationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parents[1] / '.test-artifacts')
        self.store = Store(Path(self.temp.name) / 'library')

    def tearDown(self):
        self.store.db.close()
        self.temp.cleanup()

    def block(self):
        return {
            'title': '信号肽引导核糖体到内质网',
            'text': '核心结论。\n\n## 比较\n| 维度 | A | B |\n| --- | --- | --- |\n| 场所 | 质 | 核 |\n\n## 步骤\nA → B → C',
            'sections': [
                {'heading': '比较', 'kind': 'table', 'columns': ['维度', 'A', 'B'], 'rows': [['场所', '质', '核']]},
                {'heading': '步骤', 'kind': 'flow', 'items': ['A', 'B', 'C']},
            ],
            'terms': [{'term': 'SRP', 'meaning': '信号识别颗粒'}],
            'example': {'kind': '实验', 'text': '无细胞系统实验'},
            'confusion': '错误理解 → 正确理解 → 为什么',
            'cues': ['SRP 识别什么？'], 'questions': [{'q': 'SRP 做什么？', 'a': '识别信号肽'}],
            'links': [], 'doubts': [], 'evidenceQuotes': [], 'expandedDetails': '',
        }

    def test_editorial_notes_stay_out_of_reading_and_review(self):
        b = self.block()
        b.update(readingLayout=2, text='## 分布\n植物细胞中尚未发现（待确认：保留限定）。\n\n## 表格\n| 对象 | 作用 |\n| --- | --- |\n| 甲 | 阻抑聚合；课件正文称无影响，课堂称促进（待确认） |',
                 doubts=[dict(quote='尚未发现',reason='需保留限定')],
                 checks=[dict(kind='conflict',location='教材',lectureQuote='课堂',pageQuote='待确认')],
                 expandedDetails='## 名称核对\n待确认\n## 课堂原句\n适当条件下。',
                 questions=[dict(q='待确认',a='不可复习'),dict(q='作用？',a='阻抑聚合')])
        doc = card_presentation.rich_document(self.store,b,'lesson')
        result = json.dumps(doc,ensure_ascii=False)
        for marker in ('待确认','需保留限定','资料分歧','课件正文称','名称核对','不可复习'):
            self.assertNotIn(marker,result)
        for fact in ('尚未发现','阻抑聚合','适当条件下','作用？'):
            self.assertIn(fact,result)
        self.assertEqual(len(b['doubts']),1)
        self.assertEqual(len(b['checks']),1)

    def test_rich_document_contains_table_flow_and_direct_study_fields(self):
        doc = self.store.card_presentation.rich_document(self.store, self.block(), 'lesson')
        types = [node['type'] for node in doc['content']]
        self.assertIn('table', types)
        self.assertTrue(any(node.get('attrs', {}).get('field') == 'flow' for node in doc['content']))
        self.assertIn('noteCues', types)
        fields = [node.get('attrs', {}).get('field') for node in doc['content']]
        for field in ('terms', 'example', 'confusion'):
            self.assertIn(field, fields)

    def test_rich_document_does_not_fold_a_table_into_details(self):
        block = self.block()
        block['text'] = ('核心。\n\n## 比较\n| 维度 | A | B |\n| --- | --- | --- |\n| 场所 | 质 | 核 |\n\n'
                         + '\n\n'.join('## 小节\n' + ('内容。' * 200) for _ in range(4)))
        doc = self.store.card_presentation.rich_document(self.store, block, 'lesson')
        self.assertTrue(any(node['type'] == 'table' for node in doc['content']))
        self.assertFalse(any(node['type'] == 'noteDetails' and '展开完整解释' in node.get('attrs', {}).get('title', '') for node in doc['content']))

    def test_rich_document_renders_the_link_title_not_the_key(self):
        block = self.block()
        block['links'] = [{'to': 'n2', 'title': '叶绿体', 'type': '对比', 'reason': '与线粒体比较'}]
        doc = self.store.card_presentation.rich_document(self.store, block, 'lesson')
        links = [node for node in doc['content']
                 if node['type'] == 'bulletList' and (node.get('attrs') or {}).get('field') == 'links']
        self.assertEqual(len(links), 1)
        rendered = card_presentation.text(links[0])
        self.assertIn('叶绿体', rendered)
        self.assertNotIn('n2', rendered)

    def test_rich_document_does_not_resurrect_a_table_or_flow_absent_from_text(self):
        block = self.block()
        block['text'] = '核心。\n\n## 其他\n普通段落。'
        block['sections'] = [
            {'heading': '比较', 'kind': 'table', 'columns': ['维度', 'A', 'B'], 'rows': [['场所', '质', '核']]},
            {'heading': '步骤', 'kind': 'flow', 'items': ['A', 'B', 'C']},
        ]
        doc = self.store.card_presentation.rich_document(self.store, block, 'lesson')
        self.assertFalse(any(node['type'] == 'table' for node in doc['content']))
        self.assertFalse(any((node.get('attrs') or {}).get('field') == 'flow' for node in doc['content']))
        headings = [card_presentation.plain(node) for node in doc['content'] if node['type'] == 'heading']
        self.assertNotIn('比较', headings)
        self.assertNotIn('步骤', headings)

    def test_rich_document_keeps_a_formatted_markdown_table_once(self):
        block = self.block()
        block['text'] = '核心。\n\n## 比较\n| 维度 | 成分 |\n| --- | --- |\n| 场所 | CO_{2} |'
        block['sections'] = [{'heading': '比较', 'kind': 'table', 'columns': ['维度', '成分'], 'rows': [['场所', 'CO_{2}']]}]
        doc = self.store.card_presentation.rich_document(self.store, block, 'lesson')
        self.assertEqual(sum(1 for node in doc['content'] if node['type'] == 'table'), 1)
        headings = [card_presentation.text(node) for node in doc['content'] if node['type'] == 'heading']
        self.assertEqual(headings.count('比较'), 1)

    def test_rich_document_keeps_a_formatted_heading_table_once(self):
        block = self.block()
        block['text'] = '核心。\n\n## CO_{2} 比较\n| 维度 | 成分 |\n| --- | --- |\n| 场所 | 质 |'
        block['sections'] = [{'heading': 'CO_{2} 比较', 'kind': 'table', 'columns': ['维度', '成分'], 'rows': [['场所', '质']]}]
        doc = self.store.card_presentation.rich_document(self.store, block, 'lesson')
        self.assertEqual(sum(1 for node in doc['content'] if node['type'] == 'table'), 1)
        headings = [card_presentation.plain(node) for node in doc['content'] if node['type'] == 'heading']
        self.assertEqual(headings.count('CO2 比较'), 1)

    def test_split_existing_document_skips_rich_and_folds_legacy(self):
        block = self.block()
        block['text'] = '核心。\n\n## 步骤\nA → B → C\n\n## 小节\n' + ('内容。' * 400)
        rich = self.store.card_presentation.rich_document(self.store, block, 'lesson')
        self.assertIsNone(card_presentation._split_existing_document(rich))
        unmarked = dict(rich)
        unmarked.pop('attrs', None)
        self.assertIsNone(card_presentation._split_existing_document(unmarked))
        legacy = {'type': 'doc', 'content': [
            {'type': 'paragraph', 'content': [{'type': 'text', 'text': '核心。'}]},
            {'type': 'paragraph', 'content': [{'type': 'text', 'text': '内容。' * 400}]},
        ]}
        folded = card_presentation._split_existing_document(legacy)
        self.assertIsNotNone(folded)
        self.assertTrue(any(node['type'] == 'noteDetails' for node in folded['content']))

    def test_compact_lesson_leaves_a_long_rich_card_unchanged(self):
        course = self.store.create_course('迁移')
        lesson = self.store.create_lesson(course['id'], '课次')
        block = self.store.add_block(lesson['id'])['blocks'][-1]
        source = self.block()
        source['text'] = '核心。\n\n## 步骤\nA → B → C\n\n## 小节\n' + ('内容。' * 400)
        doc = self.store.card_presentation.rich_document(self.store, source, lesson['id'])
        with self.store.db:
            self.store.db.execute('UPDATE blocks SET content=? WHERE id=?', (json.dumps(doc, ensure_ascii=False), block['id']))
        self.assertEqual(card_presentation.compact_lesson(self.store, lesson['id']), 0)
        stored = self.store.db.execute('SELECT content FROM blocks WHERE id=?', (block['id'],)).fetchone()['content']
        self.assertEqual(json.loads(stored), doc)

    def test_rich_document_appends_visual_details(self):
        block = self.block()
        block['text'] = '正文'
        block['verifiedVisualFields'] = [
            {'text': '新细节', 'sourceLocation': '图1'},
            {'text': '另一个细节', 'sourceLocation': '图1'},
            {'text': '正文', 'sourceLocation': '图1'},
            {'text': 9, 'sourceLocation': '图2'},
        ]
        doc = self.store.card_presentation.rich_document(self.store, block, 'lesson')
        details = [n for n in doc['content'] if n['type'] == 'noteDetails' and '原始识别细节' in (n.get('attrs') or {}).get('title', '')]
        self.assertEqual([n['attrs']['title'] for n in details], ['图1 · 原始识别细节'])
        self.assertEqual(card_presentation.text(details[0]), '新细节另一个细节')

    def test_layout_skip_uses_root_rich_marker_not_table_shape(self):
        legacy = {'type': 'doc', 'content': [{'type': 'table', 'content': [{'type': 'tableRow', 'content': [{'type': 'tableHeader', 'content': [{'type': 'paragraph', 'content': [{'type': 'text', 'text': '列'}]}]}]}]}]}
        self.assertFalse(card_presentation._has_rich_marker(legacy))
        self.assertTrue(card_presentation._is_rich_document(legacy))
        rich = self.store.card_presentation.rich_document(self.store, self.block(), 'lesson')
        self.assertTrue(card_presentation._has_rich_marker(rich))

    def test_apply_layout_rewrites_a_legacy_card_with_a_table(self):
        course = self.store.create_course('布局')
        lesson = self.store.create_lesson(course['id'], '课次')
        block = self.store.add_block(lesson['id'])['blocks'][-1]
        legacy = {'type': 'doc', 'content': [
            {'type': 'paragraph', 'content': [{'type': 'text', 'text': '正文'}]},
            {'type': 'table', 'content': [{'type': 'tableRow', 'content': [{'type': 'tableHeader', 'content': [{'type': 'paragraph', 'content': [{'type': 'text', 'text': '列'}]}]}]}]}]}
        result = {'blocks': [{'key': 'unit-1', 'verifiedVisualFields': [{'text': '新细节', 'sourceLocation': '图1'}]}]}
        with self.store.db:
            self.store.db.execute('UPDATE blocks SET title=?,kind=?,content=? WHERE id=?', ('旧表卡', '概念', json.dumps(legacy, ensure_ascii=False), block['id']))
            row = self.store.exists('blocks', block['id'])
            self.store.db.execute('INSERT INTO generated_units VALUES(?,?,?,?)', (lesson['id'], 'unit-1', block['id'], self.store.unit_cards.signature(row)))
            self.store.db.execute("INSERT INTO cloud_jobs(id,action,target,status,month,reserved,model,snapshot,result,adopted,created) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                ('job-layout', 'notes', lesson['id'], 'completed', '2026-11', 0, 'm', json.dumps({'evidence': []}), json.dumps(result, ensure_ascii=False), 1, '2026-11-09'))
        report = self.store.card_presentation.apply_layout(self.store, lesson['id'])
        stored = json.loads(self.store.db.execute('SELECT content FROM blocks WHERE id=?', (block['id'],)).fetchone()['content'])
        titles = [(n.get('attrs') or {}).get('title') for n in stored['content'] if n['type'] == 'noteDetails']
        self.assertIn('图1 · 原始识别细节', titles)
        self.assertEqual(report['report']['changedCards'], 1)
