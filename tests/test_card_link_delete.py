import tempfile
import unittest
import sqlite3
from pathlib import Path
from worker.main import Store


class CardLinkDeleteTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parents[1]/'.test-artifacts')
        self.s=Store(Path(self.temp.name)/'library')
        c=self.s.create_course('关联删除验证');self.lesson=self.s.create_lesson(c['id'],'一课')['id']
        self.source=self.s.add_block(self.lesson)['blocks'][-1]
        self.old=self.s.add_block(self.lesson)['blocks'][-1]

    def tearDown(self):self.s.db.close();self.temp.cleanup()
    def call(self,method,**params):return self.s.dispatch(method,params)
    def card(self,key):
        block=self.s.exists('blocks',key)
        return next(b for b in self.s.lesson(block['lesson_id'])['blocks'] if b['id']==key)

    def replace(self,old):
        new=self.s.add_block(old['lesson_id'])['blocks'][-1]
        scope=dict(kind='block',blockId=old['id']);scope['signature']=self.s.features_store.target(self.s,scope)['signature']
        self.call('trash.delete',**scope)
        self.s.card_store.generated(self.s,[dict(title=old['title'],key='replacement')],[new],[old['id']]);self.s.db.commit()
        return new

    def test_remove_displayed_link_after_its_target_was_replaced(self):
        self.call('card.link_add',blockId=self.source['id'],targetId=self.old['id'],label='关联说明保留')
        current=self.replace(self.old)
        visible=self.card(self.source['id'])['links']
        self.assertEqual([link['targetId'] for link in visible],[current['id']])
        self.call('card.link_remove',blockId=self.source['id'],targetId=visible[0]['targetId'])
        self.assertEqual(self.card(self.source['id'])['links'],[],'点击当前显示的目标后，旧ID保存的关联仍然留在原卡片')
        self.assertEqual(self.card(current['id'])['links'],[])

    def test_direct_link_removal_is_the_control_case(self):
        self.call('card.link_add',blockId=self.source['id'],targetId=self.old['id'])
        self.call('card.link_remove',blockId=self.source['id'],targetId=self.old['id'])
        self.assertEqual(self.card(self.source['id'])['links'],[]);self.assertEqual(self.card(self.old['id'])['links'],[])

    def test_old_and_new_rows_displayed_as_one_link_are_removed_together(self):
        self.call('card.link_add',blockId=self.source['id'],targetId=self.old['id'])
        current=self.replace(self.old)
        self.call('card.link_add',blockId=self.source['id'],targetId=current['id'])
        rows=self.s.rows('SELECT id,target_id FROM card_links WHERE source_id=?',(self.source['id'],))
        self.assertEqual(len(rows),2);self.assertEqual(len(self.card(self.source['id'])['links']),1)
        self.call('card.link_remove',blockId=self.source['id'],targetId=current['id'])
        self.assertEqual(self.card(self.source['id'])['links'],[],'只删除新版ID的一条关联，旧关联重新显现')

    def test_removing_from_the_replacement_card_also_removes_the_reverse_legacy_link(self):
        self.call('card.link_add',blockId=self.source['id'],targetId=self.old['id'])
        current=self.replace(self.old)
        self.call('card.link_remove',blockId=current['id'],targetId=self.source['id'])
        self.assertEqual(self.card(current['id'])['links'],[]);self.assertEqual(self.card(self.source['id'])['links'],[])

    def test_alias_chain_removal_survives_restart_and_preserves_other_links_and_personal_content(self):
        self.call('card.link_add',blockId=self.source['id'],targetId=self.old['id'],label='待删除关联')
        current=self.replace(self.replace(self.old))
        other=self.s.add_block(self.lesson)['blocks'][-1]
        self.call('card.link_add',blockId=self.source['id'],targetId=other['id'],label='另一条关联保留')
        self.call('card.annotation_add',blockId=self.source['id'],text='个人批注保留')
        before=self.card(self.source['id']);aliases=self.s.rows('SELECT * FROM card_aliases ORDER BY old_id')
        archived=self.s.rows('SELECT * FROM card_links WHERE source_id=?',(self.old['id'],))
        self.call('card.link_remove',blockId=self.source['id'],targetId=current['id'])
        root=self.s.root;self.s.db.close();self.s=Store(root)
        after=self.card(self.source['id'])
        self.assertEqual([link['targetId'] for link in after['links']],[other['id']]);self.assertEqual(after['links'][0]['label'],'另一条关联保留')
        self.assertEqual(after['content'],before['content']);self.assertEqual(after['annotations'],before['annotations'])
        self.assertEqual(self.s.rows('SELECT * FROM card_aliases ORDER BY old_id'),aliases)
        self.assertEqual(self.s.rows('SELECT * FROM card_links WHERE source_id=?',(self.old['id'],)),archived)
        self.assertEqual(self.call('card.location',blockId=self.old['id'])['blockId'],current['id'])
        self.assertNotIn('](note-assistant://card/'+current['id']+')',self.s.export_lesson(self.lesson,'markdown')['content'])

    def test_cross_course_replacement_removes_both_sides_and_cleans_only_deleted_link_origins(self):
        c=self.s.create_course('另一门课程');l=self.s.create_lesson(c['id'],'另一课')
        old=self.s.add_block(l['id'])['blocks'][-1]
        self.call('card.link_add',blockId=self.source['id'],targetId=old['id'])
        current=self.replace(old)
        removed=self.s.rows('SELECT id FROM card_links WHERE source_id IN (?,?)',(self.source['id'],current['id']))
        archive_ids={r['id'] for r in self.s.rows('SELECT * FROM card_links WHERE source_id=?',(old['id'],))}
        self.call('card.link_remove',blockId=self.source['id'],targetId=old['id'])
        self.assertEqual(self.card(self.source['id'])['links'],[]);self.assertEqual(self.card(current['id'])['links'],[])
        for row in removed:self.assertFalse(self.s.db.execute('SELECT 1 FROM card_link_origins WHERE link_id=?',(row['id'],)).fetchone())
        self.assertEqual({r['id'] for r in self.s.rows('SELECT * FROM card_links WHERE source_id=?',(old['id'],))},archive_ids)

    def test_one_way_removal_does_not_delete_reverse_direction(self):
        self.call('card.link_add',blockId=self.source['id'],targetId=self.old['id'])
        current=self.replace(self.old)
        self.call('card.link_remove',blockId=self.source['id'],targetId=current['id'],bidirectional=False)
        self.assertEqual(self.card(self.source['id'])['links'],[])
        self.assertEqual([r['targetId'] for r in self.card(current['id'])['links']],[self.source['id']])

    def test_restored_old_card_is_distinct_from_its_former_redirect_target(self):
        self.call('card.link_add',blockId=self.source['id'],targetId=self.old['id'],label='旧卡片关联')
        current=self.replace(self.old)
        trash=next(r for r in self.call('trash.list') if r['kind']=='block')
        self.call('trash.restore',id=trash['id'])
        self.call('card.link_add',blockId=self.source['id'],targetId=current['id'],label='新卡片关联')
        self.call('card.link_remove',blockId=self.source['id'],targetId=current['id'])
        self.assertEqual([r['targetId'] for r in self.card(self.source['id'])['links']],[self.old['id']])
        self.assertEqual(self.call('card.location',blockId=self.old['id'])['blockId'],self.old['id'])

    def test_removal_of_both_directions_is_atomic(self):
        self.call('card.link_add',blockId=self.source['id'],targetId=self.old['id'])
        reverse=next(r for r in self.s.rows('SELECT * FROM card_links') if r['source_id']==self.old['id'])
        links=self.s.rows('SELECT * FROM card_links ORDER BY id');origins=self.s.rows('SELECT * FROM card_link_origins ORDER BY link_id')
        self.s.db.execute("CREATE TRIGGER reject_reverse_delete BEFORE DELETE ON card_links WHEN OLD.id='"+reverse['id']+"' BEGIN SELECT RAISE(ABORT,'fixture delete failure');END")
        self.s.db.commit()
        with self.assertRaises(sqlite3.IntegrityError):self.call('card.link_remove',blockId=self.source['id'],targetId=self.old['id'])
        self.assertEqual(self.s.rows('SELECT * FROM card_links ORDER BY id'),links);self.assertEqual(self.s.rows('SELECT * FROM card_link_origins ORDER BY link_id'),origins)

    def test_repeated_delete_is_safe_and_a_new_explicit_link_can_be_added(self):
        self.call('card.link_add',blockId=self.source['id'],targetId=self.old['id'])
        current=self.replace(self.old)
        for _ in range(2):self.call('card.link_remove',blockId=self.source['id'],targetId=current['id'])
        self.assertEqual(self.card(self.source['id'])['links'],[])
        self.call('card.link_add',blockId=self.source['id'],targetId=current['id'],label='重新建立')
        self.assertEqual([r['label'] for r in self.card(self.source['id'])['links']],['重新建立'])


if __name__=='__main__':unittest.main()
