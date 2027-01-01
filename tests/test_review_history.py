import sqlite3
import tempfile
import unittest
from pathlib import Path

from scripts.review_history import possible,read_only,term_coverage
from scripts.score_blind_review import can_reconstruct, all_edits


def span(text,*changes):
    return dict(text=text,edits=[dict(start=a,end=b,before=text[a:b],after=new)
                                 for a,b,new in changes])


class ReviewHistoryTests(unittest.TestCase):
    def test_blind_union_does_not_combine_overlapping_alternatives(self):
        s=span('甲乙丙丁',(0,2,'新'),(1,3,'对'),(3,4,'末'))
        self.assertTrue(can_reconstruct(s['text'],'甲对末',s['edits']))
        self.assertTrue(can_reconstruct(s['text'],'新丙末',s['edits']))
        self.assertFalse(can_reconstruct(s['text'],'新对末',s['edits']))
        with self.assertRaises(ValueError):all_edits(s['text'],s['edits'])
        with self.assertRaises(ValueError):can_reconstruct('错误底稿','新丙末',s['edits'])

    def test_unselected_edit_is_not_an_automatic_hit(self):
        s=span('甲乙',(1,2,'丙'))
        self.assertTrue(can_reconstruct('甲乙','甲乙',s['edits']))
        self.assertEqual(all_edits('甲乙',s['edits']),'甲丙')

    def test_exact_paths_require_the_right_occurrence_and_unchanged_gaps(self):
        s=span('😀甲和甲',(1,2,'乙'),(3,4,'乙'))
        self.assertEqual(possible(s,'😀甲和乙'),[{'keep'},{'accept'}])
        self.assertIsNone(possible(s,'😀甲与乙'))
        self.assertEqual(possible(span('句子'),'句子'),[])
        self.assertIsNone(possible(span('句子'),'句子。'))

    def test_ambiguous_deletion_does_not_train_a_false_label(self):
        s=span('甲甲',(0,1,''),(1,2,''))
        self.assertEqual(possible(s,'甲'),[{'keep','accept'},{'keep','accept'}])

    def test_hint_is_optional_not_automatic(self):
        s=span('总和',(0,2,'总和'))
        s['edits'][0]['suggestedAfter']='种核'
        self.assertIsNone(possible(s,'种核'))
        self.assertEqual(possible(s,'种核',True),[{'hint'}])

    def test_coverage_requires_a_new_full_word_not_a_preexisting_one(self):
        s=span('肌动蛋白和机动蛋白',(5,7,'肌动'))
        self.assertEqual(term_coverage([s],'机动蛋白','肌动蛋白'),(1,1))
        s['edits'][0]['after']=''
        self.assertEqual(term_coverage([s],'机动蛋白','肌动蛋白'),(0,1))
        s=span('interacting, Acting, acting',(13,19,'actin'))
        self.assertEqual(term_coverage([s],'acting','actin'),(1,2))

    def test_source_connection_cannot_write(self):
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/'test.sqlite3'
            sqlite3.connect(path).close()
            with read_only(path) as db,self.assertRaises(sqlite3.OperationalError):
                db.execute('CREATE TABLE forbidden(id)')
