import hashlib
import json
import tempfile
import unittest
from pathlib import Path

from docx import Document
from worker.main import Store


class MaterialRolesTests(unittest.TestCase):
    def setUp(self):
        parent = Path(__file__).resolve().parents[1] / '.test-artifacts'
        self.temp = tempfile.TemporaryDirectory(dir=parent)
        self.root = Path(self.temp.name)
        self.store = Store(self.root / 'library')
        course = self.store.create_course('资料用途验证')
        self.lesson = self.store.create_lesson(course['id'], '膜运输')

    def tearDown(self):
        self.store.db.close()
        self.temp.cleanup()

    def source(self, name, text):
        path = self.root / name
        if path.suffix == '.docx':
            doc = Document()
            doc.add_paragraph(text)
            doc.save(path)
        elif path.suffix == '.pdf':
            from pypdf import PdfWriter
            from pypdf.generic import DictionaryObject, NameObject, DecodedStreamObject
            writer = PdfWriter();page = writer.add_blank_page(600, 400)
            font = DictionaryObject({NameObject('/Type'):NameObject('/Font'), NameObject('/Subtype'):NameObject('/Type1'), NameObject('/BaseFont'):NameObject('/Helvetica')})
            page[NameObject('/Resources')] = DictionaryObject({NameObject('/Font'):DictionaryObject({NameObject('/F1'):font})})
            stream = DecodedStreamObject();stream.set_data(b'BT /F1 12 Tf 20 350 Td (Membrane transport and energy.) Tj ET')
            page[NameObject('/Contents')] = writer._add_object(stream)
            writer.write(path)
        else:
            path.write_text(text, encoding='utf8')
        material = self.store.import_material(self.lesson['id'], path)['materials'][-1]
        for span in material['segments']:
            self.store.confirm_segment(span['id'], span['version'])
        return material

    def call(self, method, **params):
        return self.store.dispatch(method, params)

    def role(self, material):
        return next(m for m in self.store.lesson(self.lesson['id'])['materials'] if m['id'] == material['id'])['materialRole']

    def assign(self, material, role):
        return self.call('material.role_set', materialId=material['id'], role=role, expectedVersion=self.role(material)['version'])

    def audio(self, name='课堂录音.m4a'):
        path = self.root / name
        path.write_bytes(b'fixture audio, no transcription request')
        return self.store.import_material(self.lesson['id'], path)['materials'][-1]

    def test_textbook_word_is_reference_in_the_same_lesson_as_a_transcript(self):
        lecture = self.source('课堂转写.txt', '同学们，今天我们讲被动运输，接下来比较运输方向。')
        textbook = self.source('细胞生物学教材.docx', '第六章 膜运输。本章还介绍蛋白质分选等延伸内容。')
        snap = self.store.dispatch('cloud.snapshot', dict(action='notes', lessonId=self.lesson['id'], automaticNotes=True))
        roles = {e['id']: e['role'] for e in snap['evidence']}
        self.assertEqual(roles[lecture['segments'][0]['id']], 'lecture')
        self.assertEqual(roles[textbook['segments'][0]['id']], 'reference', '教材的 Word 格式不应使它变成课堂讲授范围')

    def test_automatic_purpose_is_independent_of_text_or_pdf_file_format(self):
        for name in ['课堂转写.pdf', '录音分享原文.docx', '课堂转写.md']:
            with self.subTest(name=name):
                self.assertEqual(self.role(self.source(name, '这是今天课堂的实际转写。'))['role'], 'lecture')
        for name in ['教材.docx', '教材.txt', '课堂课件.pdf', '课堂笔记.md']:
            with self.subTest(name=name):
                self.assertEqual(self.role(self.source(name, '这是核对课堂所用的参考内容。'))['role'], 'reference')

    def test_generic_text_is_not_a_lecture_merely_because_it_has_text_format(self):
        generic = self.source('资料.docx', '被动运输不直接消耗代谢能量。')
        self.assertEqual(self.role(generic)['role'], 'reference')
        self.assertEqual(self.role(generic)['basis'], 'uncertain')
        with self.assertRaisesRegex(ValueError, '当前只有参考资料'):
            self.call('notes.request', lessonId=self.lesson['id'])
        self.assign(generic, 'lecture')
        self.assertEqual(self.call('notes.request', lessonId=self.lesson['id'])['state'], 'preparing')

    def test_courseware_authority_is_separate_from_audio_transcript_role(self):
        self.source('课堂转写.txt','今天比较膜运输的方向。')
        slides=self.source('第四章PPT.pdf','本课课件。')
        textbook=self.source('教材.pdf','参考教材。')
        self.assertEqual(self.role(slides)['contentAuthority'],'reference','auto must not guess courseware')
        self.assertEqual(self.role(textbook)['contentAuthority'],'reference','auto must not guess textbook')
        self.assign(slides,'courseware')
        self.assign(textbook,'textbook')
        self.assertEqual(self.role(slides)['contentAuthority'],'courseware')
        self.assertEqual(self.role(textbook)['contentAuthority'],'textbook')
        snap=self.call('cloud.snapshot',action='notes',lessonId=self.lesson['id'],automaticNotes=True)
        self.assertEqual(snap['classroomMaterialsVersion'],1)
        self.assertEqual(snap['cardOrganizationVersion'],1)
        self.assertEqual(next(e for e in snap['evidence'] if e['materialId']==slides['id'])['contentAuthority'],'courseware')

    def test_explicit_textbook_role_supplies_structure_without_extending_scope(self):
        self.source('课堂转写.txt','今天比较膜运输的方向。')
        book=self.source('第04章 物质的跨膜运输.pdf','第一节 膜转运蛋白。')
        self.assign(book,'textbook')
        role=self.role(book)
        self.assertEqual(role['role'],'textbook')
        self.assertEqual(role['contentAuthority'],'textbook')
        self.assertEqual(role['displayRole'],'textbook')
        self.assertTrue(role['use']['order'])
        self.assertTrue(role['use']['terms'])
        self.assertFalse(role['use']['scope'])
        self.assertFalse(role['use']['enrichment'])
        self.assertEqual(role['scope']['mode'],'whole')

    def test_recognized_page_is_only_a_supplement_and_checked_on_save(self):
        self.source('课堂转写.txt', '今天比较膜运输的方向。')
        slides = self.source('第四章PPT.pdf', '本课课件。')
        self.assign(slides, 'courseware')
        pid = slides['segments'][0]['id']
        with self.store.db:
            self.store.db.execute('UPDATE segments SET reviewed=0 WHERE id=?',(pid,))
            self.store.db.execute('UPDATE pdf_pages SET recognized=1 WHERE segment_id=?',(pid,))
        snap = self.call('cloud.snapshot',action='notes',lessonId=self.lesson['id'],automaticNotes=True)
        self.assertNotIn(pid, [e['id'] for e in snap['evidence']])
        self.assertEqual([e['id'] for e in snap['referenceEvidence']], [pid])
        sid = snap['evidence'][0]['id']
        pair = dict(kind='figure',pageId=pid,lectureQuote='膜运输的方向',pageQuote='Membrane',sourceId=sid,location='伪造页码',reason='对比方向')
        card = dict(key='n1',title='膜运输',kind='机制',text='比较膜运输的方向。',sourceIds=[sid],
                    checks=[pair,dict(pair,pageQuote='不存在的片段')])
        result = dict(blocks=[card],summary=[dict(title='总结',text='膜运输方向。',sourceIds=[sid])])
        quote = self.call('cloud.quote',snapshot=snap,model='fixture',reserved=.1)
        self.call('cloud.claim',id=quote['id'])
        self.call('cloud.finish',id=quote['id'],result=result,cost=.01)
        self.call('cloud.adopt',id=quote['id'])
        self.store.card_context.build(self.store,self.lesson['id'])
        lesson = self.store.lesson(self.lesson['id'])
        block = lesson['blocks'][0]
        text = self.store.document_text(block['content'])
        self.assertIn('第四章PPT.pdf',text)
        self.assertNotIn('伪造页码',text)
        self.assertNotIn('不存在的片段',text)
        self.assertEqual(lesson['cardContext'][block['id']]['pages'][0]['method'],'quote')
        pack = self.call('cloud.snapshot',action='review_pack',lessonId=self.lesson['id'])
        self.assertNotIn('Membrane',pack['blocks'][0]['text'])
        self.assign(slides,'reference')
        with self.assertRaisesRegex(ValueError,'用途已变化'):
            self.store.cloud_store.check_snapshot(self.store,snap)

    def test_changing_content_authority_invalidates_the_old_snapshot_even_when_role_stays_reference(self):
        self.source('课堂转写.txt','今天比较膜运输的方向。')
        slides=self.source('第四章PPT.pdf','本课课件。')
        self.assign(slides,'courseware')
        snap=self.call('cloud.snapshot',action='notes',lessonId=self.lesson['id'],automaticNotes=True)
        before=self.role(slides)
        self.assign(slides,'reference')
        self.assertEqual(self.role(slides)['role'],before['role'])
        self.assertEqual(self.role(slides)['contentAuthority'],'reference')
        self.assertGreater(self.role(slides)['scopeVersion'],before['scopeVersion'])
        with self.assertRaisesRegex(ValueError,'用途已变化'):self.store.material_roles.snapshot_valid(self.store,snap)

    def test_observation_receipts_are_reused_only_for_unchanged_active_source(self):
        import hashlib
        source=self.source('第四章PPT.pdf','本课课件。')['segments'][0]
        text=self.store.review_store.source_view(self.store,self.store.exists('segments',source['id']))
        params=dict(key='a'*64,kind='courseware-observation',dependencies=[dict(id=source['id'],hash=hashlib.sha256(text.encode()).hexdigest())],value=dict(observationComplete=True,facts=[dict(id='f1',kind='axis',text='图中横轴为时间。',visibleText='time')]))
        self.assertTrue(self.call('evidence.write',**params)['saved'])
        self.assertEqual(len(self.call('evidence.figure_receipts',sourceId=source['id'])),1)
        self.store.save_segment(source['id'],text+' 版本变化',source['version'])
        self.assertEqual(self.call('evidence.figure_receipts',sourceId=source['id']),[])

    def test_spoken_original_cues_survive_normalization_of_the_corrected_text(self):
        material = self.source('资料.docx', '同学们，今天我们来看膜运输，大家看这个方向。')
        self.assertEqual(self.role(material)['role'], 'lecture')
        span = material['segments'][0]
        self.store.save_segment(span['id'], '膜运输包括不同的方向和能量来源。', span['version'])
        self.assertEqual(self.role(material)['role'], 'lecture')

    def test_one_recording_and_one_textbook_are_not_automatically_paired(self):
        self.audio()
        textbook = self.source('教材.docx', '教材中的参考内容和课后习题。')
        result = self.call('review.match_audio', lessonId=self.lesson['id'])
        self.assertFalse(next(m for m in result['materials'] if m['id'] == textbook['id'])['linkedAudioId'])
        self.assertEqual(self.role(textbook)['role'], 'reference')

    def test_pairing_chooses_the_transcript_and_never_the_textbook(self):
        audio = self.audio()
        textbook = self.source('教材.docx', '本章学习目标与习题。')
        lecture = self.source('课堂分享原文.docx', '同学们，今天我们讲运输方向。')
        data = self.call('review.match_audio', lessonId=self.lesson['id'])
        linked = {m['id']: m['linkedAudioId'] for m in data['materials']}
        self.assertEqual(linked[lecture['id']], audio['id'])
        self.assertFalse(linked[textbook['id']])

    def test_an_old_or_manual_audio_link_does_not_turn_a_reference_into_a_lecture(self):
        audio = self.audio()
        textbook = self.source('教材.docx', '本章课后习题：思考膜运输机制。')
        self.call('review.audio_link', materialId=textbook['id'], audioId=audio['id'])
        self.assertEqual(self.role(textbook)['role'], 'reference')
        with self.assertRaisesRegex(ValueError, '课堂转写'):
            self.call('cloud.snapshot', action='assignments', lessonId=self.lesson['id'])
        with self.assertRaises(ValueError):
            self.call('cloud.snapshot', action='focus', lessonId=self.lesson['id'])

    def test_a_linked_word_transcript_can_still_generate_and_adopt_recording_focus(self):
        audio=self.audio()
        lecture=self.source('课堂转写.docx', '这是重点，反复强调能量来源。')
        self.call('review.audio_link', materialId=lecture['id'], audioId=audio['id'])
        snap=self.call('cloud.snapshot', action='focus', lessonId=self.lesson['id'])
        quote=self.call('cloud.quote', snapshot=snap, model='fixture', reserved=.1)
        self.call('cloud.claim', id=quote['id'])
        result=dict(focus=[dict(title='课堂重点',text='比较能量来源。',detail='老师强调。',quote='这是重点，反复强调能量来源。',sourceIds=[lecture['segments'][0]['id']])])
        finished=self.call('cloud.finish', id=quote['id'],cost=.01,result=result)
        self.assertEqual(finished['status'],'completed',finished['error'])
        self.assertTrue(self.call('cloud.adopt', id=quote['id'])['adopted'])

    def test_changing_lecture_purpose_invalidates_paid_homework_and_focus_drafts(self):
        audio=self.audio()
        lecture=self.source('课堂转写.txt', '这是重点。课后完成第一题，下周交。')
        self.call('review.audio_link', materialId=lecture['id'], audioId=audio['id'])
        jobs=[]
        for action,field in [('assignments','assignments'),('focus','focus')]:
            snap=self.call('cloud.snapshot',action=action,lessonId=self.lesson['id'])
            quote=self.call('cloud.quote',snapshot=snap,model='fixture',reserved=.1)
            self.call('cloud.claim',id=quote['id'])
            item=dict(title='老师要求',text='完成课堂任务。',detail='按老师原话。',quote='这是重点。课后完成第一题，下周交。',sourceIds=[lecture['segments'][0]['id']])
            self.call('cloud.finish',id=quote['id'],cost=.01,result={field:[item]})
            jobs.append(quote['id'])
        self.assign(lecture,'reference')
        for job_id in jobs:
            job=self.call('cloud.job',id=job_id)
            self.assertTrue(job['stale'])
            self.assertEqual(job['cost'],.01)
            with self.assertRaisesRegex(ValueError,'用途已变化'):self.call('cloud.adopt',id=job_id)
        self.assertEqual(self.call('study.list',lessonId=self.lesson['id']),[])

    def test_adopted_homework_is_retained_but_marked_stale_after_purpose_changes(self):
        lecture=self.source('课堂转写.txt','课后完成第一题，下周交。')
        snap=self.call('cloud.snapshot',action='assignments',lessonId=self.lesson['id'])
        quote=self.call('cloud.quote',snapshot=snap,model='fixture',reserved=.1)
        self.call('cloud.claim',id=quote['id'])
        item=dict(title='老师作业',text='完成第一题。',detail='下周交。',quote='课后完成第一题，下周交。',sourceIds=[lecture['segments'][0]['id']])
        self.call('cloud.finish',id=quote['id'],cost=.01,result=dict(assignments=[item]))
        self.call('cloud.adopt',id=quote['id'])
        before=self.call('study.list',lessonId=self.lesson['id'])[0]
        self.assertFalse(before['stale'])
        self.assign(lecture,'reference')
        after=self.call('study.list',lessonId=self.lesson['id'])[0]
        self.assertTrue(after['stale'])
        self.assertEqual(after['id'],before['id'])
        self.assertEqual(after['text'],before['text'])

    def test_manual_reference_choice_wins_over_lecture_filename_and_binding_after_restart(self):
        audio = self.audio()
        material = self.source('课堂转写.docx', '实际作为参考的文字。')
        self.assign(material, 'reference')
        self.call('review.audio_link', materialId=material['id'], audioId=audio['id'])
        original = [(s['id'], s['text'], s['version']) for s in material['segments']]
        self.store.db.close()
        self.store = Store(self.root / 'library')
        self.assertEqual(self.role(material)['role'], 'reference')
        current = next(m for m in self.store.lesson(self.lesson['id'])['materials'] if m['id'] == material['id'])
        self.assertEqual([(s['id'], s['text'], s['version']) for s in current['segments']], original)
        self.assertEqual(self.call('cloud.list'), [])

    def test_role_change_invalidates_a_selected_source_but_keeps_received_result_and_cost(self):
        lecture = self.source('课堂转写.txt', '课堂解释被动运输与能量来源。')
        task = self.call('notes.request', lessonId=self.lesson['id'])
        snap = self.call('cloud.snapshot', action='notes', notesTaskId=task['id'])
        quote = self.call('cloud.quote', snapshot=snap, model='fixture', reserved=.1)
        self.call('cloud.claim', id=quote['id'])
        self.assign(lecture, 'reference')
        with self.assertRaisesRegex(ValueError, '用途已变化'):
            self.call('cloud.check', id=quote['id'])
        sid = lecture['segments'][0]['id']
        self.call('cloud.finish', id=quote['id'], cost=.01, result=dict(blocks=[dict(title='运输', kind='概念', text='已收到的结果。', sourceIds=[sid])], summary=[dict(title='摘要', text='保留摘要。', sourceIds=[sid])]))
        with self.assertRaisesRegex(ValueError, '用途已变化'):
            self.call('notes.settle', taskId=task['id'])
        job = self.call('cloud.job', id=quote['id'])
        self.assertEqual(job['cost'], .01)
        self.assertTrue(job['result'])
        self.assertTrue(job['stale'])
        self.assertFalse(job['adopted'])

    def test_role_change_for_an_unselected_pending_file_does_not_invalidate_a_task(self):
        self.source('课堂转写.txt', '课堂解释被动运输与能量来源。')
        path = self.root / '未处理.docx'
        doc = Document();doc.add_paragraph('尚未处理的资料。');doc.save(path)
        pending = self.store.import_material(self.lesson['id'], path)['materials'][-1]
        task = self.call('notes.request', lessonId=self.lesson['id'])
        snap = self.call('cloud.snapshot', action='notes', notesTaskId=task['id'])
        quote = self.call('cloud.quote', snapshot=snap, model='fixture', reserved=.1)
        self.call('cloud.claim', id=quote['id'])
        self.assign(pending, 'lecture')
        self.assertTrue(self.call('cloud.check', id=quote['id']))

    def test_courseware_only_mode_allows_a_lesson_without_lecture(self):
        courseware = self.source('课堂课件.pdf', '本课课件介绍膜运输的方向和能量。')
        self.assign(courseware, 'courseware')
        self.call('lesson.mode_set', lessonId=self.lesson['id'], mode='courseware')
        snap = self.call('cloud.snapshot', action='notes', lessonId=self.lesson['id'], automaticNotes=True)
        self.assertTrue(snap.get('coursewareOnly'))
        evidence = [e for e in snap['evidence'] if e['materialId'] == courseware['id']]
        self.assertTrue(evidence)
        self.assertTrue(all(e['role'] == 'lecture' and e.get('coursewareOnly') for e in evidence))
        self.assertEqual(self.call('notes.request', lessonId=self.lesson['id'])['state'], 'preparing')
        self.call('lesson.mode_set', lessonId=self.lesson['id'], mode='classroom')
        with self.assertRaisesRegex(ValueError, '课堂转写'):
            self.call('cloud.snapshot', action='notes', lessonId=self.lesson['id'], automaticNotes=True)

    def test_transcript_report_compares_lectures_and_primary_choice_is_exclusive(self):
        first = self.source('课堂转写A.txt', '今天讲被动运输和运输方向。')
        second = self.source('课堂转写B.txt', '今天讲主动运输和能量来源，内容更完整。')
        report = self.store.lesson(self.lesson['id'])['transcriptReport']
        self.assertEqual({item['materialId'] for item in report}, {first['id'], second['id']})
        chosen = self.call('lesson.primary_set', lessonId=self.lesson['id'], materialId=second['id'])
        rows = {item['materialId']: item for item in chosen['transcriptReport']}
        self.assertTrue(rows[second['id']]['primary'])
        self.assertFalse(rows[first['id']]['primary'])
        self.assertTrue(rows[second['id']]['recommended'])

    def test_lesson_duration_drives_the_card_target(self):
        lesson = self.call('lesson.duration_set', lessonId=self.lesson['id'], minutes=100)
        self.assertEqual(lesson['durationMinutes'], 100)
        self.assertEqual(lesson['cardTarget'], {'min': 12, 'max': 16})

    def test_hybrid_mode_uses_courseware_as_skeleton_and_keeps_recording(self):
        lecture = self.source('课堂转写.txt', '老师补充说明膜运输的能量来源。')
        courseware = self.source('课堂课件.pdf', '课件页面：膜运输的分类和方向。')
        self.assign(courseware, 'courseware')
        self.call('lesson.mode_set', lessonId=self.lesson['id'], mode='hybrid')
        snap = self.call('cloud.snapshot', action='notes', lessonId=self.lesson['id'], automaticNotes=True)
        self.assertTrue(snap.get('hybrid'))
        self.assertFalse(snap.get('coursewareOnly'))
        evidence = {item['materialId']: item for item in snap['evidence']}
        self.assertTrue(evidence[courseware['id']].get('skeleton'))
        self.assertEqual(evidence[courseware['id']]['role'], 'lecture')
        self.assertEqual(evidence[lecture['id']]['role'], 'lecture')
        self.assertEqual(self.call('notes.request', lessonId=self.lesson['id'])['state'], 'preparing')

    def test_docx_headings_create_section_metadata_without_changing_text(self):
        from docx import Document
        self.source('课堂转写.txt', '今天比较膜运输的方向。')
        path = self.root / '分节教材.docx'
        doc = Document()
        doc.add_heading('第一章 膜运输', level=1)
        doc.add_paragraph('本章介绍被动运输和主动运输。')
        doc.add_paragraph('')
        doc.add_heading('第二章 能量来源', level=1)
        doc.add_paragraph('本章比较不同运输方式的能量来源。')
        doc.save(path)
        material = self.store.import_material(self.lesson['id'], path)['materials'][-1]
        for span in material['segments']:
            self.store.confirm_segment(span['id'], span['version'])
        rows = self.store.rows('SELECT section_title,section_index FROM segment_sections WHERE segment_id IN (SELECT id FROM segments WHERE material_id=?) ORDER BY section_index', (material['id'],))
        self.assertEqual([row['section_title'] for row in rows], ['第一章 膜运输', '第二章 能量来源'])
        snap = self.call('cloud.snapshot', action='notes', lessonId=self.lesson['id'], automaticNotes=True)
        sections = [e.get('sectionTitle') for e in snap['evidence'] if e['materialId'] == material['id']]
        self.assertIn('第一章 膜运输', sections)
        self.assertIn('第二章 能量来源', sections)

    def test_ignored_material_never_enters_the_snapshot(self):
        self.source('课堂转写.txt', '今天比较膜运输的方向。')
        slides = self.source('第四章PPT.pdf', '本课课件。')
        self.assign(slides, 'ignore')
        role = self.role(slides)
        self.assertEqual(role['role'], 'ignore')
        self.assertEqual(role['displayRole'], 'ignore')
        snap = self.call('cloud.snapshot', action='notes', lessonId=self.lesson['id'], automaticNotes=True)
        self.assertFalse([e for e in snap['evidence'] if e['materialId'] == slides['id']])

    def test_usage_contract_and_page_scope_are_persisted(self):
        from pypdf import PdfWriter
        from pypdf.generic import DictionaryObject, NameObject, DecodedStreamObject
        self.source('课堂转写.txt', '今天比较膜运输的方向。')
        path = self.root / '三页课件.pdf'
        writer = PdfWriter()
        for index in range(3):
            page = writer.add_blank_page(600, 400)
            font = DictionaryObject({NameObject('/Type'): NameObject('/Font'), NameObject('/Subtype'): NameObject('/Type1'), NameObject('/BaseFont'): NameObject('/Helvetica')})
            page[NameObject('/Resources')] = DictionaryObject({NameObject('/Font'): DictionaryObject({NameObject('/F1'): font})})
            stream = DecodedStreamObject(); stream.set_data(f'BT /F1 12 Tf 20 350 Td (Page {index + 1} membrane transport.) Tj ET'.encode())
            page[NameObject('/Contents')] = writer._add_object(stream)
        writer.write(path)
        material = self.store.import_material(self.lesson['id'], path)['materials'][-1]
        for span in material['segments']:
            self.store.confirm_segment(span['id'], span['version'])
        before = self.role(material)
        updated = self.call('material.role_set', materialId=material['id'], role='courseware',
                            use=dict(terms=True, figures=False, tables=False, examples=False, exercises=False, enrichment=False, scope=False, order=False),
                            scope=dict(mode='pages', pages=[2], chapters=[], topicKeys=[]),
                            primary=False, note='只用第 2 页', expectedVersion=before['version'])
        role = next(m for m in updated['materials'] if m['id'] == material['id'])['materialRole']
        self.assertEqual(role['displayRole'], 'courseware')
        self.assertEqual(role['use']['terms'], True)
        self.assertEqual(role['use']['figures'], False)
        self.assertEqual(role['scope']['mode'], 'pages')
        self.assertEqual(role['scope']['pages'], [2])
        self.assertEqual(role['note'], '只用第 2 页')
        snap = self.call('cloud.snapshot', action='notes', lessonId=self.lesson['id'], automaticNotes=True)
        evidence = [e for e in snap['evidence'] if e['materialId'] == material['id']]
        self.assertEqual(len(evidence), 1)
        self.assertIn('第 2 页', evidence[0]['location'])
        self.assertEqual(evidence[0]['usage']['figures'], False)

    def test_all_usage_boxes_off_excludes_material_without_changing_its_role(self):
        self.source('课堂转写.txt', '今天比较膜运输的方向。')
        slides = self.source('第四章PPT.pdf', '本课课件。')
        before = self.role(slides)
        self.call('material.role_set', materialId=slides['id'], role='courseware',
                  use=dict(scope=False, order=False, terms=False, figures=False, tables=False,
                           examples=False, exercises=False, enrichment=False),
                  expectedVersion=before['version'])
        self.assertEqual(self.role(slides)['displayRole'], 'courseware')
        snap = self.call('cloud.snapshot', action='notes', lessonId=self.lesson['id'], automaticNotes=True)
        self.assertFalse([e for e in snap['evidence'] if e['materialId'] == slides['id']])

    def test_excluded_page_is_not_sent_to_generation(self):
        from pypdf import PdfWriter
        from pypdf.generic import DictionaryObject, NameObject, DecodedStreamObject
        self.source('课堂转写.txt', '今天比较膜运输的方向。')
        path = self.root / '三页课件排除.pdf'
        writer = PdfWriter()
        for index in range(3):
            page = writer.add_blank_page(600, 400)
            font = DictionaryObject({NameObject('/Type'): NameObject('/Font'), NameObject('/Subtype'): NameObject('/Type1'), NameObject('/BaseFont'): NameObject('/Helvetica')})
            page[NameObject('/Resources')] = DictionaryObject({NameObject('/Font'): DictionaryObject({NameObject('/F1'): font})})
            stream = DecodedStreamObject(); stream.set_data(f'BT /F1 12 Tf 20 350 Td (Page {index + 1} membrane transport.) Tj ET'.encode())
            page[NameObject('/Contents')] = writer._add_object(stream)
        writer.write(path)
        material = self.store.import_material(self.lesson['id'], path)['materials'][-1]
        for span in material['segments']:
            self.store.confirm_segment(span['id'], span['version'])
        before = self.role(material)
        updated = self.call('material.role_set', materialId=material['id'], role='courseware',
                            scope=dict(mode='whole', pages=[], chapters=[], topicKeys=[], excludedPages=[2]),
                            expectedVersion=before['version'])
        role = next(m for m in updated['materials'] if m['id'] == material['id'])['materialRole']
        self.assertEqual(role['scope']['excludedPages'], [2])
        snap = self.call('cloud.snapshot', action='notes', lessonId=self.lesson['id'], automaticNotes=True)
        locations = [e['location'] for e in snap['evidence'] if e['materialId'] == material['id']]
        self.assertEqual(len(locations), 2)
        self.assertFalse(any('第 2 页' in location for location in locations))

    def test_notes_use_all_lecture_recordings_even_when_a_primary_is_set(self):
        first = self.source('课堂转写A.txt', '今天讲被动运输和运输方向。')
        second = self.source('课堂转写B.txt', '今天还讲到主动运输和能量来源。')
        before = self.role(first)
        self.call('material.role_set', materialId=first['id'], role='lecture', primary=True,
                  expectedVersion=before['version'])
        snap = self.call('cloud.snapshot', action='notes', lessonId=self.lesson['id'], automaticNotes=True)
        lecture_ids = {e['id'] for e in snap['evidence'] if e['role'] == 'lecture'}
        self.assertEqual(lecture_ids, {s['id'] for s in first['segments']} | {s['id'] for s in second['segments']},
                         'audio-only lessons can contain several recordings of the same class')

    def test_invalid_choices_and_stale_updates_are_rejected(self):
        material = self.source('资料.txt', '参考内容。')
        with self.assertRaises(ValueError):
            self.assign(material, 'text')
        self.assign(material, 'lecture')
        with self.assertRaisesRegex(ValueError, '用途已变化'):
            self.call('material.role_set', materialId=material['id'], role='reference', expectedVersion=0)

    def test_making_the_same_effective_purpose_explicit_does_not_invalidate_a_task(self):
        lecture=self.source('课堂转写.txt', '课堂讲授运输方式。')
        task=self.call('notes.request', lessonId=self.lesson['id'])
        snap=self.call('cloud.snapshot', action='notes', notesTaskId=task['id'])
        quote=self.call('cloud.quote', snapshot=snap, model='fixture', reserved=.1)
        self.call('cloud.claim', id=quote['id'])
        before=self.store.pipeline_store.notes_fingerprint(self.store,self.lesson['id'])
        self.assign(lecture, 'lecture')
        self.assertTrue(self.call('cloud.check', id=quote['id']))
        self.assertEqual(before,self.store.pipeline_store.notes_fingerprint(self.store,self.lesson['id']))

    def test_upgrading_fingerprints_does_not_schedule_or_charge_existing_notes(self):
        material = self.source('课堂转写.txt', '课堂讲授运输方式。')
        old = hashlib.sha256(json.dumps(self.store.pipeline_store.notes_segments(self.store, self.lesson['id']), ensure_ascii=False, sort_keys=True).encode()).hexdigest()
        with self.store.db:
            self.store.db.execute("INSERT OR REPLACE INTO lesson_notes_pipeline VALUES(?,'ready',?,NULL,NULL,'legacy')", (self.lesson['id'], old))
            self.store.db.execute("INSERT OR REPLACE INTO material_pipeline(material_id,state,updated) VALUES(?,'ready','legacy')", (material['id'],))
            self.store.db.execute("DELETE FROM settings WHERE key='material_roles_v0312'")
            self.store.db.execute('DROP TABLE material_roles')
            self.store.db.execute('PRAGMA user_version=3')
        self.store.db.close()
        self.store = Store(self.root / 'library')
        self.assertEqual(self.call('notes.next'), None)
        self.assertEqual(self.call('cloud.list'), [])
        self.assertTrue(list((self.root / 'library/backups').glob('before-material-roles-*.sqlite3')))
        self.assertEqual(self.store.db.execute('PRAGMA user_version').fetchone()[0],4)

    def test_old_misclassified_results_are_marked_stale_and_cannot_be_reused_for_refinement(self):
        lecture = self.source('课堂转写.txt', '课堂讲授运输方式。')
        textbook = self.source('教材.docx', '本章包含课外延伸内容。')
        task = self.call('notes.request', lessonId=self.lesson['id'])
        snap = self.call('cloud.snapshot', action='notes', notesTaskId=task['id'])
        quote = self.call('cloud.quote', snapshot=snap, model='fixture', reserved=.1)
        self.call('cloud.claim', id=quote['id'])
        ids = [lecture['segments'][0]['id'], textbook['segments'][0]['id']]
        result = dict(blocks=[dict(title='保留的卡片', kind='概念', text='已有正文不自动改写。', sourceIds=ids)], summary=[dict(title='摘要', text='已有摘要。', sourceIds=ids)])
        self.call('cloud.finish', id=quote['id'], cost=.01, result=result)
        self.call('notes.settle', taskId=task['id'])
        block = self.store.lesson(self.lesson['id'])['blocks'][0]
        self.call('card.annotation_add', blockId=block['id'], text='个人补充必须保留。')
        # Reproduce a 0.3.11 job that called every text file a lecture.
        old = json.loads(self.call('cloud.internal', id=quote['id'])['snapshot'])
        for evidence in old['evidence']:
            evidence['role']='lecture';evidence.pop('roleVersion', None)
        with self.store.db:
            self.store.db.execute('UPDATE cloud_jobs SET snapshot=? WHERE id=?', (json.dumps(old), quote['id']))
            self.store.db.execute("DELETE FROM settings WHERE key='material_roles_v0312'")
        self.store.db.close();self.store = Store(self.root / 'library')
        preserved = self.store.lesson(self.lesson['id'])['blocks'][0]
        self.assertTrue(preserved['source_stale'])
        self.assertEqual(preserved['content'], block['content'])
        self.assertEqual(preserved['annotations'][0]['text'], '个人补充必须保留。')
        with self.assertRaisesRegex(ValueError, '用途已变化'):
            self.call('cloud.snapshot', action='notes', lessonId=self.lesson['id'], automaticNotes=True, refineJobId=quote['id'])
        self.assertEqual(len(self.call('cloud.list')), 1)


