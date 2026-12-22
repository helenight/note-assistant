import importlib.util
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / 'scripts' / 'build-index-terms.py'


def load():
    spec = importlib.util.spec_from_file_location('index_terms', SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class IndexTermTests(unittest.TestCase):
    def setUp(self):
        self.module = load()

    def test_splits_chinese_and_english_halves(self):
        parsed = self.module.split_entry('静息电位 resting potential 30')
        self.assertEqual(parsed['zh'], '静息电位')
        self.assertEqual(parsed['term'], 'resting potential')
        self.assertEqual(parsed['pages'], [30])

    def test_keeps_latin_prefix_inside_the_chinese_term(self):
        parsed = self.module.split_entry('G 蛋白 G protein 25')
        self.assertEqual(parsed['zh'], 'G 蛋白')
        self.assertEqual(parsed['term'], 'G protein')

    def test_joins_wrapped_pages_and_drops_group_letter(self):
        pages = [(1, ['A 阿尔茨海默病 Alzheimer’s disease, AD 299',
                      'B 巴宾斯基征 Babinski sign 321'])]
        entries = [self.module.split_entry(raw) for raw, _ in self.module.entries_from(pages)]
        self.assertEqual([entry['zh'] for entry in entries], ['阿尔茨海默病', '巴宾斯基征'])
        self.assertEqual(entries[0]['pages'], [299])

    def test_wrapped_english_line_is_joined_before_splitting(self):
        pages = [(1, ['环磷酸腺苷 cyclic adenosine monophosphate,', 'cAMP 25'])]
        entries = [self.module.split_entry(raw) for raw, _ in self.module.entries_from(pages)]
        self.assertEqual(entries[0]['zh'], '环磷酸腺苷')
        self.assertEqual(entries[0]['term'], 'cyclic adenosine monophosphate, cAMP')
        self.assertEqual(entries[0]['pages'], [25])

    def test_spread_header_is_not_a_term(self):
        pages = [(1, ['412 413', '白三烯 leukotriene 382'])]
        entries = [self.module.split_entry(raw) for raw, _ in self.module.entries_from(pages)]
        self.assertEqual(len(entries), 1)
        self.assertEqual(entries[0]['term'], 'leukotriene')

    def test_english_only_headword_does_not_leak_into_the_next_entry(self):
        pages = [(1, ['glial cell 283', 'G 蛋白 G protein 25'])]
        entries = [self.module.split_entry(raw) for raw, _ in self.module.entries_from(pages)]
        self.assertEqual([entry['zh'] for entry in entries], ['', 'G 蛋白'])
        self.assertEqual(entries[0]['term'], 'glial cell')

    def test_lone_capital_stays_with_the_chinese_half(self):
        parsed = self.module.split_entry('肌钙蛋白 C troponin C, TnC 47')
        self.assertEqual(parsed['zh'], '肌钙蛋白 C')
        self.assertEqual(parsed['term'], 'troponin C, TnC')


if __name__ == '__main__':
    unittest.main()
