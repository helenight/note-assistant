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

    def test_ignore_all_resolves_review_without_changing_original_or_version(self):
        review=self.adopted();before=self.current()
        review=self.decide(review,[dict(editId=e['id'],decision='ignore') for s in review['segments'] for e in s['edits']])
        self.assertTrue(all(e['state']=='ignored' for s in review['segments'] for e in s['edits']))
        after=self.current()
        self.assertEqual([s['text'] for s in after['segments']],[s['text'] for s in before['segments']])
        self.assertEqual([s['version'] for s in after['segments']],[s['version'] for s in before['segments']])
        self.assertTrue(all(s['reviewed'] for s in after['segments']),'ignoring every suggestion is the confirmation')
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

    def test_accept_review_applies_the_edit_and_removes_the_line_from_the_queue(self):
        review=self.adopted();span=next(s for s in review['segments'] if any(e['kind']=='文字' for e in s['edits']));edit=next(e for e in span['edits'] if e['kind']=='文字')
        updated=self.call('proofread.accept_review',jobId=review['jobId'],segmentId=span['segmentId'],editId=edit['id'])
        current=self.current()['segments'][0]
        self.assertEqual(current['text'],'😀神经调节传递信息神经调结。');self.assertEqual(current['reviewed'],1)
        self.assertEqual(next(e['state'] for s in updated['segments'] for e in s['edits'] if e['id']==edit['id']),'accepted')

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

    def test_auto_decide_accepts_confident_wording_and_keeps_uncertain_edits_for_a_person(self):
        review=self.adopted()
        result=self.call('review.auto_decide',materialId=self.material['id'])
        self.assertEqual(result['accepted'],2)
        self.assertEqual(result['pending'],1)
        states={e['kind']:e['state'] for s in self.call('proofread.list',materialId=self.material['id'])['segments'] for e in s['edits']}
        self.assertEqual(states.get('文字'),'accepted')
        self.assertEqual(states.get('待确认'),'pending')

if __name__=='__main__':unittest.main()