if __name__ == '__main__':
    unittest.main()

    def test_multiple_recordings_are_ordered_by_textbook_section_then_content_cues(self):
        early = self.source('课堂A.txt', '这一部分先讲基础。大家先休息一下，我们回来再看。')
        late = self.source('课堂B.txt', '树突细胞和T细胞接着讲。没有问题，我们就下课。')
        self.assign(early, 'lecture')
        self.assign(late, 'lecture')
        for material, index in ((early, 0), (late, 1)):
            for span in material['segments']:
                self.store.db.execute('INSERT OR REPLACE INTO segment_sections VALUES(?,?,?)', (span['id'], '第二节 免疫应答', index))
        materials = self.store.lesson(self.lesson['id'])['materials']
        ordered = self.store.cloud_store.ordered_materials(self.store, materials)
        lecture_ids = [m['id'] for m in ordered if m['materialRole']['role'] == 'lecture']
        self.assertEqual(lecture_ids, [early['id'], late['id']], 'textbook section index decides the order')
        # Same section: an opening cue plus a mid-lecture break comes before a recording that ends the class.
        for span in early['segments']:
            self.store.db.execute('UPDATE segment_sections SET section_index=0 WHERE segment_id=?', (span['id'],))
        for span in late['segments']:
            self.store.db.execute('UPDATE segment_sections SET section_index=0 WHERE segment_id=?', (span['id'],))
        early_seq = self.store.cloud_store.lecture_sequence(self.store, early)
        late_seq = self.store.cloud_store.lecture_sequence(self.store, late)
        self.assertLess(early_seq, late_seq)

    def test_audio_lecture_keeps_its_textbook_section_in_note_evidence(self):
        lecture = self.source('课堂录音转写.txt', '今天讲膜运输的基本方式。')
        self.assign(lecture, 'lecture')
        self.store.db.execute("UPDATE materials SET kind='audio' WHERE id=?", (lecture['id'],))
        span = lecture['segments'][0]
        self.store.db.execute('INSERT OR REPLACE INTO segment_sections VALUES(?,?,?)', (span['id'], '第一节 膜转运蛋白', 0))
        snap = self.call('cloud.snapshot', action='notes', lessonId=self.lesson['id'], automaticNotes=True)
        source = next(e for e in snap['evidence'] if e['id'] == span['id'])
        self.assertEqual(source['sectionTitle'], '第一节 膜转运蛋白')
