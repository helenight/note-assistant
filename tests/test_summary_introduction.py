import unittest
from worker.note_finalizer import summary_paragraph

class SummaryIntroductionTests(unittest.TestCase):
    def test_long_observation_list_does_not_become_one_giant_summary_sentence(self):
        lines=['- 观察%d：图中这一项具有独立的标签和数值，需要作为完整条目保留'%i for i in range(30)]
        lines[29]+='。'
        card=dict(title='图表',text='## 读图观察\n\n'+'\n'.join(lines)+'\n\n## 实验结论\n\n曲线最终趋于稳定，说明速率具有上限。')
        result=summary_paragraph(card)
        self.assertLess(len(result),600)
        self.assertIn('速率具有上限',result)
        self.assertIn('观察0',result)
        for part in result.split('\n\n'):self.assertIn(part,card['text'])

    def test_long_card_summary_covers_late_sections_without_changing_its_text(self):
        text='## 定义\n\n过程需要载体协助，不额外耗能。\n\n## 机制\n\n底物结合后构象改变，随后释放。\n\n## 方向\n\n方向取决于梯度，可以反向进行。\n\n## 实验\n\n本图显示速率随浓度升高趋于饱和。'
        card=dict(title='运输',text=text)
        result=summary_paragraph(card)
        for term in ('不额外耗能','构象改变','反向','饱和'):self.assertIn(term,result)
        for passage in result.split('\n\n'):self.assertIn(passage,text)
        self.assertEqual(card['text'],text)
    def test_colon_introduction_does_not_replace_actual_mechanism(self):
        text = '## 转运机制\n\n本转运蛋白的工作循环如下：\n\nATP结合使蛋白发生构象变化，随后释放底物。'
        result = summary_paragraph(dict(title='转运', text=text))
        self.assertEqual(result, 'ATP结合使蛋白发生构象变化，随后释放底物。')
        self.assertIn(result, text)
