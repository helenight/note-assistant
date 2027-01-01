import copy
import json
import tempfile
import unittest
from pathlib import Path
from worker.main import Store


class ProofreadTests(unittest.TestCase):
    def setUp(self):
        base=Path(__file__).resolve().parents[1]/'.test-artifacts';base.mkdir(exist_ok=True)
        self.temp=tempfile.TemporaryDirectory(dir=base);self.root=Path(self.temp.name);self.store=Store(self.root/'library')
        course=self.store.create_course('动物生理学');self.lesson=self.store.create_lesson(course['id'],'校对测试')
        self.material=self.import_text('😀神经调结传递信息神经调结。\n\n第二段，数值可能不明确。')

    def tearDown(self): self.store.db.close();self.temp.cleanup()
    def call(self,method,**params): return self.store.dispatch(method,params)
    def import_text(self,text,name='转写.txt'):
        file=self.root/name;file.write_text(text,encoding='utf-8');return self.store.import_material(self.lesson['id'],file)['materials'][-1]
    def current(self): return next(m for m in self.store.lesson(self.lesson['id'])['materials'] if m['id']==self.material['id'])
    def create(self,result=None):
        snap=self.call('cloud.snapshot',action='proofread',materialId=self.material['id'])
        result=result or {'segments':[{'segmentId':s['id'],'page':s['page'],'edits':[]} for s in snap['materialSegments']]}
        quote=self.call('cloud.quote',snapshot=snap,model='fixture',reserved=.1)
        self.call('cloud.claim',id=quote['id']);job=self.call('cloud.finish',id=quote['id'],result=result,cost=.01)
        return job,result,snap
    def edits(self):
        a,b=self.material['segments'];text=a['text'];first=text.index('神经调结');second=text.index('神经调结',first+1)
        return {'segments':[{'segmentId':a['id'],'page':a['page'],'edits':[dict(start=first,end=first+4,before='神经调结',after='神经调节',reason='错字建议，回听确认',kind='文字',confidence='较确定',sourceIds=[]),dict(start=second,end=second+4,before='神经调结',after='神经调节',reason='再次出现的同一错字',kind='文字',confidence='较确定',sourceIds=[])]}, {'segmentId':b['id'],'page':b['page'],'edits':[dict(start=4,end=6,before=b['text'][4:6],after=b['text'][4:6],reason='数值未明确，需要回听',kind='待确认',confidence='需确认',sourceIds=[])]}]}
    def adopted(self):
        job,_,_=self.create(self.edits());self.call('cloud.adopt',id=job['id']);return self.call('proofread.list',materialId=self.material['id'])
    def decide(self,review,choices,versions=None):
        return self.call('proofread.decide',jobId=review['jobId'],choices=choices,expectedVersions=versions or {s['segmentId']:s['expectedVersion'] for s in review['segments']})

    def test_adopt_preserves_plain_original_and_pending_suggestions_block_confirmation(self):
        before=self.current();review=self.adopted();after=self.current()
        self.assertEqual([s['text'] for s in before['segments']],[s['text'] for s in after['segments']]);self.assertEqual(after['segments'][0]['original'],before['segments'][0]['original'])
        with self.assertRaisesRegex(ValueError,'未处理'): self.store.confirm_segment(after['segments'][0]['id'],1)
        self.assertEqual(len(review['segments']),2)

    def test_accept_repeated_anchors_and_flag_preserve_offsets_and_are_idempotent(self):
        review=self.adopted();span=next(s for s in review['segments'] if s['segmentId']==self.material['segments'][0]['id'])
        review=self.decide(review,[dict(editId=span['edits'][1]['id'],decision='accept')]);self.assertEqual(self.current()['segments'][0]['text'],'😀神经调结传递信息神经调节。')
        review=self.decide(review,[dict(editId=span['edits'][0]['id'],decision='accept')]);self.assertEqual(self.current()['segments'][0]['text'],'😀神经调节传递信息神经调节。')
        before=self.current()['segments'][0]['version'];self.decide(review,[dict(editId=span['edits'][0]['id'],decision='accept')]);self.assertEqual(self.current()['segments'][0]['version'],before)
        uncertain=next(e for s in review['segments'] for e in s['edits'] if e['kind']=='待确认')
        review=self.decide(review,[dict(editId=uncertain['id'],decision='flag')]);self.assertNotIn('[待确认：',self.current()['segments'][1]['text']);self.assertTrue(any(e['state']=='flagged' for s in review['segments'] for e in s['edits']))
        current=self.current();self.store.review_material(current['id'],[dict(segmentId=s['id'],text=s['text'],expectedVersion=s['version']) for s in current['segments']],True)
        quiz=self.call('cloud.snapshot',action='quiz',courseId=self.lesson['course_id'],lessonIds=[self.lesson['id']],types=['单选'],count=1,difficulty='基础')
        self.assertEqual([e['id'] for e in quiz['evidence']],[current['segments'][0]['id']])

    def test_mixed_bulk_decisions_conflict_never_partially_apply(self):
        review=self.adopted();before=self.current();choices=[dict(editId=e['id'],decision='ignore') for s in review['segments'] for e in s['edits']]
        versions={s['segmentId']:s['expectedVersion'] for s in review['segments']};versions[review['segments'][-1]['segmentId']]=0
        with self.assertRaises(ValueError): self.decide(review,choices,versions)
        self.assertEqual(self.current(),before);self.assertTrue(all(e['state']=='pending' for s in self.call('proofread.list',materialId=before['id'])['segments'] for e in s['edits']))

    def test_ignore_all_leaves_confirmation_to_user_without_changing_original_or_version(self):
        review=self.adopted();before=self.current()
        review=self.decide(review,[dict(editId=e['id'],decision='ignore') for s in review['segments'] for e in s['edits']])
        self.assertTrue(all(e['state']=='ignored' for s in review['segments'] for e in s['edits']))
        after=self.current()
        self.assertEqual([s['text'] for s in after['segments']],[s['text'] for s in before['segments']])
        self.assertEqual([s['version'] for s in after['segments']],[s['version'] for s in before['segments']])
        self.assertFalse(any(s['reviewed'] for s in after['segments']))
        self.assertEqual(self.store.notes_store.unreviewed_lecture(self.store,self.lesson['id']),(2,2))
        for span in after['segments']: self.store.confirm_segment(span['id'],span['version'])
        self.assertEqual(self.current()['status'],'confirmed')

    def test_manual_edit_makes_suggestions_stale_and_does_not_overwrite(self):
        review=self.adopted();span=review['segments'][0];old=span['edits'][0]['id'];self.store.save_segment(span['segmentId'],'人工新稿',span['expectedVersion'])
        self.assertEqual(self.store.exists('segments',span['segmentId'])['text'],'人工新稿')
        current=self.call('proofread.list',materialId=self.material['id'])
        self.assertEqual(next(e['state'] for s in current['segments'] for e in s['edits'] if e['id']==old),'ignored','old suggestions are retired directly, not left as pending work')
        self.store.confirm_segment(span['segmentId'],2)

    def test_invalid_ids_overlaps_offsets_and_factual_replacement_rejected(self):
        variants=[];base=self.edits()
        a=copy.deepcopy(base);a['segments'][0]['segmentId']='invented';variants.append(a)
        a=copy.deepcopy(base);a['segments'][0]['edits'][1]=a['segments'][0]['edits'][0];variants.append(a)
        a=copy.deepcopy(base);a['segments'][0]['edits'][0]['start']=0;variants.append(a)
        a=copy.deepcopy(base);a['segments'][1]['edits'][0]['after']='擅自补写';variants.append(a)
        a=copy.deepcopy(base);a['segments'].pop();variants.append(a)
        for result in variants[:3]+variants[3:4]:
            job,_,_=self.create(result)
            if result is variants[3]:
                self.assertEqual(job['status'],'completed')
                self.assertEqual(job['result']['segments'][1]['edits'][0]['after'],job['result']['segments'][1]['edits'][0]['before'])
                self.assertEqual(job['result']['segments'][1]['edits'][0]['confidence'],'需确认')
            else:
                self.assertEqual(job['status'],'failed');self.assertIsNone(job['result']);self.assertEqual(job['cost'],.01)
        self.assertEqual(self.current()['segments'],self.material['segments'])

    def test_unsupported_term_survives_as_human_suggestion_with_cost_and_original(self):
        for ids in [[],None,'invented',['invented']]:
            with self.subTest(sourceIds=ids):
                result=self.edits();edit=result['segments'][0]['edits'][0];edit.update(kind='术语',sourceIds=ids)
                raw=copy.deepcopy(result);job,_,_=self.create(result)
                self.assertEqual(job['status'],'completed',job['error']);self.assertEqual(job['cost'],.01)
                safe=job['result']['segments'][0]['edits'][0]
                self.assertEqual(safe['confidence'],'需确认');self.assertEqual(safe['sourceIds'],[])
                self.assertEqual(safe['after'],'神经调节');self.assertIn('原文暂不修改',safe['reason'])
                self.assertFalse(self.store.pipeline_store.automatic_edit(safe,[]));self.assertEqual(result,raw)
                self.assertEqual(self.current()['segments'],self.material['segments'])

    def test_missing_term_source_field_is_safe_and_normalization_is_idempotent(self):
        result=self.edits();edit=result['segments'][0]['edits'][0];edit['kind']='术语';del edit['sourceIds']
        job,_,snap=self.create(result);self.assertEqual(job['status'],'completed',job['error'])
        normalized=job['result'];self.assertEqual(self.store.review_store.normalize_evidence(snap,normalized),normalized)
        self.call('cloud.adopt',id=job['id']);review=self.call('proofread.list',materialId=self.material['id'])
        term=next(e for s in review['segments'] for e in s['edits'] if e['kind']=='术语');self.assertEqual(term['state'],'pending')
        self.assertEqual(term['reason'],normalized['segments'][0]['edits'][0]['reason'])
        self.decide(review,[dict(editId=term['id'],decision='accept')])
        self.assertEqual(self.current()['segments'][0]['text'],'😀神经调节传递信息神经调结。')
        self.assertEqual(self.current()['segments'][0]['original'],self.material['segments'][0]['original'])

    def test_real_term_reference_preserves_certainty_but_unrelated_or_unsent_reference_does_not(self):
        ref=self.import_text('神经调节。另一项概念。','参考资料.txt')['segments'][0];self.store.confirm_segment(ref['id'],1)
        snap=self.call('cloud.snapshot',action='proofread',materialId=self.material['id'])
        result=self.edits();edit=result['segments'][0]['edits'][0];edit.update(kind='术语',sourceIds=[ref['id']])
        safe=self.store.cloud_store.validate_result(snap,result)['segments'][0]['edits'][0]
        self.assertEqual(safe['confidence'],'较确定');self.assertEqual(safe['sourceIds'],[ref['id']])
        edit['after']='没有资料支持的词';safe=self.store.cloud_store.validate_result(snap,result)['segments'][0]['edits'][0]
        self.assertEqual(safe['confidence'],'需确认');self.assertIn('没有找到',safe['reason'])
        edit['after']='神经调节';snap['referenceUsedIds']=[]
        safe=self.store.cloud_store.validate_result(snap,result)['segments'][0]['edits'][0]
        self.assertEqual(safe['confidence'],'需确认');self.assertEqual(safe['sourceIds'],[])

    def test_raw_unsupported_term_and_invalid_nonterm_sources_still_fail_strict_validation(self):
        result=self.edits();result['segments'][0]['edits'][0]['kind']='术语'
        snap=self.call('cloud.snapshot',action='proofread',materialId=self.material['id'])
        self.store.review_store.validate(snap,result)
        self.assertEqual(result['segments'][0]['edits'][0]['confidence'],'需确认')
        result=self.edits();result['segments'][0]['edits'][0]['sourceIds']=['invented']
        job,_,_=self.create(result);self.assertEqual(job['status'],'completed',job['error']);self.assertEqual(job['cost'],.01)
        safe=job['result']['segments'][0]['edits'][0];self.assertEqual(safe['sourceIds'],[])

    def test_changed_reference_blocks_old_suggestions(self):
        ref=self.import_text('神经调节','课件.txt')['segments'][0];self.store.confirm_segment(ref['id'],1)
        review=self.adopted();span=review['segments'][0];self.store.save_segment(ref['id'],'修改后的参考资料',1)
        with self.assertRaises(ValueError): self.decide(review,[dict(editId=span['edits'][0]['id'],decision='accept')])

    def test_punctuation_insertion_and_deletion_apply_without_offset_drift(self):
        self.material=self.import_text('传递信息过程过程')
        span=self.material['segments'][0];result={'segments':[dict(segmentId=span['id'],page=span['page'],edits=[dict(start=0,end=2,before='传递',after='传递，',reason='分隔',kind='标点',confidence='较确定',sourceIds=[]),dict(start=6,end=8,before='过程',after='',reason='删除重复',kind='文字',confidence='较确定',sourceIds=[])])]}
        job,_,_=self.create(result);self.call('cloud.adopt',id=job['id']);review=self.call('proofread.list',materialId=self.material['id']);self.decide(review,[dict(editId=e['id'],decision='accept') for e in review['segments'][0]['edits']]);self.assertEqual(self.current()['segments'][0]['text'],'传递，信息过程')

    def test_srt_vtt_import_keep_decimal_hour_timestamps_and_audio_binding(self):
        for ext,header in [('srt','1'),('vtt','WEBVTT\n\nintro')]:
            m=self.import_text(header+'\n01:02:03.450 --> 01:02:05.100\n第一段\n\n2\n01:02:06,000 --> 01:02:09,200\n第二段',f'课堂.{ext}')
            self.assertEqual(m['segments'][0]['start'],3723.45);self.assertEqual(m['segments'][1]['end'],3729.2)
            audio=self.root/'课堂.mp3';audio.write_bytes(b'ID3')
            imported=self.store.import_material(self.lesson['id'],audio);recording=next(m for m in imported['materials'] if m['kind']=='audio' and m['name']==audio.name)
            linked=self.call('review.audio_link',materialId=m['id'],audioId=recording['id'])
            self.assertEqual(next(x for x in linked['materials'] if x['id']==m['id'])['linkedAudioId'],recording['id'])
        bad=self.import_text('1\n00:03 --> 00:01\n错误','坏字幕.srt');self.assertEqual(bad['status'],'failed');self.assertEqual(bad['segments'],[])

    def test_timing_and_splitting_have_no_fabricated_alignment(self):
        self.material=self.import_text('句一。句二。');span=self.material['segments'][0]
        self.assertNotIn('start',span)
        for start,end in [(1,1),(-1,3),(1,float('nan'))]:
            with self.assertRaises(ValueError): self.call('review.timing',segmentId=span['id'],expectedVersion=1,start=start,end=end)
        self.call('review.timing',segmentId=span['id'],expectedVersion=1,start=1.25,end=3.2);self.assertEqual(self.current()['segments'][0]['start'],1.25)
        self.call('review.split',materialId=self.material['id'],expectedVersion=1);current=self.current();self.assertEqual(len(current['segments']),2);self.assertEqual(current['archivedSegments'][0]['original'],'句一。句二。');self.assertTrue(all('start' not in s for s in current['segments']))

    def test_empty_text_remains_editable_and_unconfirmed(self):
        material=self.import_text(' \n\n  ')
        self.assertEqual(len(material['segments']),1)
        span=material['segments'][0]
        self.assertEqual(span['text'],'');self.assertEqual(span['reviewed'],0)
        with self.assertRaises(ValueError):self.store.confirm_segment(span['id'],1)
        self.store.save_segment(span['id'],'人工填写',1);self.store.confirm_segment(span['id'],2)

    def test_local_seed_hint_recovers_legacy_pending_edit_but_never_applies_silently(self):
        self.import_text('微丝组装：形成具有2-3个亚基的低聚物（种核）；限速步骤。','课件一.txt')
        self.material=self.import_text('微丝组装，提供一个总和。\n\n微丝长度的总和。','旧稿.txt')
        snap=self.call('cloud.snapshot',action='proofread',materialId=self.material['id'])
        snap['referenceUsedIds']=[]
        segments=[]
        for s in snap['materialSegments']:
            i=s['text'].index('总和')
            segments.append(dict(segmentId=s['id'],page=s['page'],edits=[
                dict(start=i,end=i+2,before='总和',after='总和',kind='待确认',confidence='需确认',reason='请核对',sourceIds=[])]))
        key=self.call('cloud.quote',snapshot=snap,model='fixture',reserved=0)['id']
        self.call('cloud.claim',id=key)
        self.call('cloud.finish',id=key,result=dict(segments=segments),cost=0)
        self.call('cloud.adopt',id=key)
        review=self.call('proofread.list',materialId=self.material['id'])
        spans={s['baseText']:s for s in review['segments']}
        span=spans['微丝组装，提供一个总和。']
        e=span['edits'][0]
        self.assertEqual(e.get('suggestedAfter'),'种核')
        self.assertNotIn('suggestedAfter',spans['微丝长度的总和。']['edits'][0])
        self.assertEqual(self.current()['segments'][0]['text'],span['baseText'])
        args=dict(jobId=key,segmentId=span['segmentId'],editId=e['id'])
        with self.assertRaises(ValueError):self.call('proofread.accept_review',**args,expectedSuggestion='成核')
        self.call('proofread.accept_review',**args,expectedSuggestion='种核')
        self.assertEqual(self.current()['segments'][0]['text'],'微丝组装，提供一个种核。')
        self.assertEqual(self.current()['segments'][1]['text'],'微丝长度的总和。')

    def test_local_seed_hint_rechecks_the_page_and_keeps_unrelated_edits_manual(self):
        ref=self.import_text('微丝：低聚物 (种核)','课件.txt')['segments'][0]
        self.store.confirm_segment(ref['id'],1)
        text='😀微丝提供一个总和'
        self.material=self.import_text(text+'。\n\n'+text+'！','旧稿.txt')
        snap=self.call('cloud.snapshot',action='proofread',materialId=self.material['id'])
        snap['referenceUsedIds']=[]
        rewrite=dict(start=0,end=len(text),before=text,after='😀微丝提供总和',kind='文字',
                     confidence='较确定',reason='文字风格',sourceIds=[])
        segments=[dict(segmentId=s['id'],page=s['page'],edits=[rewrite]) for s in snap['materialSegments']]
        key=self.call('cloud.quote',snapshot=snap,model='fixture',reserved=0)['id']
        self.call('cloud.claim',id=key)
        self.call('cloud.finish',id=key,result=dict(segments=segments),cost=0)
        self.call('cloud.adopt',id=key)
        self.assertEqual(self.call('review.auto_apply',materialId=self.material['id'])['pending'],2)
        review=self.call('proofread.list',materialId=self.material['id'])
        args=[]
        for span in review['segments']:
            e=span['edits'][0]
            self.assertTrue(e['separateReview'])
            self.assertIn(rewrite['after'],e['reason'])
            args.append(dict(jobId=key,segmentId=span['segmentId'],editId=e['id'],expectedSuggestion='😀微丝提供一个种核'))
        with self.assertRaises(ValueError):
            self.decide(review,[dict(editId=args[0]['editId'],decision='accept')])
        self.call('proofread.accept_review',**args[0],finish=True)
        current=self.store.exists('segments',args[0]['segmentId'])
        self.assertEqual(current['text'][:-1],'😀微丝提供一个种核')
        self.assertFalse(current['reviewed'])
        self.store.save_segment(ref['id'],'课件中已移除定义',1)
        self.store.confirm_segment(ref['id'],2)
        with self.assertRaisesRegex(ValueError,'参考资料已变化'):
            self.call('proofread.accept_review',**args[1])
        self.assertEqual(self.store.exists('segments',args[1]['segmentId'])['text'][:-1],text)

    def test_transcription_and_proofread_share_selected_reference_pages(self):
        first=self.import_text('微丝组装（种核）','课件一.txt')
        second=self.import_text('另一份资料','课件二.txt')
        audio=self.root/'样例.mp3';audio.write_bytes(b'ID3')
        recording=self.store.import_material(self.lesson['id'],audio)['materials'][-1]
        def pages(action, key, ids):
            snap=self.call('cloud.snapshot',action=action,materialId=recording['id'] if action=='audio' else self.material['id'],referenceIds=ids)
            return [r['materialId'] for r in snap[key]]
        for action,key in [('audio','termReferences'),('proofread','referenceEvidence')]:
            self.assertEqual(pages(action,key,[first['id']]),[first['id']])
            self.assertEqual(pages(action,key,[]),[])
            self.assertEqual(pages(action,key,[second['id']]),[second['id']])

    def test_audio_bulk_review_is_atomic_and_keeps_times(self):
        audio=self.root/'课堂.mp3';audio.write_bytes(b'ID3');self.material=self.store.import_material(self.lesson['id'],audio)['materials'][-1]
        snap=self.call('cloud.snapshot',action='audio',materialId=self.material['id']);q=self.call('cloud.quote',snapshot=snap,model='fixture',reserved=.1);self.call('cloud.claim',id=q['id']);self.call('cloud.finish',id=q['id'],cost=.01,result={'segments':[dict(page='00:00–00:02',text='第一段',start=.2,end=2.5),dict(page='00:03–00:05',text='第二段',start=3,end=5)]});self.call('cloud.adopt',id=q['id'])
        spans=self.current()['segments'];entries=[dict(segmentId=s['id'],text=s['text']+'修改',expectedVersion=s['version']) for s in spans]
        entries[1]['expectedVersion']=0
        with self.assertRaises(ValueError):self.store.review_material(self.material['id'],entries,True)
        self.assertEqual(self.current()['segments'],spans)
        entries[1]['expectedVersion']=1;self.store.review_material(self.material['id'],entries,True);self.assertEqual(self.current()['status'],'confirmed');self.assertEqual(self.current()['segments'][0]['start'],.2)

    def test_every_ai_action_has_persistent_stage_progress_and_failure_never_completes(self):
        for action in ['test','proofread','organize','notes','summary','map','quiz','grade','assignments','focus','image','audio']:
            snap=dict(action=action,target=self.lesson['id'],evidence=[],blocks=[],requestBatches=3)
            q=self.call('cloud.quote',snapshot=snap,model='fixture',reserved=.01);self.call('cloud.claim',id=q['id']);initial=self.call('cloud.job',id=q['id'])
            self.assertEqual(initial['progress']['completedBatches'],0)
            self.call('cloud.progress',id=q['id'],stage='transcribe' if action=='audio' else 'generate',completedBatches=1,totalBatches=3,message='第2批')
            failed=self.call('cloud.finish',id=q['id'],status='failed',error='模拟中断',cost=0)
            self.assertNotEqual(failed['progress']['stage'],'completed');self.assertEqual(failed['progress']['completedBatches'],1);self.assertEqual(failed['progress']['startedAt'],initial['progress']['startedAt'])
        job,_,_=self.create();self.assertEqual(job['progress']['stage'],'completed');self.assertEqual(job['progress']['completedBatches'],1)

    def test_accept_review_keeps_other_suggestions_until_last_explicit_completion(self):
        review=self.adopted();span=next(s for s in review['segments'] if any(e['kind']=='文字' for e in s['edits']));edit=next(e for e in span['edits'] if e['kind']=='文字')
        updated=self.call('proofread.accept_review',jobId=review['jobId'],segmentId=span['segmentId'],editId=edit['id'])
        current=self.current()['segments'][0]
        self.assertEqual(current['text'],'😀神经调节传递信息神经调结。');self.assertEqual(current['reviewed'],0)
        self.assertEqual(next(e['state'] for s in updated['segments'] for e in s['edits'] if e['id']==edit['id']),'accepted')
        remaining = next(s for s in updated['segments'] if s['segmentId']==span['segmentId'])
        self.assertFalse(remaining['stale'])
        self.assertEqual(remaining['edits'][1]['state'], 'pending')
        self.call('proofread.accept_review', jobId=review['jobId'], segmentId=span['segmentId'], editId=remaining['edits'][1]['id'])
        current = self.current()['segments'][0]
        self.assertEqual(current['text'], '😀神经调节传递信息神经调节。')
        self.assertEqual(current['reviewed'], 1)

    def test_accept_review_uses_second_anchor_and_persists_explanation_proposal(self):
        result=self.edits()
        edit=result['segments'][0]['edits'][1]
        edit.update(after=edit['before'],kind='待确认',confidence='需确认',reason='疑为“神经调节过程”')
        job,_,_=self.create(result)
        self.call('cloud.adopt',id=job['id'])
        review=self.call('proofread.list',materialId=self.material['id'])
        span=next(s for s in review['segments'] if len(s['edits'])==2)
        self.call('proofread.accept_review',jobId=job['id'],segmentId=span['segmentId'],editId=span['edits'][1]['id'])
        self.assertEqual(self.current()['segments'][0]['text'],'😀神经调结传递信息神经调节过程。')
        self.call('proofread.accept_review',jobId=job['id'],segmentId=span['segmentId'],editId=span['edits'][0]['id'])
        self.assertEqual(self.current()['segments'][0]['text'],'😀神经调节传递信息神经调节过程。')

    def test_protein_spelling_needs_consistent_context_across_pages(self):
        rules=self.store.pipeline_store
        pages=[dict(id=str(i),text=t) for i,t in enumerate(['Ras蛋白，RTK','Ras 蛋白，RTK','RAS基因'])]
        def allowed(text,refs):
            edit=dict(start=0,end=3,before='ras',after='Ras',kind='术语')
            return rules.spelling_rule(edit,text,rules.lesson_spellings(dict(referenceEvidence=refs)))
        self.assertTrue(allowed('ras蛋白',pages))
        self.assertFalse(allowed('ras基因',pages[:2]))
        self.assertFalse(allowed('ras',pages))
        self.assertFalse(allowed('ras蛋白',pages[:1]))
        self.assertFalse(allowed('ras蛋白',[pages[0],dict(pages[1],useTerms=False)]))

    def test_canonical_spellings_do_not_approve_units_or_fragments(self):
        self.material=self.import_text('atp转化为ａＤＰ。\n\n浓度mM，xatp，CO。','大小写.txt')
        a,b=self.material['segments']
        def row(s,pairs):
            edits=[]
            for old,new in pairs:
                pos=s['text'].index(old)
                edits.append(dict(start=pos,end=pos+len(old),before=old,after=new,
                                  reason='规范大小写',kind='文字',confidence='较确定',sourceIds=[]))
            return dict(segmentId=s['id'],page=s['page'],edits=edits)
        result=dict(segments=[row(a,[('atp','ATP'),('ａＤＰ','ADP')]),row(b,[('mM','mm'),('atp','ATP'),('CO','Co')])])
        result['segments'][0]['edits'][0]['kind']='术语'
        job,_,_=self.create(result)
        self.call('cloud.adopt',id=job['id'])
        self.assertEqual(self.current()['segments'][0]['text'],'ATP转化为ADP。')
        params=dict(materialId=self.material['id'])
        self.assertEqual(self.call('review.auto_decide',**params)['pending'],3)
        self.call('review.auto_apply',**params)
        self.call('review.normalize_segments',items=[],confirmClean=True,**params)
        first,second=self.current()['segments']
        self.assertTrue(first['reviewed'])
        self.assertFalse(second['reviewed'])
        self.assertEqual(second['text'],b['text'])
        self.assertEqual(first['original'],a['text'])
        self.assertFalse(any(s['stale'] for s in self.call('proofread.list',**params)['segments']))

    def test_inline_multi_accept_checks_all_anchors_before_writing(self):
        result=self.edits()
        edit=result['segments'][0]['edits'][1]
        edit.update(after=edit['before'],kind='待确认',confidence='需确认',reason='疑为“神经调节过程”')
        job,_,_=self.create(result)
        self.call('cloud.adopt',id=job['id'])
        review=self.call('proofread.list',materialId=self.material['id'])
        a,b=sorted(review['segments'], key=lambda s:-len(s['edits']))
        def pick(span,index,replacement):
            return dict(segmentId=span['segmentId'],editId=span['edits'][index]['id'],
                        expectedVersion=span['expectedVersion'],replacement=replacement)
        def submit(*choices):
            return self.call('proofread.accept_review',jobId=job['id'],selected=list(choices))
        x,y=pick(a,0,'神经调节'),pick(a,1,'神经调节过程')
        before=self.current()['segments']
        for invalid in (x,dict(y,expectedVersion=-1),dict(y,replacement='另一说法'),pick(b,0,'数值')):
            with self.assertRaises(ValueError):submit(x,invalid)
            self.assertEqual(self.current()['segments'],before)
        submit(y,x)
        first,second=self.current()['segments']
        self.assertEqual(first['text'],'😀神经调节传递信息神经调节过程。')
        self.assertEqual(first['version'],before[0]['version']+1)
        self.assertTrue(first['reviewed'])
        self.assertEqual(second,before[1])
        with self.assertRaises(ValueError):submit(y,x)

    def test_finish_already_accepted_only_if_no_other_work(self):
        review=self.adopted()
        a,b=sorted(review['segments'],key=lambda s:-len(s['edits']))
        self.decide(review,[dict(editId=e['id'],decision='accept') for e in a['edits']])
        first,second=self.current()['segments']
        self.assertFalse(first['reviewed'])
        latest=self.call('proofread.list',materialId=self.material['id'])
        done=[s['segmentId'] for s in latest['segments'] if s.get('acceptedOnly')]
        self.assertEqual(done,[first['id']],'全部已采用仍在待校对，缺少完成入口')
        self.call('proofread.accept_review',jobId=review['jobId'],finishAccepted={first['id']:first['version']})
        a,b=self.current()['segments']
        self.assertTrue(a['reviewed'])
        self.assertEqual((a['text'],a['version']),(first['text'],first['version']))
        self.assertEqual(b,second)
        with self.assertRaises(ValueError):
            self.call('proofread.accept_review',jobId=review['jobId'],finishAccepted={second['id']:second['version']})

    def test_ignore_last_suggestion_does_not_confirm(self):
        review = self.adopted()
        edit = next(e for s in review['segments'] for e in s['edits'] if e['kind']=='待确认')
        self.decide(review, [dict(editId=edit['id'], decision='ignore')])
        line = self.current()['segments'][1]
        self.assertFalse(line['reviewed'])
        self.call('segment.confirm', segmentId=line['id'], expectedVersion=line['version'])
        self.assertTrue(self.current()['segments'][1]['reviewed'])

    def test_pending_proofread_edits_count_as_unreviewed_for_note_gating(self):
        self.adopted()
        total, waiting = self.store.notes_store.unreviewed_lecture(self.store, self.lesson['id'])
        self.assertGreater(waiting, 0)
        self.assertEqual(total, 2)
        review=self.call('proofread.list',materialId=self.material['id'])
        self.call('proofread.decide',jobId=review['jobId'],choices=[dict(editId=e['id'],decision='ignore') for s in review['segments'] for e in s['edits']],expectedVersions={s['segmentId']:s['expectedVersion'] for s in review['segments']})
        self.assertFalse(self.store.notes_store.pending_proofread_segments(self.store, self.material['id']))

    def test_a_flagged_uncertain_annotation_can_be_cleared(self):
        review=self.adopted();uncertain=next(e for s in review['segments'] for e in s['edits'] if e['kind']=='待确认')
        review=self.decide(review,[dict(editId=uncertain['id'],decision='flag')])
        self.assertEqual(next(e['state'] for s in review['segments'] for e in s['edits'] if e['id']==uncertain['id']),'flagged')
        review=self.decide(review,[dict(editId=uncertain['id'],decision='ignore')])
        self.assertEqual(next(e['state'] for s in review['segments'] for e in s['edits'] if e['id']==uncertain['id']),'ignored')

    def test_missing_response_is_not_a_clean_line(self):
        result = self.edits()
        result['segments'][1]['edits'][0]['reason'] = '本批校对结果未完整返回，原文保留。'
        job, _, _ = self.create(result)
        self.call('cloud.adopt', id=job['id'])
        params = dict(materialId=self.material['id'])
        self.call('review.auto_decide', **params)
        self.call('review.auto_apply', **params)
        self.call('review.normalize_segments', items=[], confirmClean=True, **params)
        line = self.current()['segments'][1]
        self.assertFalse(line['reviewed'])
        self.assertIn(line['id'], self.store.notes_store.pending_proofread_segments(self.store, self.material['id']))

    def test_auto_prep_writes_accepted_words_and_preserves_pending_review(self):
        self.adopted()
        params = dict(materialId=self.material['id'])
        self.call('review.auto_decide', **params)
        self.call('review.auto_apply', **params)
        self.call('review.normalize_segments', **params, items=[], confirmClean=True)
        first, second = self.current()['segments']
        self.assertEqual(first['text'], '😀神经调节传递信息神经调节。')
        self.assertEqual(first['original'], '😀神经调结传递信息神经调结。')
        self.assertEqual(first['version'], 2)
        self.assertTrue(first['reviewed'])
        self.assertFalse(second['reviewed'])
        self.assertFalse(any(s['textStale'] for s in self.call('proofread.list', **params)['segments']))
        self.assertEqual(self.call('review.auto_decide', **params)['accepted'], 0)
        self.assertEqual(self.call('review.auto_apply', **params)['changed'], 0)
        self.assertEqual(self.current()['segments'], [first, second])

    def test_uncertain_term_with_real_page_still_requires_a_person(self):
        ref=self.import_text('术语：神经调节','课件.txt')['segments'][0]
        edits=self.edits()
        edit=edits['segments'][0]['edits'][0]
        edit.update(kind='术语',confidence='需确认',sourceIds=[ref['id']])
        job,_,_=self.create(edits)
        self.call('cloud.adopt',id=job['id'])
        self.call('review.auto_decide',materialId=self.material['id'])
        self.call('review.auto_apply',materialId=self.material['id'])
        self.assertEqual(self.current()['segments'][0]['text'],'😀神经调结传递信息神经调节。')

    def test_auto_decide_never_promotes_uncited_terms_to_meet_a_quota(self):
        self.material = self.import_text('\n\n'.join(['术语待核'] * 25), '多段.txt')
        edits = [dict(segmentId=s['id'], page=s['page'], edits=[
            dict(start=0, end=2, before='术语', after='术语甲', kind='术语',
                 reason='缺少出处', confidence='需确认', sourceIds=[])
        ]) for s in self.material['segments']]
        job, _, _ = self.create(dict(segments=edits))
        self.call('cloud.adopt', id=job['id'])
        result = self.call('review.auto_decide', materialId=self.material['id'])
        self.assertEqual((result['accepted'], result['ignored'], result['pending']), (0, 25, 0))
        self.assertTrue(all(s['text'] == s['original'] for s in self.current()['segments']))

    def test_auto_apply_recovers_only_unmodified_legacy_anchors(self):
        self.adopted()
        with self.store.db:
            self.store.db.execute("UPDATE proofread_edits SET state='accepted' WHERE segment_id=?",
                                  (self.material['segments'][0]['id'],))
        params = dict(materialId=self.material['id'])
        self.assertEqual(self.call('review.auto_apply', **params)['changed'], 1)
        first = self.current()['segments'][0]
        self.assertEqual(first['text'], '😀神经调节传递信息神经调节。')
        self.store.save_segment(first['id'], first['original'], first['version'])
        self.assertEqual(self.call('review.auto_apply', **params)['changed'], 0)
        self.assertEqual(self.current()['segments'][0]['text'], first['original'])

    def test_auto_decide_accepts_confident_wording_and_keeps_uncertain_edits_for_a_person(self):
        review=self.adopted()
        result=self.call('review.auto_decide',materialId=self.material['id'])
        self.assertEqual(result['accepted'],2)
        self.assertEqual(result['pending'],1)
        states={e['kind']:e['state'] for s in self.call('proofread.list',materialId=self.material['id'])['segments'] for e in s['edits']}
        self.assertEqual(states.get('文字'),'accepted')
        self.assertEqual(states.get('待确认'),'pending')

if __name__=='__main__':unittest.main()
