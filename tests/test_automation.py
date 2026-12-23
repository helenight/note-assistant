import json
import tempfile
import unittest
from pathlib import Path
from pptx import Presentation
from pptx.util import Inches
from worker.main import Store, text_document, document_text, render_html, render_markdown, validate_document


class AutomationTests(unittest.TestCase):
    def setUp(self):
        base=Path(__file__).resolve().parents[1]/'.test-artifacts';base.mkdir(exist_ok=True)
        self.temp=tempfile.TemporaryDirectory(dir=base);self.root=Path(self.temp.name);self.store=Store(self.root/'library')
        course=self.store.create_course('动物生理学');self.lesson=self.store.create_lesson(course['id'],'自动整理')
        path=self.root/'课堂.txt';path.write_text('传地信息。Ca2+。机制数值不明确。',encoding='utf-8')
        self.material=self.store.import_material(self.lesson['id'],path)['materials'][-1]
    def tearDown(self):self.store.db.close();self.temp.cleanup()
    def call(self,method,**p):return self.store.dispatch(method,p)
    def current(self):return next(m for m in self.store.lesson(self.lesson['id'])['materials'] if m['id']==self.material['id'])
    def quote(self,action,result,automatic=True,hands_free=False):
        snap=self.call('cloud.snapshot',action=action,materialId=self.material['id'],automatic=automatic,handsFree=hands_free)
        q=self.call('cloud.quote',snapshot=snap,reserved=.1,model='fixture');self.call('cloud.claim',id=q['id']);job=self.call('cloud.finish',id=q['id'],result=result,cost=.01)
        return job,snap
    def proof(self,with_issue=True,hands_free=False):
        span=self.current()['segments'][0]
        edits=[dict(start=0,end=2,before='传地',after='传递',reason='普通错字',kind='文字',confidence='较确定',sourceIds=[]),dict(start=5,end=9,before='Ca2+',after='$\\mathrm{Ca}^{2+}$',reason='保留系数和符号，补充离子电荷上标排版',kind='符号公式',confidence='较确定',sourceIds=[])]
        if with_issue:edits.append(dict(start=12,end=14,before='数值',after='数值',reason='机制数值未确定',kind='待确认',confidence='需确认',sourceIds=[]))
        result={'segments':[dict(segmentId=span['id'],page=span['page'],edits=edits)]}
        self.call('pipeline.enqueue',materialIds=[self.material['id']]);job,snap=self.quote('proofread',result,hands_free=hands_free)
        self.assertEqual(job['status'],'completed',job['error']);self.call('pipeline.step',materialId=self.material['id'],state='proofreading',jobId=job['id'],expectedState='queued_proofread')
        self.call('pipeline.finish_proofread',materialId=self.material['id']);return job
    def organized(self,text=None):
        span=self.current()['segments'][0];result={'segments':[dict(segmentId=span['id'],page=span['page'],text=text or '知识点\n• '+span['text'])]}
        job,_=self.quote('organize',result);return job

    def test_automatic_applies_language_and_math_only_then_user_resolves_exceptions(self):
        self.proof();current=self.current();self.assertEqual(current['pipeline']['state'],'awaiting_review');self.assertEqual(current['pipeline']['applied'],2)
        self.assertEqual(current['segments'][0]['text'],'传递信息。$\\mathrm{Ca}^{2+}$。机制数值不明确。');self.assertEqual(current['segments'][0]['original'],self.material['segments'][0]['original'])
        review=self.call('proofread.list',materialId=current['id']);pending=[e for s in review['segments'] for e in s['edits'] if e['state']=='pending'];self.assertEqual(len(pending),1)
        self.call('proofread.decide',jobId=review['jobId'],choices=[dict(editId=pending[0]['id'],decision='flag')],expectedVersions={s['segmentId']:s['expectedVersion'] for s in review['segments']})
        self.assertEqual(self.current()['pipeline']['state'],'awaiting_review')
        line=self.current()['segments'][0]
        self.store.confirm_segment(line['id'],line['version'])
        self.assertEqual(self.current()['pipeline']['state'],'queued_organize')
        job=self.organized();self.call('pipeline.step',materialId=current['id'],state='organizing',jobId=job['id'],expectedState='queued_organize');self.call('pipeline.finish_organize',materialId=current['id'])
        ready=self.current();self.assertEqual(ready['pipeline']['state'],'ready');self.assertEqual(ready['segments'][0]['reviewed'],1);self.assertEqual(ready['segments'][0]['reviewMode'],'automatic');self.assertNotIn('[待确认：',ready['segments'][0]['text']);self.assertIn('机制数值不明确',ready['segments'][0]['text'])

    def test_no_exceptions_goes_straight_to_automatic_organization(self):
        self.proof(False);self.assertEqual(self.current()['pipeline']['state'],'queued_organize')
        job=self.organized();self.call('pipeline.step',materialId=self.material['id'],state='organizing',jobId=job['id']);self.call('pipeline.finish_organize',materialId=self.material['id']);self.assertEqual(self.current()['status'],'confirmed')

    def test_uncited_term_does_not_fail_document_or_auto_apply_and_ignore_continues_organization(self):
        span=self.current()['segments'][0]
        start=span['text'].index('机制')
        result={'segments':[dict(segmentId=span['id'],page=span['page'],edits=[dict(start=0,end=2,before='传地',after='传递',reason='普通错字',kind='文字',confidence='较确定',sourceIds=[]),dict(start=start,end=start+2,before='机制',after='机理',reason='AI 自称确定但没有出处',kind='术语',confidence='较确定',sourceIds=[])])]}
        self.call('pipeline.enqueue',materialIds=[self.material['id']]);job,_=self.quote('proofread',result)
        self.assertEqual(job['status'],'completed',job['error']);self.assertEqual(job['cost'],.01)
        self.call('pipeline.step',materialId=self.material['id'],state='proofreading',jobId=job['id'],expectedState='queued_proofread')
        self.call('pipeline.finish_proofread',materialId=self.material['id'])
        current=self.current();self.assertEqual(current['pipeline']['state'],'awaiting_review');self.assertEqual(current['pipeline']['applied'],1)
        self.assertEqual(current['segments'][0]['text'],'传递信息。Ca2+。机制数值不明确。')
        review=self.call('proofread.list',materialId=self.material['id']);pending=[e for s in review['segments'] for e in s['edits'] if e['state']=='pending']
        self.assertEqual(len(pending),1);self.assertEqual(pending[0]['confidence'],'需确认')
        self.call('proofread.decide',jobId=review['jobId'],choices=[dict(editId=pending[0]['id'],decision='ignore')],expectedVersions={s['segmentId']:s['expectedVersion'] for s in review['segments']})
        self.assertEqual(self.current()['pipeline']['state'],'awaiting_review')
        line=self.current()['segments'][0]
        self.store.confirm_segment(line['id'],line['version'])
        self.assertEqual(self.current()['pipeline']['state'],'queued_organize')
        job=self.organized();self.call('pipeline.step',materialId=self.material['id'],state='organizing',jobId=job['id']);self.call('pipeline.finish_organize',materialId=self.material['id'])
        self.assertEqual(self.current()['pipeline']['state'],'ready');self.assertNotIn('机理',self.current()['segments'][0]['text'])

    def test_manual_professional_edit_and_confirmation_also_trigger_organization(self):
        self.proof();span=self.current()['segments'][0];self.store.save_segment(span['id'],span['text'].replace('机制数值不明确','用户补充核对机制'),span['version']);span=self.current()['segments'][0];self.store.confirm_segment(span['id'],span['version'])
        self.assertEqual(self.current()['pipeline']['state'],'queued_organize');self.assertTrue(self.store.pipeline_store.resolved(self.store,self.material['id']))

    def test_later_reference_import_rechecks_waiting_transcript_but_not_ready_material(self):
        self.proof();file=self.root/'补充课件.txt';file.write_text('机制资料的补充解释',encoding='utf-8');self.store.import_material(self.lesson['id'],file)
        affected=self.call('pipeline.recheck',lessonId=self.lesson['id']);self.assertEqual(affected,[self.material['id']]);self.assertEqual(self.current()['pipeline']['state'],'queued_proofread')
        self.store.db.execute("UPDATE material_pipeline SET state='ready' WHERE material_id=?",(self.material['id'],));self.store.db.commit();self.assertEqual(self.call('pipeline.recheck',lessonId=self.lesson['id']),[])

    def test_references_include_unconfirmed_other_files_and_unrecognized_photo_is_reported(self):
        deck=self.root/'课件.pptx';p=Presentation();s=p.slides.add_slide(p.slide_layouts[6]);s.shapes.add_textbox(Inches(1),Inches(1),Inches(4),Inches(1)).text='神经调节，钙离子 Ca2+。';p.save(deck)
        ref=self.store.import_material(self.lesson['id'],deck)['materials'][-1]['segments'][0]
        photo=self.root/'笔记.png';photo.write_bytes(b'fake');self.store.import_material(self.lesson['id'],photo)
        snap=self.call('cloud.snapshot',action='proofread',materialId=self.material['id'])
        self.assertEqual(snap['evidence'],[]);self.assertEqual(snap['referenceEvidence'][0]['id'],ref['id']);self.assertFalse(snap['referenceEvidence'][0]['reviewed']);self.assertEqual(snap['referenceEvidence'][0]['basis'],'original');self.assertTrue(any('笔记.png' in x for x in snap['referenceUnavailable']))
        self.store.save_segment(ref['id'],'软件后来整理的稿子',1);self.store.cloud_store.check_snapshot(self.store,snap)
        self.store.db.execute('UPDATE segments SET active=0 WHERE id=?',(ref['id'],));self.store.db.commit()
        with self.assertRaises(ValueError):self.store.cloud_store.check_snapshot(self.store,snap)

    def test_confirmed_reference_changes_invalidate_automatic_draft(self):
        file=self.root/'参考.txt';file.write_text('确认术语',encoding='utf-8');ref=self.store.import_material(self.lesson['id'],file)['materials'][-1]['segments'][0];self.store.confirm_segment(ref['id'],1)
        snap=self.call('cloud.snapshot',action='proofread',materialId=self.material['id']);self.assertEqual(snap['referenceEvidence'][0]['basis'],'text')
        self.store.save_segment(ref['id'],'用户更新的术语',1)
        with self.assertRaises(ValueError):self.store.cloud_store.check_snapshot(self.store,snap)

    def test_software_review_is_not_mislabeled_as_human_reference_confirmation(self):
        file=self.root/'软件整理的参考.txt';file.write_text('原始课本符号',encoding='utf-8');ref=self.store.import_material(self.lesson['id'],file)['materials'][-1]['segments'][0]
        self.store.db.execute('UPDATE segments SET reviewed=1,text=? WHERE id=?',('软件分点的稿子',ref['id']));self.store.db.execute("INSERT INTO segment_review_mode VALUES(?,'automatic')",(ref['id'],));self.store.db.commit()
        snap=self.call('cloud.snapshot',action='proofread',materialId=self.material['id']);source=snap['referenceEvidence'][0];self.assertFalse(source['reviewed']);self.assertEqual(source['basis'],'original');self.assertEqual(source['text'],'原始课本符号')

    def test_auto_math_cannot_change_values_signs_or_variables(self):
        module=self.store.pipeline_store
        base=dict(before='Ca2+',after='$\\mathrm{Ca}^{2+}$',kind='符号公式',confidence='较确定',sourceIds=[])
        self.assertTrue(module.automatic_edit(base,[]))
        for after in ['$\\mathrm{Ca}^{3+}$','$\\mathrm{Ca}^{2-}$','$\\mathrm{K}^{2+}$']:
            self.assertFalse(module.automatic_edit({**base,'after':after},[]))
        self.assertFalse(module.automatic_edit({**base,'before':'Ca^{2+}','after':'$Ca_{2+}$'},[]))
        self.assertFalse(module.automatic_edit({**base,'before':'Ca²⁺','after':'$Ca_{2+}$'},[]))
        self.assertTrue(module.automatic_edit({**base,'before':'Ca²⁺','after':'$Ca^{2+}$'},[]))
        self.assertFalse(module.automatic_edit(dict(before='升高',after='降低',kind='文字',confidence='较确定',sourceIds=[]),[]))

    def test_organization_that_loses_sentences_or_changes_numbers_is_not_adopted(self):
        self.proof(False);before=self.current()['segments'][0]['text']
        for body in ['知识点\n• 传递信息。','知识点\n• '+before.replace('2+','3+')]:
            job=self.organized(body);self.assertEqual(job['status'],'failed');self.assertIsNone(job['result']);self.assertEqual(self.current()['segments'][0]['text'],before)

    def test_duplicate_enqueue_and_retry_after_organization_block_do_not_repeat_proofreading(self):
        self.proof(False);proof_id=self.current()['pipeline']['proof_job'];self.call('pipeline.step',materialId=self.material['id'],state='blocked',error='预算不足')
        self.call('pipeline.enqueue',materialIds=[self.material['id']],retry=True);self.assertEqual(self.current()['pipeline']['state'],'queued_organize');self.assertEqual(self.current()['pipeline']['proof_job'],proof_id)
        self.assertEqual(self.call('pipeline.enqueue',materialIds=[self.material['id']]),[])

    def test_later_recognition_requeues_hands_free_proofreading_without_confirmation(self):
        file=self.root/'参考.txt';file.write_text('初次提取',encoding='utf-8')
        ref=self.store.import_material(self.lesson['id'],file)['materials'][-1]['segments'][0]
        self.proof(False,hands_free=True);before=self.current()['segments'][0]['text']
        self.store.db.execute('UPDATE segments SET original=?,text=?,version=version+1 WHERE id=?',('完整识别','完整识别',ref['id']));self.store.db.commit()
        self.call('pipeline.organize_local',materialId=self.material['id'])
        current=self.current();self.assertEqual(current['pipeline']['state'],'queued_proofread');self.assertEqual(current['segments'][0]['text'],before);self.assertEqual(current['segments'][0]['reviewed'],0)
        snap=self.call('cloud.snapshot',action='proofread',materialId=self.material['id'],automatic=True,handsFree=True)
        self.assertEqual(snap['referenceEvidence'][0]['text'],'完整识别')
        result={'segments':[dict(segmentId=s['id'],page=s['page'],edits=[]) for s in snap['materialSegments']]}
        q=self.call('cloud.quote',snapshot=snap,reserved=.1,model='fixture');self.call('cloud.claim',id=q['id']);self.call('cloud.finish',id=q['id'],result=result,cost=.01)
        self.call('pipeline.step',materialId=self.material['id'],state='proofreading',jobId=q['id']);self.call('pipeline.finish_proofread',materialId=self.material['id']);self.call('pipeline.organize_local',materialId=self.material['id'])
        self.assertEqual(self.current()['pipeline']['state'],'ready');self.assertEqual(self.current()['segments'][0]['reviewMode'],'automatic')

    def test_reference_refresh_does_not_bypass_manual_source_changes(self):
        self.proof(False);span=self.current()['segments'][0]
        self.store.save_segment(span['id'],span['text']+'人工修改',span['version'])
        with self.assertRaisesRegex(ValueError,'资料尚未完成校对'):self.call('pipeline.organize_local',materialId=self.material['id'])

    def test_recover_refreshes_only_the_completed_stale_automatic_review(self):
        file=self.root/'参考.txt';file.write_text('初次提取',encoding='utf-8')
        ref=self.store.import_material(self.lesson['id'],file)['materials'][-1]['segments'][0]
        self.proof(False,hands_free=True);self.store.db.execute('UPDATE segments SET original=? WHERE id=?',('完整识别',ref['id']));self.store.db.commit()
        self.call('pipeline.step',materialId=self.material['id'],state='blocked',error='资料尚未完成校对')
        self.call('pipeline.recover');self.assertEqual(self.current()['pipeline']['state'],'queued_proofread')

    def test_interrupted_paid_task_is_not_automatically_requeued(self):
        span=self.material['segments'][0];result={'segments':[dict(segmentId=span['id'],page=span['page'],edits=[])]};self.call('pipeline.enqueue',materialIds=[self.material['id']]);job,_=self.quote('proofread',result)
        self.call('pipeline.step',materialId=self.material['id'],state='proofreading',jobId=job['id']);self.store.db.execute("UPDATE cloud_jobs SET status='unknown',result=NULL WHERE id=?",(job['id'],));self.store.db.commit();self.call('pipeline.recover')
        self.assertEqual(self.current()['pipeline']['state'],'interrupted')

    def test_upgrade_recovers_only_unsent_legacy_budget_failures(self):
        self.call('pipeline.enqueue',materialIds=[self.material['id']])
        self.call('pipeline.step',materialId=self.material['id'],state='blocked',error='本月可用预算不足')
        self.call('pipeline.recover');self.assertEqual(self.current()['pipeline']['state'],'queued_proofread')
        snap=self.call('cloud.snapshot',action='proofread',materialId=self.material['id'],automatic=True)
        q=self.call('cloud.quote',snapshot=snap,reserved=.1,model='fixture')
        self.call('pipeline.step',materialId=self.material['id'],state='proofreading',jobId=q['id'])
        self.call('pipeline.step',materialId=self.material['id'],state='failed',error='本次预计费用超过每月预算')
        self.call('pipeline.recover');self.assertEqual(self.current()['pipeline']['state'],'queued_proofread')
        self.call('pipeline.step',materialId=self.material['id'],state='proofreading',jobId=q['id'])
        self.store.db.execute("UPDATE cloud_jobs SET status='unknown' WHERE id=?",(q['id'],));self.store.db.commit()
        self.call('pipeline.step',materialId=self.material['id'],state='failed',error='费用未知，预算不足')
        self.call('pipeline.recover');self.assertEqual(self.current()['pipeline']['state'],'failed')

    def test_photo_automatically_recognizes_then_becomes_available_for_reference_proofreading(self):
        photo=self.root/'课堂笔记.png';photo.write_bytes(b'fixture');material=self.store.import_material(self.lesson['id'],photo)['materials'][-1]
        self.call('pipeline.enqueue',materialIds=[material['id']]);self.assertEqual(next(row for row in self.call('pipeline.list') if row['material_id']==material['id'])['state'],'queued_recognize')
        snap=self.call('cloud.snapshot',action='image',materialId=material['id']);q=self.call('cloud.quote',snapshot=snap,reserved=.1,model='fixture');self.call('cloud.claim',id=q['id']);self.call('cloud.finish',id=q['id'],result={'segments':[dict(page='照片',text='钙离子 $\\mathrm{Ca}^{2+}$')]},cost=.01)
        self.call('pipeline.step',materialId=material['id'],state='recognizing',jobId=q['id']);self.call('pipeline.finish_recognize',materialId=material['id'])
        row=next(row for row in self.call('pipeline.list') if row['material_id']==material['id']);self.assertEqual(row['state'],'queued_proofread')
        snap=self.call('cloud.snapshot',action='proofread',materialId=self.material['id']);self.assertEqual(snap['referenceEvidence'][0]['kind'],'image');self.assertIn('Ca',snap['referenceEvidence'][0]['text']);self.assertTrue(photo.exists())

    def test_audio_matching_is_local_and_focus_can_use_linked_confirmed_text(self):
        path=self.root/'课堂.mp3';path.write_bytes(b'ID3');audio=self.store.import_material(self.lesson['id'],path)['materials'][-1]
        self.call('review.match_audio',lessonId=self.lesson['id']);self.assertEqual(self.current()['linkedAudioId'],audio['id'])
        span=self.current()['segments'][0];self.store.confirm_segment(span['id'],1);snap=self.call('cloud.snapshot',action='focus',lessonId=self.lesson['id']);self.assertEqual(snap['evidence'][0]['kind'],'text');self.assertEqual(snap['evidence'][0]['role'],'lecture');self.assertIsNotNone(snap['evidence'][0]['audioId'])

    def test_math_rich_nodes_preserve_fraction_scripts_and_markdown(self):
        source='离子 $\\mathrm{Ca}^{2+}$ 与膜电位。\n$$E_K=\\frac{RT}{zF}\\ln\\frac{[K^+]_o}{[K^+]_i}$$'
        doc=text_document(source);validate_document(doc);self.assertEqual(doc['content'][0]['content'][1]['type'],'inlineMath');self.assertEqual(doc['content'][-1]['type'],'blockMath')
        self.assertIn('\\frac{RT}{zF}',document_text(doc));self.assertIn('$$E_K=',render_markdown(doc));self.assertIn('data-latex=',render_html(doc))
        for value in [None,'', 'x'*6001]:
            with self.assertRaises(ValueError):validate_document(dict(type='doc',content=[dict(type='inlineMath',attrs={'latex':value})]))

    def test_native_word_math_contains_editable_fraction_and_scripts(self):
        from zipfile import ZipFile
        block=self.store.add_block(self.lesson['id'])['blocks'][-1];doc=text_document('公式 $x_1^2+\\frac{1}{2}$。');self.store.save_block(block['id'],'公式','推导',doc,[],1)
        xml='<math xmlns="http://www.w3.org/1998/Math/MathML"><mrow><msubsup><mi>x</mi><mn>1</mn><mn>2</mn></msubsup><mo>+</mo><mfrac><mn>1</mn><mn>2</mn></mfrac></mrow></math>'
        destination=self.root/'数学.docx';self.store.export_docx(self.lesson['id'],destination,{'x_1^2+\\frac{1}{2}':xml})
        with ZipFile(destination) as file:body=file.read('word/document.xml').decode()
        self.assertIn('<m:oMath>',body);self.assertIn('<m:sSubSup>',body);self.assertIn('<m:f>',body);self.assertNotIn('\\frac',body)

    def test_word_and_ppt_extraction_preserve_script_positions_and_native_equations(self):
        from docx import Document
        from worker.math_export import omml
        file=self.root/'带上下标.docx';doc=Document();p=doc.add_paragraph('Ca');p.add_run('2+').font.superscript=True
        p=doc.add_paragraph('H');p.add_run('2').font.subscript=True;p.add_run('O')
        p=doc.add_paragraph('分式：');p._p.append(omml('<math xmlns="http://www.w3.org/1998/Math/MathML"><mfrac><mn>1</mn><mn>2</mn></mfrac></math>'));doc.save(file)
        material=self.store.import_material(self.lesson['id'],file)['materials'][-1];text='\n'.join(s['text'] for s in material['segments']);self.assertIn('Ca^{2+}',text);self.assertIn('H_{2}O',text);self.assertIn('$\\frac{1}{2}$',text)
        ppt=self.root/'带电荷.pptx';deck=Presentation();slide=deck.slides.add_slide(deck.slide_layouts[6]);box=slide.shapes.add_textbox(Inches(1),Inches(1),Inches(3),Inches(1));p=box.text_frame.paragraphs[0];p.add_run().text='Ca';run=p.add_run();run.text='2+';run._r.get_or_add_rPr().set('baseline','30000');deck.save(ppt)
        material=self.store.import_material(self.lesson['id'],ppt)['materials'][-1];self.assertEqual(material['segments'][0]['text'],'Ca^{2+}')

    def test_word_delimiters_survive_and_unknown_formula_structure_is_flagged(self):
        from worker.math_document import omml_latex
        from xml.etree import ElementTree as ET
        ns='http://schemas.openxmlformats.org/officeDocument/2006/math'
        node=ET.fromstring(f'<m:d xmlns:m="{ns}"><m:dPr><m:begChr m:val="["/><m:endChr m:val="]"/></m:dPr><m:e><m:r><m:t>x+1</m:t></m:r></m:e></m:d>')
        self.assertEqual(omml_latex(node),'\\left[x+1\\right]')
        node=ET.fromstring(f'<m:unknown xmlns:m="{ns}"><m:r><m:t>x</m:t></m:r></m:unknown>');self.assertIn('待确认',omml_latex(node));self.assertTrue(omml_latex(node).endswith('x'))

if __name__=='__main__':unittest.main()
