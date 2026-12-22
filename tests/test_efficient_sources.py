import json
import unittest
from tests import test_proofread as fixture
from worker.note_finalizer import summary_paragraph


class EfficientSourceTests(unittest.TestCase):
    setUp=fixture.ProofreadTests.setUp
    tearDown=fixture.ProofreadTests.tearDown
    call=fixture.ProofreadTests.call
    import_text=fixture.ProofreadTests.import_text
    current=fixture.ProofreadTests.current
    create=fixture.ProofreadTests.create
    edits=fixture.ProofreadTests.edits
    adopted=fixture.ProofreadTests.adopted
    decide=fixture.ProofreadTests.decide
    def test_flag_metadata_never_enters_new_source_text(self):
        review=self.adopted()
        uncertain=next(e for s in review['segments'] for e in s['edits'] if e['kind']=='待确认')
        review=self.decide(review,[dict(editId=uncertain['id'],decision='flag')])
        self.assertNotIn('[待确认：',self.current()['segments'][1]['text'])
        self.assertTrue(any(e['state']=='flagged' for s in review['segments'] for e in s['edits']))

    def test_identical_reimport_reuses_material_and_retains_corrected_text(self):
        existing=self.material
        again=self.store.import_material(self.lesson['id'],self.root/'转写.txt')
        self.assertEqual(again['importedIds'],[]);self.assertEqual(again['reusedIds'],[existing['id']])
        self.assertEqual(len(again['materials']),1)

    def test_summary_keeps_prose_after_markdown_heading_and_excludes_inline_doubt(self):
        text='### 机制\n这是已有证据的完整课堂解释。\n\n### 细节\n'+'另一段课堂细节。'*50
        summary=summary_paragraph(dict(title='机制',text=text))
        self.assertIn('已有证据',summary);self.assertLess(len(summary),350);self.assertNotIn('###',summary)
        summary=summary_paragraph(dict(title='机制',text='### 疑点\n原文待确认：该专业属性仍存疑。\n\n### 已知\n其余课堂结论可以确认。'))
        self.assertNotIn('专业属性',summary);self.assertIn('其余课堂',summary)

    def test_legacy_machine_flags_are_removed_only_from_proven_history(self):
        review=self.adopted();issue=next(e for s in review['segments'] for e in s['edits'] if e['kind']=='待确认')
        review=self.decide(review,[dict(editId=issue['id'],decision='flag')])
        span=next(s for s in review['segments'] if any(e['id']==issue['id'] for e in s['edits']))
        legacy=self.store.review_store.rendered(span['baseText'],span['edits'],include_flags=True)
        with self.store.db:self.store.db.execute('UPDATE segments SET text=? WHERE id=?',(legacy,span['segmentId']))
        snap=self.call('cloud.snapshot',action='proofread',materialId=self.material['id'])
        self.assertNotIn('[待确认：',next(s for s in snap['materialSegments'] if s['id']==span['segmentId'])['text'])
        self.assertEqual(self.store.exists('segments',span['segmentId'])['text'],legacy)
        self.store.save_segment(span['segmentId'],legacy+'用户批注 [待确认：自有问题]',span['expectedVersion'])
        current=self.store.exists('segments',span['segmentId'])
        self.assertEqual(self.store.review_store.source_view(self.store,current),current['text'])
