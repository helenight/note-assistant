import unittest

from worker import syllabus


PAGES = [
    '第三章 循环生理\n第一节 心脏的泵血功能 77\n第一节 心脏的泵血功能\n一、心肌收缩的特性\n心肌收缩依赖钙离子。',
    '第一节 心脏的泵血功能 78\n（一）心动周期和心率\n心动周期是心脏一次收缩和舒张。',
    '第二节 心肌细胞的生物电现象 87\n第二节 心肌细胞的生物电现象\n一、心肌细胞的生物电现象\n动作电位分为五期。',
    '第二节 心肌细胞的生物电现象 89\n（一）工作细胞动作电位的形成机制\n钠通道开放形成去极化。',
]


class SyllabusParsingTests(unittest.TestCase):
    def test_running_headers_do_not_reset_the_current_section(self):
        found = syllabus.sections(PAGES)
        self.assertEqual([unit['title'] for unit in found], ['第一节 心脏的泵血功能', '第二节 心肌细胞的生物电现象'])
        self.assertIn('心动周期', found[0]['text'])

    def test_points_and_subsections_become_units_with_a_path(self):
        units = syllabus.parse(PAGES)
        titles = [unit['title'] for unit in units]
        self.assertIn('一、心肌收缩的特性 / （一）心动周期和心率', titles)
        self.assertNotIn('一、心肌收缩的特性', titles, 'a point with subsections gives way to them')
        self.assertIn('一、心肌细胞的生物电现象 / （一）工作细胞动作电位的形成机制', titles)

    def test_spans_are_assigned_in_reading_order(self):
        units = syllabus.sections(PAGES)
        spans = [
            {'text': '心肌收缩依赖钙离子，心动周期是收缩和舒张。'},
            {'text': '动作电位分为五期，钠通道开放形成去极化。'},
        ]
        titles = syllabus.align_span_titles(spans, units)
        self.assertEqual(titles, ['第一节 心脏的泵血功能', '第二节 心肌细胞的生物电现象'])

    def test_a_line_before_the_first_match_follows_the_first_unit(self):
        units = syllabus.sections(PAGES)
        spans = [{'text': '今天我们开始上课。'}, {'text': '心肌收缩依赖钙离子。'}]
        titles = syllabus.align_span_titles(spans, units)
        self.assertEqual(titles[0], titles[1])


if __name__ == '__main__':
    unittest.main()
