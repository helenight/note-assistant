import json, tempfile, unittest
from pathlib import Path
from worker.main import Store
from worker.cloud_store import local_billing, month_key

class BillingLocalTests(unittest.TestCase):
    def setUp(self):
        base=Path(__file__).resolve().parents[1]/'.test-artifacts';base.mkdir(exist_ok=True)
        self.tmp=tempfile.TemporaryDirectory(dir=base);self.root=Path(self.tmp.name);self.store=Store(self.root/'library')
        course=self.store.create_course('细胞生物学');self.lesson=self.store.create_lesson(course['id'],'呼吸')
    def tearDown(self):self.store.db.close();self.tmp.cleanup()
    def add(self,key,cost,usage):
        self.store.db.execute('''INSERT INTO cloud_jobs(id,action,target,status,month,reserved,cost,model,snapshot,created,usage) VALUES(?,?,?,?,?,?,?,?,?,?,?)''',
            (key,'image',self.lesson['id'],'completed' if cost is not None else 'unknown',month_key(),0,cost,'deepseek-v4.1-flash-1017','{}','2026-11-03T00:00:00Z',json.dumps(usage)))
        self.store.db.commit()
    def test_unknown_image_job_is_estimated_and_grouped_by_lesson(self):
        self.add('known',1.0,{})
        self.add('partial',None,{'prompt_tokens':1000,'completion_tokens':2000})
        result=local_billing(self.store)
        self.assertAlmostEqual(result['total'],1.018,places=6)
        self.assertEqual(result['lessons'][0]['title'],'呼吸')
        self.assertEqual(result['lessons'][0]['jobs'],2)
