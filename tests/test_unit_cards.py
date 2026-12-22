import json
import unittest
import test_notes_workflow as workflow

class UnitCardAdoptionTests(unittest.TestCase):
    def setUp(self):
        self.fixture=workflow.NotesWorkflowTests()
        self.fixture.setUp()
        self.s=self.fixture.store
        self.lesson=self.fixture.lesson
    def tearDown(self):self.fixture.tearDown()
    def call(self,method,**params):return self.s.dispatch(method,params)
    def generate(self,title='起始卡片',text='老师讲解细胞膜的结构和运输过程。'):
        task=self.call('notes.request',lessonId=self.lesson['id'])
        quote,snap=self.fixture.quote(task)
        sid=snap['evidence'][0]['id']
        result=dict(blocks=[dict(key='stable-one',title=title,kind='机制',text=text,sourceIds=[sid],relatedKeys=['stable-two']),
                            dict(key='stable-two',title='第二主题',kind='概念',text='本课讲解结构。',sourceIds=[sid],relatedKeys=[])],
                    summary=[dict(title='复习',text='本课讲解结构。',sourceIds=[sid])],quality=dict(workflow='evidence_cards_v4'))
        self.call('cloud.finish',id=quote['id'],result=result,cost=0)
        self.call('notes.settle',taskId=task['id'])
        return self.call('lesson.get',lessonId=self.lesson['id'])['blocks']
    def test_stable_identity_preserves_annotation_links_and_generation_time_on_noop(self):
        first=self.generate();one,two=first
        self.call('card.annotation_add',blockId=one['id'],text='我的批注')
        self.call('card.link_add',blockId=one['id'],targetId=two['id'],label='自己标注')
        second=self.generate()
        self.assertEqual([b['id'] for b in second],[b['id'] for b in first])
        self.assertEqual(second[0]['annotations'][0]['text'],'我的批注')
        self.assertEqual(second[0]['links'][0]['label'],'自己标注')
        self.assertEqual(second[0]['version'],one['version'])
        self.assertEqual(second[0]['generatedAt'],one['generatedAt'])
    def test_title_and_generated_body_change_preserves_id_and_creates_history(self):
        first=self.generate();key=first[0]['id']
        self.call('card.annotation_add',blockId=key,text='保留的补充')
        second=self.generate('新标题','老师讲解细胞膜结构与运输，保留全部课堂条件。')
        self.assertEqual(second[0]['id'],key)
        self.assertGreater(second[0]['version'],first[0]['version'])
        self.assertEqual(second[0]['annotations'][0]['text'],'保留的补充')
        self.assertTrue(self.s.db.execute('SELECT 1 FROM revisions WHERE block_id=?',(key,)).fetchone())
    def test_personally_edited_body_is_never_overwritten_or_redirected(self):
        first=self.generate();one=first[0]
        self.s.save_block(one['id'],'我的标题',one['kind'],dict(type='doc',content=[dict(type='paragraph',content=[dict(type='text',text='我的亲自编辑')])]),[r['segmentId'] for r in one['sources']],one['version'])
        second=self.generate('自动新标题','老师讲解细胞膜结构与运输。')
        personal=next(b for b in second if b['id']==one['id'])
        self.assertEqual(personal['title'],'我的标题')
        self.assertIn('我的亲自编辑',str(personal['content']))
        self.assertEqual(len(second),3)
        self.assertFalse(self.s.db.execute('SELECT 1 FROM card_aliases WHERE old_id=?',(one['id'],)).fetchone())
    def generate_shadow(self,title='影子卡片',text='影子管线写出的卡片。'):
        task=self.call('notes.request',lessonId=self.lesson['id'])
        quote,snap=self.fixture.quote(task)
        sid=snap['evidence'][0]['id']
        result=dict(blocks=[dict(title=title,kind='概念',text=text,sourceIds=[sid])],
                    summary=[dict(title='复习',text=text,sourceIds=[sid])],quality=dict(workflow='study_notes_v1'))
        self.call('cloud.finish',id=quote['id'],result=result,cost=0)
        self.call('notes.settle',taskId=task['id'])
        return self.call('lesson.get',lessonId=self.lesson['id'])['blocks']
    def test_switching_workflow_retires_the_other_routes_untouched_cards_only(self):
        first=self.generate()
        self.call('card.annotation_add',blockId=first[0]['id'],text='我的批注')
        shadow=self.generate_shadow()
        self.assertNotIn(first[1]['id'],{b['id'] for b in shadow})
        self.assertIn(first[0]['id'],{b['id'] for b in shadow})
        self.assertEqual(len(shadow),2)
        back=self.generate()
        self.assertIn(first[0]['id'],{b['id'] for b in back})
        self.assertNotIn(shadow[1]['id'],{b['id'] for b in back})
        self.assertEqual(len(back),2)
    def test_local_migration_can_keep_ownership_after_it_rewrites_a_card(self):
        key=self.generate_shadow(text='原始正文。')[0]['id']
        rewritten=dict(type='doc',content=[dict(type='paragraph',content=[dict(type='text',text='本地重排后的正文。')])])
        self.s.db.execute('UPDATE blocks SET content=?,version=version+1 WHERE id=?',(json.dumps(rewritten,ensure_ascii=False),key));self.s.db.commit()
        self.assertFalse(self.s.generated_blocks.owned(self.s,key))
        self.s.generated_blocks.refresh(self.s,key,self.s.db.execute('SELECT * FROM blocks WHERE id=?',(key,)).fetchone())
        again=self.generate_shadow(text='第二次生成。')
        self.assertNotIn(key,{b['id'] for b in again})
        self.assertTrue(self.s.features_store.is_deleted(self.s,'blocks',key))
    def test_deleted_automatic_association_stays_deleted_after_regeneration(self):
        first=self.generate();one,two=first
        self.call('card.link_remove',blockId=one['id'],targetId=two['id'])
        second=self.generate()
        self.assertEqual(second[0]['links'],[])
        self.assertEqual(second[1]['links'],[])

if __name__=='__main__':unittest.main()

