"""Regression tests for sign loss through the actual automatic review queue."""
import tempfile
import unittest
from pathlib import Path
from worker.main import Store


class NegativeSignTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parents[1]/'.test-artifacts')
        self.root=Path(self.tmp.name);self.s=Store(self.root/'library')
        course=self.s.create_course('负号保护验证');self.lesson=self.s.create_lesson(course['id'],'一课')

    def tearDown(self):
        self.s.db.close();self.tmp.cleanup()

    def call(self,method,**p):return self.s.dispatch(method,p)

    def proofread(self,before,after,kind='文字',hands_free=True,refs=None):
        path=self.root/'课堂转写.txt';path.write_text(before,encoding='utf8')
        material=self.s.import_material(self.lesson['id'],path)['materials'][-1];span=material['segments'][0]
        self.call('pipeline.enqueue',materialIds=[material['id']])
        snap=self.call('cloud.snapshot',action='proofread',materialId=material['id'],automatic=True,handsFree=hands_free)
        quote=self.call('cloud.quote',snapshot=snap,reserved=.1,model='fixture');self.call('cloud.claim',id=quote['id'])
        edit=dict(start=0,end=len(before),before=before,after=after,kind=kind,confidence='较确定',reason='模型误称是普通文字排版修复',sourceIds=refs or [])
        job=self.call('cloud.finish',id=quote['id'],result={'segments':[dict(segmentId=span['id'],edits=[edit])]},cost=.01)
        self.assertEqual(job['status'],'completed',job.get('error'))
        self.call('pipeline.step',materialId=material['id'],state='proofreading',jobId=quote['id'])
        self.call('pipeline.finish_proofread',materialId=material['id'])
        return material

    def test_negative_voltage_is_retained_and_automatic_processing_continues(self):
        material=self.proofread('-70 mV','70 mV')
        span=self.s.exists('segments',material['segments'][0]['id'])
        self.assertTrue(span['text'].startswith('-70 mV'),'An AI word correction must not delete the minus sign')
        self.assertEqual(span['text'].count('70 mV'),1,'The rejected positive value must not be copied into note evidence')
        self.assertEqual(self.call('pipeline.list')[0]['applied'],0)
        review=self.call('proofread.list',materialId=material['id']);edit=review['segments'][0]['edits'][0]
        self.assertEqual(edit['state'],'flagged');self.assertEqual(edit['suggestedAfter'],'70 mV')
        self.assertIn('正负号变化',edit['reason'])
        self.call('pipeline.organize_local',materialId=material['id'])
        self.assertEqual(self.call('pipeline.list')[0]['state'],'ready')
        self.assertTrue(self.s.exists('segments',span['id'])['text'].startswith('-70 mV'))

    def test_word_and_term_labels_cannot_bypass_sign_protection(self):
        module=self.s.pipeline_store
        ref=dict(id='r',text='70 mV',reviewed=True,kind='pdf')
        for kind in ['文字','标点','术语','符号公式']:
            with self.subTest(kind=kind):
                edit=dict(before='-70 mV',after='70 mV',kind=kind,confidence='较确定',sourceIds=['r'])
                self.assertFalse(module.automatic_edit(edit,[ref]))

    def test_unary_subtraction_exponents_charges_and_ranges_keep_their_minus(self):
        module=self.s.pipeline_store
        for before,after in [('x=-y','x=y'),('a-b','ab'),('1e-3','1e3'),('10^-3','10^3'),('Cl-','Cl'),('-70--50','70-50'),('x=-y','x=+y'),('70','-70')]:
            with self.subTest(before=before,after=after):
                self.assertFalse(module.automatic_edit(dict(before=before,after=after,kind='文字',confidence='较确定',sourceIds=[]),[]))

    def test_minus_cannot_move_between_an_exponent_and_subtraction_or_other_variables(self):
        for before,after in [('10^-3','10-3'),('-ab','a-b'),('-ab','-ac'),('a-b','b-a'),('Cl⁻','Cl₋')]:
            with self.subTest(before=before,after=after):
                self.assertFalse(self.s.pipeline_store.automatic_edit(dict(before=before,after=after,kind='文字',confidence='较确定',sourceIds=[]),[]))

    def test_a_negative_exponent_cannot_be_reinterpreted_as_subtraction_in_the_real_queue(self):
        material=self.proofread('10^-3','10-3')
        text=self.s.exists('segments',material['segments'][0]['id'])['text']
        self.assertTrue(text.startswith('10^-3'))
        self.assertNotIn('10-3',text)
        edit=self.call('proofread.list',materialId=material['id'])['segments'][0]['edits'][0]
        self.assertEqual(edit['state'],'flagged');self.assertEqual(edit['suggestedAfter'],'10-3')
        self.call('pipeline.organize_local',materialId=material['id'])
        self.assertEqual(self.call('pipeline.list')[0]['state'],'ready')

    def test_unicode_minus_variants_are_also_preserved(self):
        for sign in ['-','−','–','－','﹣','⁻','₋']:
            with self.subTest(sign=sign):
                edit=dict(before=sign+'70',after='70',kind='文字',confidence='较确定',sourceIds=[])
                self.assertFalse(self.s.pipeline_store.automatic_edit(edit,[]))

    def test_safe_formatting_and_normal_typo_correction_still_apply(self):
        for before,after,kind in [('-70','$-70$','符号公式'),('E=-70','$E=-70$','符号公式'),('Ca2+','$\\mathrm{Ca}^{2+}$','符号公式'),('神经调结','神经调节','文字'),('膜电味为-70 mV','膜电位为-70 mV','文字')]:
            with self.subTest(before=before):
                self.assertTrue(self.s.pipeline_store.automatic_edit(dict(before=before,after=after,kind=kind,confidence='较确定',sourceIds=[]),[]))

    def test_manual_review_mode_retains_original_until_an_explicit_decision(self):
        material=self.proofread('-70 mV','70 mV',hands_free=False)
        span=self.s.exists('segments',material['segments'][0]['id'])
        self.assertEqual(span['text'],'-70 mV')
        self.assertEqual(self.call('pipeline.list')[0]['state'],'awaiting_review')
        self.assertEqual(self.call('proofread.list',materialId=material['id'])['segments'][0]['edits'][0]['state'],'pending')

    def test_automatic_organization_cannot_introduce_an_extra_negative_value(self):
        # The original is still a subsequence, so the numeric/sign guard is the
        # only protection against inserted math that changes the same minus.
        for before,after in [('膜电位为70 mV。','膜电位为-70 mV。'),('-ab','a-ab')]:
            with self.subTest(before=before):
                snap={'materialSegments':[dict(id='s',text=before)]}
                with self.assertRaisesRegex(ValueError,'数值或符号'):
                    self.s.pipeline_store.validate_organization(snap,dict(segmentId='s',text=after))
        snap={'materialSegments':[dict(id='s',text='-70 mV。')]}
        self.s.pipeline_store.validate_organization(snap,dict(segmentId='s',text='膜电位\n• -70 mV。'))

    def test_protected_value_survives_a_library_restart(self):
        material=self.proofread('-70 mV','70 mV');key=material['segments'][0]['id']
        self.call('pipeline.organize_local',materialId=material['id'])
        self.s.db.close();self.s=Store(self.root/'library')
        self.assertTrue(self.s.exists('segments',key)['text'].startswith('-70 mV'))
        edit=self.call('proofread.list',materialId=material['id'])['segments'][0]['edits'][0]
        self.assertEqual(edit['suggestedAfter'],'70 mV');self.assertEqual(edit['state'],'flagged')


if __name__=='__main__':unittest.main()
