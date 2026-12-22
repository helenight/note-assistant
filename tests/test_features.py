import json
import tempfile
import unittest
from pathlib import Path
from worker.main import Store,text_document

def marked(node,kind):
    if node.get('type')=='text' and any(m.get('type')==kind for m in node.get('marks',[])):return node.get('text','')
    return ''.join(marked(child,kind) for child in node.get('content',[]))

class FeatureTests(unittest.TestCase):
    def setUp(self):
        base=Path(__file__).resolve().parents[1]/'.test-artifacts';base.mkdir(exist_ok=True)
        self.tmp=tempfile.TemporaryDirectory(dir=base);self.root=Path(self.tmp.name);self.s=Store(self.root/'library')
        self.course=self.s.create_course('动物生理学');self.lesson=self.s.create_lesson(self.course['id'],'第一课','第一章')
        f=self.root/'课堂.txt';f.write_text('老师说：课后完成第一题，下周交。这是重点，反复强调。',encoding='utf-8')
        self.segment=self.s.import_material(self.lesson['id'],f)['materials'][0]['segments'][0];self.s.confirm_segment(self.segment['id'],1)
        self.block=self.s.add_block(self.lesson['id'])['blocks'][0]
        self.s.save_block(self.block['id'],'神经调节','概念',text_document('整理内容'),[self.segment['id']],1)
    def tearDown(self):self.s.db.close();self.tmp.cleanup()
    def call(self,method,**p):return self.s.dispatch(method,p)
    def remove(self,**p):return self.call('trash.delete',**p,signature=self.call('trash.preview',**p)['signature'])
    def job(self,action,result):
        snap=self.call('cloud.snapshot',action=action,lessonId=self.lesson['id']);q=self.call('cloud.quote',snapshot=snap,reserved=.01,model='fixture');self.call('cloud.claim',id=q['id']);self.call('cloud.finish',id=q['id'],result=result,cost=.01);return q
    def test_block_deletion_restores_text_flags_history(self):
        self.call('block.flag',blockId=self.block['id'],important=True,expectedVersion=2)
        removed=self.remove(kind='block',blockId=self.block['id']);self.assertEqual(self.s.lesson(self.lesson['id'])['blocks'],[])
        with self.assertRaises(ValueError):self.s.save_block(self.block['id'],'bad','概念',text_document('bad'),[],3)
        self.call('trash.restore',id=removed['id']);b=self.s.lesson(self.lesson['id'])['blocks'][0];self.assertEqual(b['important'],1);self.assertTrue(self.s.revisions(b['id']))
    def test_chapter_hides_sources_and_regenerated_map_works(self):
        second=self.s.create_lesson(self.course['id'],'第二课','第二章')
        removed=self.remove(kind='chapter',courseId=self.course['id'],chapter='第一章')
        self.assertEqual([l['id'] for l in self.s.overview()['courses'][0]['lessons']],[second['id']])
        with self.assertRaises(ValueError):self.s.exists('segments',self.segment['id'])
        self.call('trash.restore',id=removed['id']);snap=self.call('cloud.snapshot',action='map',courseId=self.course['id']);self.assertEqual(len(snap['evidence']),1)
    def test_delete_preview_rejects_changed_data(self):
        p=dict(kind='chapter',courseId=self.course['id'],chapter='第一章');preview=self.call('trash.preview',**p)
        self.s.save_segment(self.segment['id'],'新校对内容',1)
        with self.assertRaises(ValueError):self.call('trash.delete',**p,signature=preview['signature'])
        self.assertEqual(len(self.s.overview()['courses'][0]['lessons']),1)
    def test_named_version_restores_flags_and_preserves_new_notes(self):
        self.call('block.flag',blockId=self.block['id'],important=True,expectedVersion=2)
        old=self.call('versions.create',lessonId=self.lesson['id'],title='整理完成')
        self.s.save_block(self.block['id'],'修改后','概念',text_document('新内容'),[],3);new=self.s.add_block(self.lesson['id'])['blocks'][-1]
        current=self.s.lesson(self.lesson['id'])
        restored=self.call('versions.restore',lessonId=self.lesson['id'],id=old['id'],expectedVersions={b['id']:b['version'] for b in current['blocks']})
        self.assertEqual(len(restored['blocks']),1);self.assertEqual(restored['blocks'][0]['title'],'神经调节');self.assertEqual(restored['blocks'][0]['important'],1)
        self.assertEqual(len(self.call('versions.list',lessonId=self.lesson['id'])),2)
        trash=self.call('trash.list');self.call('trash.restore',id=trash[0]['id']);self.assertIn(new['id'],[b['id'] for b in self.s.lesson(self.lesson['id'])['blocks']])
    def test_highlight_survives_all_exports(self):
        doc=text_document('重要机制');doc['content'][0]['content'][0]['marks']=[{'type':'highlight'}]
        self.s.save_block(self.block['id'],'神经调节','机制',doc,[self.segment['id']],2)
        self.assertIn('<mark>',self.s.export_lesson(self.lesson['id'],'html')['content']);self.assertIn('<mark>',self.s.export_lesson(self.lesson['id'],'markdown')['content'])
        import zipfile
        f=self.root/'高亮.docx';self.s.export_docx(self.lesson['id'],f)
        with zipfile.ZipFile(f) as z:self.assertIn(b'FFF0AC',z.read('word/document.xml'))
    def test_homework_exact_quote_and_duplicate_adoption(self):
        item={'title':'课后作业','text':'完成第一题','quote':'课后完成第一题，下周交。','detail':'下周交，提交方式未说明','sourceIds':[self.segment['id']]}
        q=self.job('assignments',{'assignments':[item]});self.call('cloud.adopt',id=q['id']);q2=self.job('assignments',{'assignments':[item]});self.call('cloud.adopt',id=q2['id'])
        items=self.call('study.list',lessonId=self.lesson['id']);self.assertEqual(len(items),1);self.call('study.save',id=items[0]['id'],done=True,expectedVersion=1)
        self.assertEqual(self.call('study.list',courseId=self.course['id']),[])
        q3=self.job('assignments',{'assignments':[item]});self.call('cloud.adopt',id=q3['id'])
        self.assertEqual(self.call('study.list',courseId=self.course['id']),[])
        self.s.save_segment(self.segment['id'],'新内容',1);self.assertTrue(self.call('study.list',lessonId=self.lesson['id'])[0]['stale'])
    def test_fabricated_quote_rejected_and_empty_assignments_valid(self):
        item={'title':'作业','text':'任务','quote':'虚构原话','detail':'未说明','sourceIds':[self.segment['id']]}
        q=self.job('assignments',{'assignments':[item]});self.assertEqual(self.call('cloud.job',id=q['id'])['status'],'failed')
        q=self.job('assignments',{'assignments':[]});self.call('cloud.adopt',id=q['id']);self.assertEqual(self.call('study.list',lessonId=self.lesson['id']),[])
    def test_focus_highlights_existing_card_without_adding_one(self):
        body='神经调节通过刺激产生兴奋并传递信息。这是重点，请理解调节机制。'
        self.s.save_block(self.block['id'],'神经调节','概念',text_document(body),[self.segment['id']],2)
        with self.assertRaises(ValueError):self.call('cloud.snapshot',action='focus',lessonId=self.lesson['id'])
        with self.s.db:self.s.db.execute("UPDATE materials SET kind='audio' WHERE id=?",(self.segment['material_id'],))
        item={'title':'建议重点','text':'反复强调的概念','quote':'这是重点，反复强调。','detail':'老师明确强调','sourceIds':[self.segment['id']]}
        highlight={'blockId':self.block['id'],'quote':'这是重点，请理解调节机制','title':'建议重点','focusIndex':1}
        q=self.job('focus',{'focus':[item],'highlights':[highlight]});self.call('cloud.adopt',id=q['id'])
        blocks=self.s.lesson(self.lesson['id'])['blocks'];self.assertEqual(len(blocks),1)
        b=blocks[0];self.assertEqual(b['id'],self.block['id']);self.assertEqual(b['important'],0)
        self.assertEqual(marked(b['content'],'aiHighlight'),'这是重点，请理解调节机制')
        raw=json.loads(self.s.db.execute('SELECT content FROM blocks WHERE id=?',(self.block['id'],)).fetchone()[0])
        self.assertEqual(marked(raw,'aiHighlight'),'')
        self.assertFalse(self.s.card_store.has_personal_content(self.s,self.block['id']))
        with self.s.db:self.s.generated_blocks.record(self.s,self.lesson['id'],q['id'],self.block['id'],{'title':'神经调节','kind':'概念','content':raw})
        self.assertTrue(self.s.generated_blocks.owned(self.s,self.block['id']))
        self.assertEqual([i['kind'] for i in self.call('study.list',lessonId=self.lesson['id'])],['focus'])
        self.assertIn('#dcefff',self.s.export_lesson(self.lesson['id'],'html')['content'])
        import zipfile
        file=self.root/'蓝色重点.docx';self.s.export_docx(self.lesson['id'],file)
        with zipfile.ZipFile(file) as z:self.assertIn(b'DCEFFF',z.read('word/document.xml'))
        data=self.call('block.flag',blockId=b['id'],important=True,expectedVersion=b['version']);b=data['blocks'][0]
        self.assertEqual(b['important'],1);self.assertEqual(marked(b['content'],'aiHighlight'),'')
        self.assertIn('这是重点，请理解调节机制',marked(b['content'],'highlight'))
        data=self.call('block.flag',blockId=b['id'],important=False,expectedVersion=b['version']);b=data['blocks'][0]
        self.assertEqual(marked(b['content'],'aiHighlight'),'这是重点，请理解调节机制')
        item2={**item,'quote':'反复强调。'}
        q2=self.job('focus',{'focus':[item2],'highlights':[{'blockId':self.block['id'],'quote':'神经调节通过刺激产生兴奋','title':'建议重点','focusIndex':1}]})
        self.call('cloud.adopt',id=q2['id']);b=self.s.lesson(self.lesson['id'])['blocks'][0]
        self.assertEqual(marked(b['content'],'aiHighlight'),'神经调节通过刺激产生兴奋')
        (self.s.root/'provider-key.enc').write_bytes(b'private-fixture')
        backup=Path(self.call('library.backup')['path']);self.assertTrue((backup/'courses.sqlite3').exists());self.assertFalse((backup/'provider-key.enc').exists());self.assertTrue((backup/'materials').exists())
    def test_upgrade_migrates_old_database_after_backup_and_backup_is_readable(self):
        import sqlite3
        with self.s.db:
            for table in ('note_versions','study_items','block_flags','trash_items','deleted_records'):self.s.db.execute('DROP TABLE '+table)
            self.s.db.execute('PRAGMA user_version=2')
        self.s.db.close();self.s=Store(self.root/'library')
        self.assertEqual(self.s.db.execute('PRAGMA user_version').fetchone()[0],4)
        old=next((self.s.root/'backups').glob('schema-before-0.3-*.sqlite3'))
        from contextlib import closing
        with closing(sqlite3.connect(old)) as db:
            self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0],2)
            self.assertEqual(db.execute('SELECT title FROM blocks').fetchone()[0],'神经调节')
        self.assertEqual(self.s.lesson(self.lesson['id'])['blocks'][0]['title'],'神经调节')
    def test_version_restore_rejects_changed_current_notes(self):
        old=self.call('versions.create',lessonId=self.lesson['id'],title='原版')
        expected={self.block['id']:2}
        self.s.save_block(self.block['id'],'已编辑','概念',text_document('已修改'),[],2)
        with self.assertRaises(ValueError):self.call('versions.restore',lessonId=self.lesson['id'],id=old['id'],expectedVersions=expected)
        self.assertEqual(self.s.lesson(self.lesson['id'])['blocks'][0]['title'],'已编辑')
    def test_fast_imports_keep_insertion_order_when_timestamps_match(self):
        from unittest.mock import patch
        created=self.s.lesson(self.lesson['id'])['materials'][0]['created']
        with patch('worker.main.now',return_value=created):
            for index in range(3):
                f=self.root/f'快速导入{index}.txt';f.write_text(f'原文{index}',encoding='utf-8')
                data=self.s.import_material(self.lesson['id'],f)
                self.assertEqual(data['materials'][-1]['segments'][0]['text'],f'原文{index}')

if __name__=='__main__':unittest.main()
