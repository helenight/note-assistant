import unittest
from worker import cloud_store

KINDS = ('priority', 'termsEnZh', 'definitions', 'mcq', 'fill', 'judge', 'short', 'comparisons', 'cheatSheet')


def pack(**overrides):
    value = {kind: [] for kind in KINDS}
    value.update(overrides)
    return value


def valid_pack():
    return {
        'priority': [{'topic': '考点', 'lesson': '第一课', 'chapter': '第一章', 'stars': 3,
                      'types': ['名词解释', '简答题'], 'sourceIds': ['s1']}],
        'termsEnZh': [{'en': 'neuron', 'zh': '神经元', 'stars': 2, 'sourceIds': ['s1']}],
        'definitions': [{'term': '神经元', 'definition': '神经系统的结构单位', 'points': ['关键词'],
                         'function': '传导兴奋', 'stars': 3, 'sourceIds': ['s1']}],
        'mcq': [{'q': '题干', 'options': ['甲', '乙', '丙', '丁'], 'answer': 1, 'explanation': '解析',
                 'stars': 2, 'sourceIds': ['s1']}],
        'fill': [{'q': '甲____乙____', 'answers': ['一', '二'], 'explanation': '解析',
                  'stars': 2, 'sourceIds': ['s1']}],
        'judge': [{'q': '陈述', 'answer': True, 'why': '因为', 'stars': 1, 'sourceIds': ['s1']}],
        'short': [{'q': '简述', 'points': ['骨架'], 'answer': '参考答案', 'stars': 3, 'sourceIds': ['s1']}],
        'comparisons': [{'title': '对比', 'columns': ['维度', '甲', '乙'],
                         'rows': [['行1', 'a', 'b'], ['行2', 'c', 'd']], 'stars': 2, 'sourceIds': ['s1']}],
        'cheatSheet': [{'label': '数字', 'value': '内容', 'stars': 1, 'sourceIds': ['s1']}],
    }


class ReviewPackValidationTests(unittest.TestCase):
    def snap(self):
        return {'action': 'review_pack', 'evidence': [{'id': 's1'}], 'blocks': [{'id': 'b1', 'sourceIds': ['s1']}], 'lessons': [{'id': 'L1'}]}

    def test_valid_review_pack_passes(self):
        result = {'priority': [], 'termsEnZh': [], 'definitions': [], 'mcq': [], 'fill': [], 'judge': [], 'short': [], 'comparisons': [], 'cheatSheet': []}
        out = cloud_store.validate_result(self.snap(), result)
        self.assertEqual(out['mcq'], [])

    def test_mcq_with_five_options_is_rejected(self):
        result = {'priority': [], 'termsEnZh': [], 'definitions': [], 'mcq': [{'q': 'x', 'options': ['1','2','3','4','5'], 'answer': 0, 'explanation': '', 'stars': 3, 'sourceIds': ['s1']}], 'fill': [], 'judge': [], 'short': [], 'comparisons': [], 'cheatSheet': []}
        with self.assertRaises(ValueError):
            cloud_store.validate_result(self.snap(), result)

    def test_valid_populated_review_pack_passes(self):
        out = cloud_store.validate_result(self.snap(), valid_pack())
        self.assertEqual(out['mcq'][0]['answer'], 1)

    def test_missing_any_of_the_nine_arrays_is_rejected(self):
        for kind in KINDS:
            result = pack()
            result.pop(kind)
            with self.assertRaises(ValueError, msg=kind):
                cloud_store.validate_result(self.snap(), result)

    def test_item_with_unknown_source_id_is_rejected(self):
        result = pack(cheatSheet=[{'label': '结论', 'value': '内容', 'stars': 2, 'sourceIds': ['invented']}])
        with self.assertRaises(ValueError):
            cloud_store.validate_result(self.snap(), result)

    def test_fill_answer_count_mismatch_is_rejected(self):
        result = pack(fill=[{'q': '甲____乙____', 'answers': ['一'], 'explanation': '', 'stars': 2, 'sourceIds': ['s1']}])
        with self.assertRaises(ValueError):
            cloud_store.validate_result(self.snap(), result)

    def test_judge_non_boolean_answer_is_rejected(self):
        result = pack(judge=[{'q': '陈述', 'answer': 'true', 'why': '因为', 'stars': 2, 'sourceIds': ['s1']}])
        with self.assertRaises(ValueError):
            cloud_store.validate_result(self.snap(), result)

    def test_comparison_row_width_mismatch_is_rejected(self):
        result = pack(comparisons=[{'title': '对比', 'columns': ['维度', '甲', '乙'],
                                    'rows': [['行1', 'a'], ['行2', 'b', 'c']],
                                    'stars': 2, 'sourceIds': ['s1']}])
        with self.assertRaises(ValueError):
            cloud_store.validate_result(self.snap(), result)

    def test_stars_out_of_range_is_rejected(self):
        result = pack(priority=[{'topic': '考点', 'lesson': '第一课', 'chapter': '第一章',
                                 'types': ['简答'], 'stars': 4, 'sourceIds': ['s1']}])
        with self.assertRaises(ValueError):
            cloud_store.validate_result(self.snap(), result)


if __name__ == '__main__':
    unittest.main()
