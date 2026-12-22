import unittest
import test_negative_signs as negative_fixture
from worker.main import Store


class CompletionModeTests(unittest.TestCase):
    def failed_review(self, fixture, *, hands_free=True):
        path=fixture.root/'课堂转写.txt';path.write_text('课堂原文保留 -70 mV，不凭空修改。',encoding='utf-8')
        material=fixture.s.import_material(fixture.lesson['id'],path)['materials'][-1]
        fixture.call('pipeline.enqueue',materialIds=[material['id']])
        snap=fixture.call('cloud.snapshot',action='proofread',materialId=material['id'],automatic=True,handsFree=hands_free)
        job=fixture.call('cloud.quote',snapshot=snap,reserved=.1,model='offline-fixture')
        fixture.call('cloud.claim',id=job['id'])
        fixture.call('pipeline.step',materialId=material['id'],state='proofreading',jobId=job['id'])
        fixture.call('cloud.finish',id=job['id'],status='failed',cost=.01,error='模型返回JSON字段格式不完整',usage=dict(prompt_tokens=10,batchesCompleted=1))
        return material,job

    def test_failed_received_review_continues_locally_and_retains_original_plus_warning(self):
        fixture=negative_fixture.NegativeSignTests();fixture.setUp()
        try:
            material,job=self.failed_review(fixture)
            fixture.call('pipeline.fallback_proofread',materialId=material['id'])
            self.assertEqual(fixture.call('pipeline.list')[0]['state'],'queued_organize')
            fixture.call('pipeline.organize_local',materialId=material['id'])
            self.assertEqual(fixture.call('pipeline.list')[0]['state'],'ready')
            self.assertEqual(fixture.s.exists('segments',material['segments'][0]['id'])['text'],material['segments'][0]['text'])
            self.assertTrue(fixture.call('proofread.list',materialId=material['id'])['warnings'])
            history=fixture.call('cloud.job',id=job['id']);self.assertEqual(history['status'],'failed');self.assertEqual(history['cost'],.01)
            self.assertEqual(len(fixture.call('cloud.list')),1)
        finally:fixture.tearDown()

    def test_local_recovery_refuses_stale_source_and_manual_mode(self):
        for hands_free in (True,False):
            fixture=negative_fixture.NegativeSignTests();fixture.setUp()
            try:
                material,_=self.failed_review(fixture,hands_free=hands_free)
                if hands_free:
                    span=material['segments'][0];fixture.s.save_segment(span['id'],'用户修改后的原文',span['version'])
                    with self.assertRaises(ValueError):fixture.call('pipeline.fallback_proofread',materialId=material['id'])
                else:self.assertFalse(fixture.call('pipeline.fallback_proofread',materialId=material['id']))
                self.assertEqual(fixture.call('pipeline.list')[0]['state'],'proofreading')
            finally:fixture.tearDown()

    def test_local_completion_replaces_a_failed_organize_pointer_but_keeps_history(self):
        fixture=negative_fixture.NegativeSignTests();fixture.setUp()
        try:
            material=fixture.proofread('神经调结','神经调节')
            snap=fixture.call('cloud.snapshot',action='organize',materialId=material['id'],automatic=True)
            job=fixture.call('cloud.quote',snapshot=snap,reserved=.1,model='fixture')
            fixture.call('cloud.claim',id=job['id'])
            fixture.call('pipeline.step',materialId=material['id'],state='organizing',jobId=job['id'])
            fixture.call('cloud.finish',id=job['id'],status='failed',error='fixture response failed',cost=0)
            fixture.call('pipeline.step',materialId=material['id'],state='failed',error='fixture response failed')
            fixture.call('pipeline.enqueue',materialIds=[material['id']],retry=True)
            fixture.call('pipeline.organize_local',materialId=material['id'])
            row=fixture.call('pipeline.list')[0]
            self.assertEqual(row['state'],'ready')
            self.assertIsNone(row['organize_job'],'本地就绪后仍指向失败分点任务，界面会误报已完成分点')
            self.assertEqual(fixture.call('cloud.job',id=job['id'])['status'],'failed')
            self.assertEqual(fixture.s.exists('segments',material['segments'][0]['id'])['text'],'神经调节')
            root=fixture.s.root;fixture.s.db.close();fixture.s=Store(root)
            self.assertIsNone(fixture.call('pipeline.list')[0]['organize_job'])
            self.assertEqual(fixture.call('cloud.job',id=job['id'])['status'],'failed')
        finally:fixture.tearDown()


if __name__=='__main__':unittest.main()
