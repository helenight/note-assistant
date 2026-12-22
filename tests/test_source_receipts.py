import copy,json,tempfile,unittest
from pathlib import Path
from worker.main import Store

class SourceReceiptTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parents[1]/'.test-artifacts')
        root=Path(self.temp.name);self.s=Store(root/'library');c=self.s.create_course('复用测试');self.lesson=self.s.create_lesson(c['id'],'本课')
        file=root/'课堂.txt';file.write_text('老师讲授本课的机制与实验。',encoding='utf8');m=self.s.import_material(self.lesson['id'],file)['materials'][-1]
        for span in m['segments']:self.s.confirm_segment(span['id'],span['version'])
        self.plan=dict(workflow='grounded_cards_v2',policyVersion=3,groundingBatchSize=6,thinkingBudget=4096,batches=[dict(messages=[dict(role='user',content='同一请求')])],modelEvidence=[dict(id='L001',role='lecture',text='老师讲授本课的机制与实验。')],recording=[],aliases={},stageBudgets=[dict(output=n) for n in [12288,24576,32768]])
    def tearDown(self):self.s.db.close();self.temp.cleanup()
    def call(self,name,**p):return self.s.dispatch(name,p)
    def prepare(self,plan=None,model='fixture'):
        task=self.call('notes.request',lessonId=self.lesson['id']);snap=self.call('cloud.snapshot',action='notes',notesTaskId=task['id']);snap['notesPlan']=copy.deepcopy(plan or self.plan)
        job=self.call('cloud.quote',snapshot=snap,model=model,reserved=2);return task,job
    def receipt(self,task,number,value,finish='stop'):
        existing=self.call('notes.stage_read',taskId=task['id'],stage=number)
        if existing:
            choice=existing['response']['choices'][0];self.assertEqual(json.loads(choice['message']['content']),value);self.assertEqual(choice['finish_reason'],finish);return
        self.call('notes.stage_start',taskId=task['id'],stage=number)
        self.call('notes.stage_received',taskId=task['id'],stage=number,response=dict(usage=dict(prompt_tokens=10,completion_tokens=20),choices=[dict(finish_reason=finish,message=dict(content=json.dumps(value,ensure_ascii=False)))]))
    def old(self,broken=False):
        task,job=self.prepare();self.call('cloud.claim',id=job['id'])
        topic=dict(key='topic-01',title='本课机制',lectureSourceIds=['L001'],allowedDetails=['本课机制的完整解释。'])
        self.receipt(task,1,dict(topics=[topic]));self.receipt(task,2,dict(topics=[dict(key='topic-01',details=[])]),finish='length' if broken else 'stop')
        self.receipt(task,3,dict(blocks=[dict(text='旧笔记正文绝不能复用。')]))
        self.call('cloud.finish',id=job['id'],status='unknown',cost=None,error='网络中断',costUpperBound=1.2);self.call('notes.settle',taskId=task['id']);return task,job
    def test_prefix_reuses_source_responses_but_never_old_notes_or_unknown_charges(self):
        _,old=self.old();task,job=self.prepare()
        for stage in [1,2]:self.assertEqual(self.call('notes.stage_read',taskId=task['id'],stage=stage)['response']['_reusedFromJobId'],old['id'])
        self.assertIsNone(self.call('notes.stage_read',taskId=task['id'],stage=3));prior=self.call('cloud.job',id=old['id']);self.assertEqual(prior['status'],'unknown');self.assertIsNone(prior['cost']);self.assertEqual(prior['reserved'],1.2)
    def test_model_or_source_analysis_changes_prevent_reuse(self):
        for kind in ['model','recording','prompt','output','reference','processor']:
            with self.subTest(kind=kind):
                # A fresh store per variant keeps the immediately previous job clear.
                self.old();plan=copy.deepcopy(self.plan);model='fixture'
                if kind=='model':model='different'
                if kind=='recording':plan['recording']=[dict(id='W001',text='改变了的录音')]
                if kind=='prompt':plan['batches'][0]['messages'][0]['content']='不同请求'
                if kind=='output':plan['stageBudgets'][0]['output']=16384
                if kind=='reference':plan['modelEvidence'][0]['text']='资料正文已变化。'
                if kind=='processor':plan['sourceReceiptVersion']=2
                task,job=self.prepare(plan,model);self.assertIsNone(self.call('notes.stage_read',taskId=task['id'],stage=1));self.call('cloud.claim',id=job['id']);self.call('cloud.finish',id=job['id'],status='failed',cost=0,error='本地测试结束');self.call('notes.settle',taskId=task['id'])
    def test_intervening_review_does_not_hide_identical_original_source_receipts(self):
        _,old=self.old()
        task,job=self.prepare(dict(workflow='refine_groups',policyVersion=4))
        self.call('cloud.claim',id=job['id']);self.call('cloud.finish',id=job['id'],status='failed',cost=0,error='本地复核测试');self.call('notes.settle',taskId=task['id'])
        task,_=self.prepare()
        self.assertEqual(self.call('notes.stage_read',taskId=task['id'],stage=1)['response']['_reusedFromJobId'],old['id'])
        self.assertIsNone(self.call('notes.stage_read',taskId=task['id'],stage=3))

    def test_length_response_is_not_copied_as_completed_grounding(self):
        self.old(broken=True);task,_=self.prepare();self.assertIsNotNone(self.call('notes.stage_read',taskId=task['id'],stage=1));self.assertIsNone(self.call('notes.stage_read',taskId=task['id'],stage=2))

if __name__=='__main__':unittest.main()
