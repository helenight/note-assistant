import json,tempfile,unittest
from pathlib import Path
from xml.etree import ElementTree as ET
from worker.main import Store

class CardTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parents[1]/'.test-artifacts');self.s=Store(Path(self.temp.name)/'library');c=self.s.create_course('细胞生物学');self.course=c['id'];self.lesson=self.s.create_lesson(c['id'],'跨膜运输')['id'];self.first=self.s.add_block(self.lesson)['blocks'][-1];self.second=self.s.add_block(self.lesson)['blocks'][-1]
    def tearDown(self):self.s.db.close();self.temp.cleanup()
    def call(self,method,**p):return self.s.dispatch(method,p)
    def test_manual_block_flags_follow_only_the_blocks_a_person_changed(self):
        doc={'type':'doc','content':[{'type':'paragraph','content':[{'type':'text','text':'保留的自动段落'}]},{'type':'paragraph','content':[{'type':'text','text':'将被修改的段落'}]}]}
        doc,_=self.s.card_blocks.prepare(doc,self.first['id'],[],1)
        with self.s.db:self.s.card_blocks.rebuild(self.s,self.first['id'],doc,1,[])
        ids=[row['id'] for row in self.s.rows('SELECT id FROM card_blocks WHERE card_id=? ORDER BY position',(self.first['id'],))]
        doc['content'][1]['content'][0]['text']='我改写过的段落'
        self.call('block.save',blockId=self.first['id'],title='新知识点',kind='概念',content=doc,sources=[],expectedVersion=1)
        rows={row['id']:row for row in self.s.rows('SELECT id,manual,text_hash FROM card_blocks WHERE card_id=?',(self.first['id'],))}
        self.assertEqual(rows[ids[0]]['manual'],0,'untouched automatic block stays replaceable')
        self.assertEqual(rows[ids[1]]['manual'],1,'edited block is marked personal')
        # A later no-op save keeps the existing personal flags instead of wiping them.
        self.call('block.save',blockId=self.first['id'],title='新知识点',kind='概念',content=doc,sources=[],expectedVersion=2)
        rows={row['id']:row for row in self.s.rows('SELECT id,manual FROM card_blocks WHERE card_id=?',(self.first['id'],))}
        self.assertEqual(rows[ids[0]]['manual'],0)
        self.assertEqual(rows[ids[1]]['manual'],1)
    def test_reopen_persists_block_metadata_and_keeps_manual_flags(self):
        import uuid
        raw_id=uuid.uuid4().hex
        doc={'type':'doc','content':[{'type':'paragraph','content':[{'type':'text','text':'原始段落'}]}]}
        with self.s.db:
            self.s.db.execute('INSERT INTO blocks VALUES(?,?,?,?,?,?,?,?,?,?)',(raw_id,self.lesson,'原始卡','概念',json.dumps(doc,ensure_ascii=False),'[]',99,1,0,'2026-10-30T00:00:00'))
            self.s.db.execute('DELETE FROM card_blocks')
            self.s.db.execute("DELETE FROM settings WHERE key='card_blocks_metadata_v2'")
        root=self.s.root;self.s.db.close();self.s=Store(root)
        block=self.s.lesson(self.lesson)['blocks'][-1]
        self.assertIn('blockId',block['content']['content'][0]['attrs'],'metadata is persisted to the document')
        row=self.s.rows('SELECT id FROM card_blocks WHERE card_id=?',(raw_id,))[0]
        with self.s.db:
            self.s.db.execute('UPDATE card_blocks SET manual=1 WHERE id=?',(row['id'],))
            self.s.db.execute("DELETE FROM settings WHERE key='card_blocks_metadata_v2'")
        self.s.db.close();self.s=Store(root)
        kept=self.s.db.execute('SELECT manual FROM card_blocks WHERE id=?',(row['id'],)).fetchone()
        self.assertEqual(kept['manual'],1,'a later migration must not erase manual block flags')
    def test_block_incremental_reuses_unchanged_blocks_and_protects_manual_ones(self):
        from worker import notes_store
        doc={'type':'doc','content':[{'type':'paragraph','content':[{'type':'text','text':'未变化的自动段落'}]},{'type':'paragraph','content':[{'type':'text','text':'将要变化的自动段落'}]}]}
        doc,_=self.s.card_blocks.prepare(doc,self.first['id'],[],1)
        with self.s.db:
            self.s.card_blocks.rebuild(self.s,self.first['id'],doc,1,[],generated=True)
            self.s.db.execute('UPDATE blocks SET title=?,kind=?,content=? WHERE id=?',('主题卡','概念',json.dumps(doc,ensure_ascii=False),self.first['id']))
            self.s.db.execute('INSERT OR REPLACE INTO card_metadata(block_id,section,topic_key,textbook_section) VALUES(?,?,?,?)',(self.first['id'],'课堂知识','topic',''))
        self.s.generated_blocks.record(self.s,self.lesson,'job-1',self.first['id'],dict(title='主题卡',kind='概念',content=doc))
        status=self.s.card_blocks.status(self.s,self.first['id'])
        self.assertEqual(status['generated'],2)
        self.assertEqual(status['manual'],0)
        fresh={'type':'doc','content':[{'type':'paragraph','content':[{'type':'text','text':'未变化的自动段落'}]},{'type':'paragraph','content':[{'type':'text','text':'新生成的不同段落'}]}]}
        fresh,_=self.s.card_blocks.prepare(fresh,'new-card',[],1)
        stats=notes_store.block_incremental(self.s,self.lesson,[(dict(key='topic',title='主题卡'),'new-card',[],fresh,1,False)])
        self.assertEqual(stats['reusedBlocks'],1,'the unchanged top-level block is reused')
        self.assertEqual(stats['regeneratedBlocks'],1,'only the changed top-level block is regenerated')
        # A human edit takes the whole card out of automatic ownership; its
        # blocks are reported as protected instead of silently replaced.
        edited={'type':'doc','content':[{'type':'paragraph','content':[{'type':'text','text':'我手动改写的段落'}]},{'type':'paragraph','content':[{'type':'text','text':'将要变化的自动段落'}]}]}
        self.call('block.save',blockId=self.first['id'],title='主题卡',kind='概念',content=edited,sources=[],expectedVersion=1)
        self.assertEqual(self.s.card_blocks.status(self.s,self.first['id'])['manual'],1)
        another={'type':'doc','content':[{'type':'paragraph','content':[{'type':'text','text':'再次生成的段落'}]}]}
        another,_=self.s.card_blocks.prepare(another,'new-card-2',[],1)
        stats=notes_store.block_incremental(self.s,self.lesson,[(dict(key='topic',title='主题卡'),'new-card-2',[],another,1,False)])
        self.assertEqual(stats['protectedManualCards'],1)
        self.assertEqual(stats['protectedManualBlocks'],1)
        self.assertEqual(len(stats['manualBlockConflicts']),1)
    def test_map_export_keeps_block_markers_and_knowledge_links(self):
        doc={'type':'doc','content':[{'type':'heading','attrs':{'level':2},'content':[{'type':'text','text':'机制'}]},{'type':'paragraph','content':[{'type':'text','text':'一段解释。'}]}]}
        self.call('block.save',blockId=self.first['id'],title='跨膜运输',kind='机制',content=doc,sources=[],expectedVersion=1)
        self.call('card.link_add',blockId=self.first['id'],targetId=self.second['id'])
        root=ET.fromstring(self.s.export_map(self.course)['content'])
        card=next(n for n in root.iter('node') if n.attrib.get('ID')=='ID_'+self.first['id'])
        text=''.join(card.itertext())
        self.assertIn('## 机制',text)
        arrow=next(card.iter('arrowlink'))
        self.assertEqual(arrow.attrib['DESTINATION'],'ID_'+self.second['id'])
    def test_personal_annotations_remain_separate_and_persist_on_restart(self):
        before=self.first['content'];data=self.call('card.annotation_add',blockId=self.first['id'],text='我的补充：钠钾泵维持梯度。');b=data['blocks'][0];a=b['annotations'][0];self.assertEqual(b['content'],before)
        data=self.call('card.annotation_save',blockId=b['id'],id=a['id'],text='新的补充',expectedUpdated=a['updated']);self.assertEqual(data['blocks'][0]['annotations'][0]['text'],'新的补充')
        with self.assertRaisesRegex(ValueError,'批注已变化'):self.call('card.annotation_save',blockId=b['id'],id=a['id'],text='过期修改',expectedUpdated=a['updated'])
        root=self.s.root;self.s.db.close();self.s=Store(root);self.assertEqual(self.s.lesson(self.lesson)['blocks'][0]['annotations'][0]['text'],'新的补充')
    def test_cross_course_links_are_bidirectional_and_resolve_to_the_right_lesson(self):
        c=self.s.create_course('动物生理学');lesson=self.s.create_lesson(c['id'],'离子运输');other=self.s.add_block(lesson['id'])['blocks'][-1]
        data=self.call('card.link_add',blockId=self.first['id'],targetId=other['id'],label='相关机制');self.assertEqual(data['blocks'][0]['links'][0]['courseId'],c['id']);self.assertEqual(self.s.lesson(lesson['id'])['blocks'][0]['links'][0]['targetId'],self.first['id'])
        self.call('card.link_remove',blockId=self.first['id'],targetId=other['id']);self.assertEqual(self.s.lesson(lesson['id'])['blocks'][0]['links'],[])
    def test_stale_signature_is_reconciled_only_for_an_untouched_migrated_card(self):
        doc={'type':'doc','content':[{'type':'paragraph','content':[{'type':'text','text':'第一段'}]},{'type':'paragraph','content':[{'type':'text','text':'第二段'}]}]}
        self.s.generated_blocks.record(self.s,self.lesson,'job-old',self.first['id'],dict(title='第二章 细胞 / 第一节 主题 · 短标题',kind='概念',content=doc))
        with self.s.db:
            self.s.db.execute('UPDATE blocks SET title=?,content=? WHERE id=?',('短标题',json.dumps(doc,ensure_ascii=False),self.first['id']))
            self.s.db.execute("INSERT INTO cloud_jobs(id,action,target,status,month,reserved,model,snapshot,result,created) VALUES(?,?,?,?,?,?,?,?,?,?)",('job-old','notes',self.lesson,'completed','2026-11',0,'m',json.dumps({'automaticNotes':True,'generatedBlockIds':[self.first['id']]}),json.dumps({'blocks':[{'title':'第二章 细胞 / 第一节 主题 · 短标题','text':'1. 第一段\n2. 第二段'}]},ensure_ascii=False),'2026-11-08T00:00:00'))
        retired=self.s.generated_blocks.retire(self.s,self.lesson,{'replaceJobId':'job-old'})
        self.assertEqual(retired,[self.first['id']])
        self.assertTrue(self.s.features_store.is_deleted(self.s,'blocks',self.first['id']))

    def test_personal_annotation_blocks_stale_signature_reconciliation(self):
        doc={'type':'doc','content':[{'type':'paragraph','content':[{'type':'text','text':'第一段'}]}]}
        self.s.generated_blocks.record(self.s,self.lesson,'job-old',self.first['id'],dict(title='第二章 细胞 / 第一节 主题 · 短标题',kind='概念',content=doc))
        self.call('card.annotation_add',blockId=self.first['id'],text='我的补充')
        with self.s.db:
            self.s.db.execute('UPDATE blocks SET title=?,content=? WHERE id=?',('短标题',json.dumps(doc,ensure_ascii=False),self.first['id']))
            self.s.db.execute("INSERT INTO cloud_jobs(id,action,target,status,month,reserved,model,snapshot,result,created) VALUES(?,?,?,?,?,?,?,?,?,?)",('job-old','notes',self.lesson,'completed','2026-11',0,'m',json.dumps({'automaticNotes':True,'generatedBlockIds':[self.first['id']]}),json.dumps({'blocks':[{'title':'第二章 细胞 / 第一节 主题 · 短标题','text':'1. 第一段'}]},ensure_ascii=False),'2026-11-08T00:00:00'))
        retired=self.s.generated_blocks.retire(self.s,self.lesson,{'replaceJobId':'job-old'})
        self.assertEqual(retired,[])
        self.assertTrue(any(row['id']==self.first['id'] for row in self.s.rows('SELECT id FROM blocks WHERE lesson_id=?',(self.lesson,))))

    def test_textbook_hierarchy_is_stored_without_changing_the_card_label(self):
        self.s.card_store.generated(self.s,[dict(title='物质跨膜运输',section='课堂知识',textbookSection='第二章 细胞 / 第二节 膜运输',key='a')],[self.first]);self.s.db.commit()
        block=self.s.lesson(self.lesson)['blocks'][0]
        self.assertEqual(block['section'],'课堂知识','card UI keeps its short label')
        self.assertEqual(block['textbookSection'],'第二章 细胞 / 第二节 膜运输')
        nodes=self.call('card.map',courseId=self.course)['nodes'];lesson_id='lesson:'+self.lesson
        card=next(n for n in nodes if n['blockId']==self.first['id']);self.assertEqual(card['title'],'新知识点')
        section=card['parentId']
        hierarchy=[];seen=set()
        while section and section not in seen:
            seen.add(section);node=next(n for n in nodes if n['id']==section);hierarchy.append(node['title']);section=node['parentId'] if section!=lesson_id else None
        self.assertEqual(hierarchy,['第二节 膜运输','第二章 细胞','跨膜运输'])
    def test_course_map_terminal_nodes_and_freemind_links_are_exact_card_ids(self):
        self.call('card.annotation_add',blockId=self.first['id'],text='批注保留在导图说明');nodes=self.call('card.map',courseId=self.course)['nodes'];self.assertEqual({n['blockId'] for n in nodes if n['blockId']},{self.first['id'],self.second['id']})
        root=ET.fromstring(self.s.export_map(self.course)['content']);leaf=next(n for n in root.iter('node') if n.attrib.get('ID')=='ID_'+self.first['id']);self.assertEqual(leaf.attrib['LINK'],'note-assistant://card/'+self.first['id']);self.assertIn('批注保留在导图说明',''.join(leaf.itertext()))
    def test_exports_keep_annotations_card_identity_and_associations(self):
        self.call('card.annotation_add',blockId=self.first['id'],text='个人补充 <保留>');self.call('card.link_add',blockId=self.first['id'],targetId=self.second['id'])
        md=self.s.export_lesson(self.lesson,'markdown')['content'];page=self.s.export_lesson(self.lesson,'html')['content']
        self.assertIn('个人补充 <保留>',md);self.assertIn('个人补充 &lt;保留&gt;',page);self.assertIn('note-assistant://card/'+self.second['id'],page);self.assertIn('A4 landscape',page);self.assertIn('card-'+self.first['id'],md)
        target=Path(self.temp.name)/'cards.docx';self.s.export_docx(self.lesson,target)
        import zipfile
        with zipfile.ZipFile(target) as file:
            self.assertIn('个人补充',file.read('word/document.xml').decode());self.assertIn('note-assistant://card/'+self.second['id'],file.read('word/_rels/document.xml.rels').decode())
    def test_archived_card_redirect_keeps_annotations_and_rejects_invalid_deep_links(self):
        self.call('card.annotation_add',blockId=self.first['id'],text='以后生成新版本也保留');scope=dict(kind='block',blockId=self.first['id']);scope['signature']=self.s.features_store.target(self.s,scope)['signature'];self.call('trash.delete',**scope)
        self.s.card_store.generated(self.s,[dict(title=self.first['title'],section='机制',key='a')],[dict(id=self.second['id'])],[self.first['id']]);self.s.db.commit()
        self.assertEqual(self.call('card.location',blockId=self.first['id'])['blockId'],self.second['id']);self.assertEqual(self.s.lesson(self.lesson)['blocks'][0]['annotations'][0]['text'],'以后生成新版本也保留')
        with self.assertRaisesRegex(ValueError,'无效'):self.call('card.location',blockId='../../private')

    def test_cached_audit_title_correction_preserves_identity_and_annotations(self):
        self.s.card_store.generated(self.s,[dict(title=self.first['title'],section='概念',key='topic-01')],[self.first]);self.s.db.commit()
        self.call('card.annotation_add',blockId=self.first['id'],text='标题规范后仍保留')
        scope=dict(kind='block',blockId=self.first['id']);scope['signature']=self.s.features_store.target(self.s,scope)['signature'];self.call('trash.delete',**scope)
        self.s.card_store.generated(self.s,[dict(title='新的规范标题',section='概念',key='topic-01')],[self.second],[self.first['id']]);self.s.db.commit()
        with self.assertRaises(ValueError):self.call('card.location',blockId=self.first['id'])
        self.s.card_store.generated(self.s,[dict(title='新的规范标题',section='概念',key='topic-01')],[self.second],[self.first['id']],same_topics=True);self.s.db.commit()
        self.assertEqual(self.call('card.location',blockId=self.first['id'])['blockId'],self.second['id'])
        self.assertEqual(self.s.lesson(self.lesson)['blocks'][0]['annotations'][0]['text'],'标题规范后仍保留')

    def test_past_alias_targets_display_once_and_preserve_personal_link_labels(self):
        new=self.s.add_block(self.lesson)['blocks'][-1]
        self.call('card.link_add',blockId=self.first['id'],targetId=self.second['id'],label='我的关联说明')
        scope=dict(kind='block',blockId=self.second['id']);scope['signature']=self.s.features_store.target(self.s,scope)['signature'];self.call('trash.delete',**scope)
        self.s.card_store.generated(self.s,[dict(title=self.second['title'],key='new')],[new],[self.second['id']]);self.s.db.commit()
        self.call('card.link_add',blockId=self.first['id'],targetId=new['id'])
        current=next(b for b in self.s.lesson(self.lesson)['blocks'] if b['id']==self.first['id'])
        self.assertEqual(len(current['links']),1);self.assertEqual(current['links'][0]['label'],'我的关联说明')
        self.assertEqual(self.s.export_lesson(self.lesson,'html')['content'].count('href="note-assistant://card/'+new['id']+'"'),1)

    def test_proven_automatic_copied_links_are_recovered_but_unproved_links_stay_personal(self):
        import uuid
        old=self.first['id'];target=self.second['id'];new=self.s.add_block(self.lesson)['blocks'][-1]['id']
        original=uuid.uuid4().hex;copy=uuid.uuid4().hex;manual=uuid.uuid4().hex
        self.s.db.execute('INSERT INTO card_links VALUES(?,?,?,?,?)',(original,old,target,'','2026-10-10T00:00:00+00:00'));self.s.db.execute("INSERT INTO card_link_origins VALUES(?,'automatic')",(original,));self.s.db.execute('INSERT INTO card_aliases VALUES(?,?)',(old,new));self.s.db.execute('INSERT INTO card_links VALUES(?,?,?,?,?)',(copy,new,target,'','2026-10-10T00:00:00+00:00'));self.s.db.commit()
        self.s.card_store.initialize(self.s);self.assertFalse(self.s.card_store.has_personal_content(self.s,new))
        other=self.s.add_block(self.lesson)['blocks'][-1]['id'];self.s.db.execute('INSERT INTO card_links VALUES(?,?,?,?,?)',(manual,new,other,'我的关联','2026-10-11T00:00:00+00:00'));self.s.db.commit();self.s.card_store.initialize(self.s);self.assertTrue(self.s.card_store.has_personal_content(self.s,new));self.assertIsNone(self.s.db.execute('SELECT 1 FROM card_link_origins WHERE link_id=?',(manual,)).fetchone())

    def test_card_priority_defaults_to_two_and_round_trips(self):
        course = self.s.create_course('优先级')
        lesson = self.s.create_lesson(course['id'], '课次')
        block_id = 'b' * 32
        content = json.dumps({'type': 'doc', 'content': [{'type': 'paragraph', 'content': [{'type': 'text', 'text': '正文'}]}]})
        with self.s.db:
            self.s.db.execute(
                "INSERT INTO blocks(id,lesson_id,title,kind,content,sources,position,version,source_stale,updated) VALUES(?,?,?,?,?,?,?,?,?,?)",
                (block_id, lesson['id'], '标题', '概念', content, '[]', 0, 1, 0, '2026-11-09'))
            self.s.db.execute(
                "INSERT INTO card_metadata(block_id,section,topic_key,textbook_section,priority) VALUES(?,?,?,?,?)",
                (block_id, '课堂知识', 'topic-1', '', 3))
        block = {'id': block_id, 'title': '标题', 'kind': '概念', 'content': content}
        self.s.card_store.decorate(self.s, block)
        self.assertEqual(block['priority'], 3)

    def test_generated_card_without_priority_reads_back_two(self):
        self.s.card_store.generated(self.s, [{'key': 'no-priority', 'title': '无优先级'}], [{'id': self.first['id']}])
        block = {'id': self.first['id']}
        self.s.card_store.decorate(self.s, block)
        self.assertEqual(block['priority'], 2)

    def test_validate_document_accepts_note_cues(self):
        from worker.main import validate_document
        doc = {'type': 'doc', 'content': [
            {'type': 'noteCues', 'attrs': {'title': '回忆线索'}, 'content': [
                {'type': 'bulletList', 'content': [
                    {'type': 'listItem', 'content': [
                        {'type': 'paragraph', 'content': [{'type': 'text', 'text': '提示'}]}]}]}]}]}
        validate_document(doc)
        unknown = {'type': 'doc', 'content': [{'type': 'unknownNode', 'content': []}]}
        with self.assertRaises(ValueError):
            validate_document(unknown)

    def test_save_block_accepts_the_new_comparison_kind(self):
        doc = {'type': 'doc', 'content': [{'type': 'paragraph', 'content': [{'type': 'text', 'text': '比较正文'}]}]}
        data = self.s.save_block(self.first['id'], '比较卡', '比较', doc, [], self.first['version'])
        self.assertEqual(next(b for b in data['blocks'] if b['id'] == self.first['id'])['kind'], '比较')

    def test_generated_card_persists_a_non_default_priority(self):
        self.s.card_store.generated(self.s, [{'key': 'priority-3', 'title': '重要', 'priority': 3}], [{'id': self.first['id']}])
        block = {'id': self.first['id']}
        self.s.card_store.decorate(self.s, block)
        self.assertEqual(block['priority'], 3)

    def test_save_block_restamps_rich_marker_after_an_editor_edit(self):
        rich = {'type': 'doc', 'attrs': {'richCardVersion': 1}, 'content': [{'type': 'paragraph', 'content': [{'type': 'text', 'text': '原文'}]}]}
        with self.s.db:
            self.s.db.execute('UPDATE blocks SET content=? WHERE id=?', (json.dumps(rich, ensure_ascii=False), self.first['id']))
        edited = {'type': 'doc', 'content': [{'type': 'paragraph', 'content': [{'type': 'text', 'text': '编辑后'}]}]}
        self.s.save_block(self.first['id'], '富卡', '概念', edited, [], 1)
        stored = json.loads(self.s.db.execute('SELECT content FROM blocks WHERE id=?', (self.first['id'],)).fetchone()['content'])
        self.assertEqual((stored.get('attrs') or {}).get('richCardVersion'), 1)
        self.assertTrue(self.s.card_presentation._has_rich_marker(stored))
        legacy = {'type': 'doc', 'content': [{'type': 'paragraph', 'content': [{'type': 'text', 'text': '旧文'}]}]}
        with self.s.db:
            self.s.db.execute('UPDATE blocks SET content=? WHERE id=?', (json.dumps(legacy, ensure_ascii=False), self.second['id']))
        self.s.save_block(self.second['id'], '旧卡', '概念', legacy, [], 1)
        stored_legacy = json.loads(self.s.db.execute('SELECT content FROM blocks WHERE id=?', (self.second['id'],)).fetchone()['content'])
        self.assertFalse(self.s.card_presentation._has_rich_marker(stored_legacy))

    def test_atomic_items_prefer_structured_questions_and_priority(self):
        from worker import review_cards
        content = json.dumps({'type': 'doc', 'content': [
            {'type': 'heading', 'content': [{'type': 'text', 'text': '步骤'}]},
            {'type': 'paragraph', 'content': [{'type': 'text', 'text': 'SRP 识别信号肽，核糖体停靠到内质网，翻译继续进行。'}]},
        ]})
        block = {
            'id': 'b' * 32, 'title': '信号肽引导', 'kind': '机制', 'priority': 3, 'sources': '[]',
            'content': content,
            'questions': [{'q': 'SRP 做什么？', 'a': '识别信号肽'}],
            'cues': ['SRP 识别什么？'],
            'terms': [{'term': 'SRP', 'meaning': '信号识别颗粒'}],
        }
        items = review_cards._candidates_for_block(self.s, block)
        self.assertEqual(items[0]['importance'], 'core')
        self.assertTrue(any(item['prompt'] == 'SRP 做什么？' for item in items))

    def test_atomic_items_parse_terms_cues_and_questions_from_document(self):
        from unittest import mock
        from worker import review_cards
        content = json.dumps({'type': 'doc', 'content': [
            {'type': 'paragraph', 'content': [{'type': 'text', 'text': 'SRP 识别信号肽，核糖体停靠到内质网，翻译继续进行。'}]},
            {'type': 'bulletList', 'attrs': {'field': 'terms'}, 'content': [
                {'type': 'listItem', 'content': [{'type': 'paragraph', 'content': [{'type': 'text', 'text': 'SRP：信号识别颗粒'}]}]},
            ]},
            {'type': 'noteCues', 'attrs': {'title': '回忆线索'}, 'content': [
                {'type': 'bulletList', 'content': [
                    {'type': 'listItem', 'content': [{'type': 'paragraph', 'content': [{'type': 'text', 'text': '什么识别信号肽？'}]}]},
                ]},
            ]},
            {'type': 'heading', 'content': [{'type': 'text', 'text': '自测'}]},
            {'type': 'noteDetails', 'attrs': {'title': 'SRP 做什么？'}, 'content': [
                {'type': 'paragraph', 'content': [{'type': 'text', 'text': 'SRP 识别信号肽并让核糖体停靠到内质网。'}]},
            ]},
        ]})
        block = {'id': 'c' * 32, 'title': '信号肽引导', 'kind': '机制', 'sources': '[]', 'content': content}
        with mock.patch.object(review_cards, 'MAX_PER_CARD', 10):
            items = review_cards._candidates_for_block(self.s, block)
        self.assertTrue(any(item['kind'] == 'cloze' and item['answer'] == 'SRP' for item in items))
        self.assertTrue(any(item['prompt'] == '什么识别信号肽？' for item in items))
        self.assertTrue(any(item['prompt'] == 'SRP 做什么？' for item in items))

    def test_atomic_prose_skips_terms_links_and_doubts_bullets(self):
        from worker import review_cards
        doc = {'type': 'doc', 'content': [
            {'type': 'paragraph', 'content': [{'type': 'text', 'text': '核心正文：SRP 识别信号肽。'}]},
            {'type': 'heading', 'content': [{'type': 'text', 'text': '知识联系'}]},
            {'type': 'bulletList', 'attrs': {'field': 'links'}, 'content': [
                {'type': 'listItem', 'content': [{'type': 'paragraph', 'content': [{'type': 'text', 'text': '对比：n2 — 原始链接键'}]}]},
            ]},
            {'type': 'heading', 'content': [{'type': 'text', 'text': '待确认'}]},
            {'type': 'bulletList', 'attrs': {'field': 'doubts'}, 'content': [
                {'type': 'listItem', 'content': [{'type': 'paragraph', 'content': [{'type': 'text', 'text': '不确定的原始语录'}]}]},
            ]},
            {'type': 'bulletList', 'attrs': {'field': 'terms'}, 'content': [
                {'type': 'listItem', 'content': [{'type': 'paragraph', 'content': [{'type': 'text', 'text': 'SRP：信号识别颗粒'}]}]},
            ]},
        ]}
        sections = review_cards._sections(doc)
        section_text = '\n'.join(
            section['title'] + '\n' + '\n'.join(section['paragraphs'] + section['bullets'])
            for section in sections)
        prose = review_cards._prose_text(doc)
        for forbidden in ('n2', '原始链接键', '不确定的原始语录', '信号识别颗粒'):
            self.assertNotIn(forbidden, section_text)
            self.assertNotIn(forbidden, prose)
        self.assertIn('核心正文', prose)

    def test_atomic_importance_follows_priority_default_2(self):
        from worker import review_cards
        base = {'id': 'd' * 32, 'title': '标题', 'kind': '概念', 'sources': '[]'}
        self.assertEqual(review_cards._importance({**base, 'priority': 2}), 'supporting')
        self.assertEqual(review_cards._importance({**base, 'priority': 1}), 'background')
        self.assertEqual(review_cards._importance({**base, 'priority': 3}), 'core')
        self.assertEqual(review_cards._importance(base), 'supporting', 'missing priority falls back to the kind heuristic')
        self.assertEqual(review_cards._importance({**base, 'kind': '机制'}), 'core')
        self.assertEqual(review_cards._importance({**base, 'kind': '实验'}), 'background')
        self.assertEqual(review_cards._importance({**base, 'kind': '实验', 'important': 1}), 'core')

    def test_atomic_generate_keeps_a_user_starred_legacy_card_core(self):
        from worker import review_cards
        content = json.dumps({'type': 'doc', 'content': [
            {'type': 'heading', 'attrs': {'level': 2}, 'content': [{'type': 'text', 'text': '工作机制'}]},
            {'type': 'paragraph', 'content': [{'type': 'text', 'text': '首先钠离子结合，随后 ATP 水解使泵磷酸化，最后构象改变并把钠泵出、钾泵入。'}]},
            {'type': 'paragraph', 'content': [{'type': 'text', 'text': '该过程消耗 ATP，每循环转运 3 个钠离子和 2 个钾离子。'}]},
        ]}, ensure_ascii=False)
        starred = 'e' * 32
        plain = 'f' * 32
        with self.s.db:
            for block_id, position in ((starred, 0), (plain, 1)):
                self.s.db.execute('INSERT INTO blocks VALUES(?,?,?,?,?,?,?,?,?,?)',
                    (block_id, self.lesson, '钠钾泵', '实验', content, '[]', position, 1, 0, '2026-11-09'))
            self.s.db.execute('INSERT INTO block_flags(block_id,important) VALUES(?,1)', (starred,))
            self.s.db.execute('INSERT INTO card_metadata(block_id,section,topic_key,textbook_section,priority) VALUES(?,?,?,?,?)',
                (plain, '课堂知识', 'topic-2', '', 2))
        review_cards.generate(self.s, self.lesson)
        items = review_cards.list_items(self.s, lesson_id=self.lesson, ensure=False)
        starred_items = [item for item in items if item['blockId'] == starred]
        plain_items = [item for item in items if item['blockId'] == plain]
        self.assertTrue(starred_items)
        self.assertTrue(plain_items)
        self.assertTrue(all(item['importance'] == 'core' for item in starred_items))
        self.assertTrue(all(item['importance'] == 'supporting' for item in plain_items))

