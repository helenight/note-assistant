import tempfile
import unittest
from pathlib import Path
from worker.main import Store
from worker import review_assist as assist


def edit(before,after,kind='文字',**extra):
    return dict(start=0,end=len(before),before=before,after=after,reason='重复',kind=kind,confidence='较确定',sourceIds=[],**extra)


class ReviewAssistTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.store=Store(Path(self.temp.name)/'library')
        self.addCleanup(self.store.db.close)
        self.call=self.store.dispatch
        course=self.store.create_course('生理学')
        self.lesson=self.store.create_lesson(course['id'],'消化')
        path=Path(self.temp.name)/'lecture.txt'
        path.write_text('胃泌素胃泌素促进分泌。\n\n数值增加。',encoding='utf-8')
        self.mid=self.store.import_material(self.lesson['id'],path)['materials'][0]['id']
        snap=self.call('cloud.snapshot',dict(action='proofread',materialId=self.mid))
        a,b=snap['materialSegments'];self.a=a['id'];self.b=b['id']
        self.job=self.finish(snap,dict(segments=[dict(segmentId=self.a,page=a['page'],edits=[edit('胃泌素胃泌素','胃泌素')]),dict(segmentId=self.b,page=b['page'],edits=[edit('数值增加','数值减少')])]))
        self.call('cloud.adopt',dict(id=self.job))
    def finish(self,snap,result):
        key=self.call('cloud.quote',dict(snapshot=snap,model='fixture',reserved=0))['id']
        self.call('cloud.claim',dict(id=key))
        job=self.call('cloud.finish',dict(id=key,result=result,cost=0))
        self.assertEqual(job['status'],'completed',job.get('error'))
        return key
    def local(self):
        p=self.call('review.assist_preview',dict(materialId=self.mid))
        self.assertEqual(p['counts']['confirmed'],1)
        self.assertNotIn('snapshot',p)
        return self.call('review.assist_local',dict(materialId=self.mid,signature=p['signature']))['jobId']
    def test_apply_undo_and_current_edition(self):
        run=self.local()
        self.assertTrue(self.store.exists('segments',self.a)['reviewed'])
        self.assertFalse(self.store.exists('segments',self.b)['reviewed'])
        self.assertEqual(self.store.notes_store.pending_proofread_segments(self.store,self.mid),{self.b})
        self.assertEqual(self.call('proofread.list',dict(materialId=self.mid))['jobId'],self.job)
        self.call('review.assist_undo',dict(jobId=run))
        self.assertEqual(self.store.exists('segments',self.a)['text'],'胃泌素胃泌素促进分泌。')
        self.assertEqual(self.store.notes_store.pending_proofread_segments(self.store,self.mid),{self.a,self.b})
        with self.assertRaises(ValueError):self.call('review.assist_undo',dict(jobId=run))

    def test_speech_scope_is_bound_to_preview_and_undo(self):
        params=dict(materialId=self.mid,speechOnly=True)
        p=self.call('review.assist_preview',params)
        self.assertEqual(p['counts']['confirmed'],1)
        with self.assertRaises(ValueError):
            self.call('review.assist_local',dict(materialId=self.mid,signature=p['signature']))
        run=self.call('review.assist_local',dict(**params,signature=p['signature']))
        self.assertTrue(self.store.exists('segments',self.a)['reviewed'])
        self.assertFalse(self.store.exists('segments',self.b)['reviewed'])
        self.call('review.assist_undo',dict(jobId=run['jobId']))
        self.assertFalse(self.store.exists('segments',self.a)['reviewed'])

    def test_speech_only_validates_the_entire_change(self):
        def check(a,b,**extra):
            e=edit(a,b,id='e')
            e.update(extra)
            snap=dict(assistLocal=True,localRules=2,speechOnly=True,assistTargets=[dict(id='s',text=a,edits=[e])])
            return assist.assess(snap,assist.local_plan(snap))['counts']['confirmed']
        a='经常会见在一些肿瘤细胞当中发生'
        b='经常会见于一些肿瘤细胞当中'
        for old,new in [(a,b),('选择性的结合','选择性地结合'),('另外一另外一种','另外一种'),('我们想啊，这个细胞','我们想，这个细胞')]:
            self.assertEqual(check(old,new),1,old)
        for old,new in [(a,b.replace('肿瘤','正常')),('灵活性','酶活性'),('5种，4种','4种'),
                        ('不不表达','不表达'),('肌动蛋白','机动蛋白'),('有呃逆症状','有逆症状'),
                        ('总和','种核'),('这个这个抑制','这个促进'),('这个这个','')]:
            self.assertEqual(check(old,new),0,old)
        for extra in [dict(kind='术语'),dict(confidence='需确认'),dict(separateReview=True),dict(suggestedAfter=b),dict(reason='请回听')]:
            self.assertEqual(check(a,b,**extra),0)

    def test_mixed_speech_and_term_never_confirms(self):
        first=edit('这个这个','这个',id='e1')
        second=edit('机动蛋白','肌动蛋白','术语',id='e2')
        second.update(start=4,end=8)
        span=dict(id='s',text='这个这个机动蛋白',edits=[first,second])
        snap=dict(assistLocal=True,localRules=2,speechOnly=True,assistTargets=[span])
        plan=assist.assess(snap,assist.local_plan(snap))
        self.assertEqual([e['decision'] for e in plan['decisions'][0]['edits']],['accept','manual'])
        self.assertFalse(plan['decisions'][0]['confirm'])

    def test_free_restart_preserves_every_other_character(self):
        def check(old,new):
            e=edit(old,new,id='e')
            s=dict(assistLocal=True,localRules=3,assistTargets=[dict(id='s',text=old,edits=[e])])
            return assist.assess(s,assist.local_plan(s))['counts']['confirmed']
        for old,new in [('它它可能不容易兴奋了','它可能不容易兴奋了'),
                        ('好像好像它就不疼了','好像它就不疼了'),
                        ('大家都都刚吃完，或者正在正在吃饭 啊。','大家都刚吃完，或者正在吃饭啊。')]:
            self.assertEqual(check(old,new),1,old)
        for old,new in [('它它不兴奋','它兴奋'),('它它促进','它抑制'),('不不表达','不表达'),
                        ('浓度为22','浓度为2'),('它它是ATP','它是ADP'),('它它的','它的的')]:
            self.assertEqual(check(old,new),0,old)

    def test_paid_filter_excludes_impossible_and_free_segments(self):
        params=dict(action='proofread',materialId=self.mid,assist=True,reduceOnly=True)
        for independent in (True,False):
            with self.assertRaisesRegex(ValueError,'不需要付费'):
                self.call('cloud.snapshot',dict(params,independentReview=independent))
        preview=self.call('review.assist_preview',dict(materialId=self.mid))
        self.assertEqual(preview['paid'],dict(independent=0,second=0))
        self.assertEqual(preview['counts']['confirmed'],1)

    def test_paid_filter_skips_completed_review_even_before_adoption(self):
        snap=self.call('cloud.snapshot',dict(action='proofread',materialId=self.mid))
        a,b=snap['materialSegments']
        restart=dict(edit('胃泌素胃泌素','胃泌素'),confidence='需确认')
        key=self.finish(snap,dict(segments=[dict(segmentId=self.a,page=a['page'],edits=[restart]),
                                           dict(segmentId=self.b,page=b['page'],edits=[edit('数值增加','数值减少')])]))
        self.call('cloud.adopt',dict(id=key))
        params=dict(action='proofread',materialId=self.mid,assist=True,independentReview=True,reduceOnly=True)
        first=self.call('cloud.snapshot',params)
        self.assertEqual([t['id'] for t in first['assistTargets']],[self.a])
        self.finish(first,dict(decisions=[]))
        self.assertEqual(self.call('review.assist_preview',dict(materialId=self.mid))['paid']['independent'],0)
        with self.assertRaisesRegex(ValueError,'不需要付费'):self.call('cloud.snapshot',params)

    def test_both_paid_routes_require_matching_context_and_two_actual_citations(self):
        old,new='长城诱导作用','长程诱导作用'
        e=edit(old,new,'术语',id='e')
        e.update(confidence='需确认',sourceIds=['a'])
        span=dict(id='s',text=old+'是远距离的诱导',edits=[e],currentStart=0)
        pages=[dict(id='a',materialId='book',text='称为长程诱导作用。'),dict(id='b',materialId='slides',text='• 长程诱导作用')]
        for independent in (True,False):
            snap=dict(assistRules=4,independentReview=int(independent),assistTargets=[span],referenceEvidence=pages)
            vote=dict(editId='e',decision='accept',independentText=new,evidence=[dict(sourceId=p['id'],quote=p['text']) for p in pages])
            def count():
                plan=assist.assess(snap,dict(decisions=[dict(segmentId='s',edits=[vote])]))
                self.assertEqual(assist.assess(snap,plan),plan)
                return plan['counts']['confirmed']
            self.assertEqual(count(),1)
            vote['decision']='manual'
            self.assertEqual(count(),0)
            vote['decision']='accept'
            vote['evidence'].pop()
            self.assertEqual(count(),0)
    def test_manual_edit_protected(self):
        run=self.local()
        self.store.save_segment(self.a,'已手改',self.store.exists('segments',self.a)['version'])
        with self.assertRaises(ValueError):self.call('review.assist_undo',dict(jobId=run))
        self.assertEqual(self.store.exists('segments',self.a)['text'],'已手改')

    def test_manual_keep_checks_whole_warning_and_preserves_text(self):
        snap=self.call('cloud.snapshot',dict(action='proofread',materialId=self.mid))
        a,b=snap['materialSegments']
        question=edit('胃泌素','胃泌素','待确认')
        other=dict(question,start=3,end=6)
        key=self.finish(snap,dict(segments=[dict(segmentId=self.a,page=a['page'],edits=[question,other]),
                                           dict(segmentId=self.b,page=b['page'],edits=[edit('数值增加','数值减少')])]))
        self.call('cloud.adopt',dict(id=key))
        review=self.call('proofread.list',dict(materialId=self.mid))
        edits={s['segmentId']:[dict(editId=e['id'],decision='confirmUnchanged') for e in s['edits']] for s in review['segments']}
        params=dict(jobId=key,finishSelected=True,expectedVersions={self.a:a['version'],self.b:b['version']})
        for invalid in [edits[self.a][:1],edits[self.b],edits[self.a]+edits[self.b]]:
            with self.assertRaises(ValueError):self.call('proofread.decide',dict(params,choices=invalid))
        self.call('proofread.decide',dict(params,choices=edits[self.a]))
        self.assertEqual(self.store.exists('segments',self.a)['text'],a['text'])
        self.assertTrue(self.store.exists('segments',self.a)['reviewed'])
        self.assertFalse(self.store.exists('segments',self.b)['reviewed'])
        self.assertEqual(self.store.rows('select mode from segment_review_mode where segment_id=?',(self.a,))[0]['mode'],'manual')
    def test_explicit_group_confirmation_leaves_other_work_pending(self):
        review=self.call('proofread.list',dict(materialId=self.mid))
        a=next(s for s in review['segments'] if s['segmentId']==self.a)
        p=dict(jobId=self.job,choices=[dict(editId=a['edits'][0]['id'],decision='accept')],finishSelected=True,expectedVersions={self.a:a['expectedVersion']})
        self.call('proofread.decide',p)
        self.assertTrue(self.store.exists('segments',self.a)['reviewed'])
        self.assertFalse(self.store.exists('segments',self.b)['reviewed'])
        self.assertEqual(self.store.rows('SELECT mode FROM segment_review_mode WHERE segment_id=?',(self.a,))[0]['mode'],'manual')
        with self.assertRaises(ValueError):self.call('proofread.decide',p)

    def test_manually_reconfirmed_edition_cannot_be_undone(self):
        run=self.local()
        self.store.confirm_segment(self.a,self.store.exists('segments',self.a)['version'])
        with self.assertRaises(ValueError):self.call('review.assist_undo',dict(jobId=run))

    def test_stale_preview(self):
        plan=self.call('review.assist_preview',dict(materialId=self.mid))
        self.store.save_segment(self.b,'修订',1)
        with self.assertRaises(ValueError):self.call('review.assist_local',dict(materialId=self.mid,signature=plan['signature']))
        self.assertFalse(self.store.exists('segments',self.a)['reviewed'])
    def test_mixed_manual_confirmation_and_independent_notes(self):
        params=dict(materialId=self.mid,jobId=self.job)
        snap=self.call('cloud.snapshot',dict(action='proofread',materialId=self.mid,assist=True,independentReview=True))
        a,b=[next(t for t in snap['assistTargets'] if t['id']==sid) for sid in (self.a,self.b)]
        ea,eb=a['edits'][0]['id'],b['edits'][0]['id']
        raw=dict(decisions=[dict(segmentId=self.b,edits=[dict(editId=eb,independentText='数值增加',decision='manual',reason='听原文')])])
        key=self.finish(snap,raw)
        self.assertEqual(self.call('review.assist_comparison',params),{})
        self.call('cloud.adopt',dict(id=key))
        notes=self.call('review.assist_comparison',params)
        self.assertEqual(notes[eb],dict(answer='数值增加',reason='听原文'))
        self.assertEqual(self.call('review.assist_comparison',dict(params,jobId='other')),{})
        choices=[dict(editId=ea,decision='accept'),dict(editId=eb,decision='keepOriginal')]
        p=dict(jobId=self.job,choices=choices,finishSelected=True,expectedVersions={self.a:a['version'],self.b:b['version']})
        with self.assertRaises(ValueError):self.call('proofread.decide',dict(p,finishSelected=False))
        with self.assertRaises(ValueError):self.call('proofread.decide',dict(p,expectedVersions={self.a:a['version'],self.b:-1}))
        self.assertFalse(self.store.exists('segments',self.a)['reviewed'])
        self.call('proofread.decide',p)
        self.assertEqual(self.store.exists('segments',self.a)['text'],'胃泌素促进分泌。')
        self.assertEqual(self.store.exists('segments',self.b)['text'],'数值增加。')
        self.assertTrue(all(self.store.exists('segments',sid)['reviewed'] for sid in (self.a,self.b)))
        self.assertEqual(self.call('review.assist_comparison',params),{})
    def test_single_review_cannot_convert_an_old_vote_into_an_independent_answer(self):
        snap=self.call('cloud.snapshot',dict(action='proofread',materialId=self.mid,assist=True,independentReview=True))
        self.assertEqual(snap.get('independentReview'),1)
        target=next(t for t in snap['assistTargets'] if t['id']==self.a)
        self.assertEqual(target['currentStart'],0)
        vote=dict(editId=target['edits'][0]['id'],decision='accept')
        raw=dict(decisions=[dict(segmentId=self.a,edits=[vote])])
        self.assertEqual(assist.assess(snap,raw)['counts']['confirmed'],0)
        vote['independentText']='胃泌素'
        plan=assist.assess(snap,raw)
        self.assertEqual(plan['counts']['confirmed'],1)
        self.assertEqual(assist.assess(snap,plan),plan)
        vote['independentText']='另一种'
        self.assertEqual(assist.assess(snap,raw)['counts']['confirmed'],0)
        vote['independentText']='胃泌素'
        key=self.finish(snap,raw)
        self.call('cloud.adopt',dict(id=key))
        self.assertEqual(self.store.exists('segments',self.a)['text'],'胃泌素促进分泌。')
        self.assertFalse(self.store.exists('segments',self.b)['reviewed'])
        self.call('review.assist_undo',dict(jobId=key))
        self.assertFalse(self.store.exists('segments',self.a)['reviewed'])
    def test_single_anchor_follows_accepted_edits_not_first_occurrence(self):
        base='😀原词和原词'
        first=dict(edit('原词','较长的词'),start=1,end=3,state='accepted')
        last=dict(edit('原词','新词'),start=4,end=6,state='pending')
        span=dict(baseText=base,edits=[first,last])
        now='😀较长的词和原词'
        self.assertEqual(assist.single_anchor(span,now),6)
        self.assertIsNone(assist.single_anchor(span,'前'+now))
        for state in ('flagged','pending'):
            self.assertIsNone(assist.single_anchor(dict(span,edits=[dict(first,state=state),last]),base))
        for change in (dict(after=' '),dict(after=''),dict(localSeedSources=['a'])):
            self.assertIsNone(assist.single_anchor(dict(span,edits=[first,dict(last,**change)]),now))

    def test_independent_spelling_requires_own_verifiable_distinct_materials(self):
        e=edit('发放动作定位了','发放动作电位了',id='e')
        t=dict(id='s',text=e['before'],edits=[e],currentStart=0)
        pages=[dict(id='a',materialId='book',text='神经元动作电位'),dict(id='b',materialId='slides',text='发放动作电位')]
        snap=dict(independentReview=1,assistTargets=[t],referenceEvidence=pages)
        v=dict(editId='e',decision='accept',independentText=e['after'],
               evidence=[dict(sourceId=p['id'],quote=p['text']) for p in pages])
        def check(n):
            plan=assist.assess(snap,dict(decisions=[dict(segmentId='s',edits=[v])]))
            self.assertEqual(plan['counts']['confirmed'],n)
            self.assertEqual(assist.assess(snap,plan),plan)
            return plan['decisions'][0]['edits'][0]
        check(1)
        pages[1]['materialId']='book'
        check(0)
        pages[1]['materialId']='slides'
        v['independentText']='另一个答案'
        self.assertEqual(len(check(0)['evidence']),2)
        v['independentText']=e['after']
        pages[1]['text']='无关引文'
        self.assertEqual(len(check(0)['evidence']),1)
        pages[1]['text']='发放动作电位'
        snap['termMemory']=[dict(before='动作定位',after='其他写法')]
        check(0)
        snap['termMemory']=[]
        e.update(kind='待确认',suggestedAfter=e['after'],after=e['before'])
        check(0)

    def test_independent_agreement_alone_is_not_permission(self):
        for a,b,expected in [('这种，呃，与其他','这种，与其他','accept'),('最 呃最出名','最出名','accept'),
                             ('呃逆','逆','manual'),('非非活性','非活性','manual'),('否否认','否认','manual'),
                             ('两个两个','两个','manual'),('总和','种核','manual'),('增加','减少','manual')]:
            e=dict(edit(a,b),confidence='需确认')
            s=dict(text=a,currentStart=0,edits=[e])
            v=dict(decision='accept',independentText=b)
            self.assertEqual(assist.independent_decision(s,e,v,{},[])[0],expected,a)
            v['decision']='manual'
            self.assertEqual(assist.independent_decision(s,e,v,{},[])[0],'manual')

    def test_missing_or_duplicate_reply_never_confirms(self):
        snap=self.call('cloud.snapshot',dict(action='proofread',materialId=self.mid,assist=True))
        self.assertEqual(assist.assess(snap,dict(decisions=[]))['counts']['confirmed'],0)
        raw=assist.local_plan(snap)
        raw['decisions'][0]['edits']*=2
        self.assertEqual(assist.assess(snap,raw)['counts']['confirmed'],0)
    def test_term_requires_independent_sources_or_memory(self):
        e=edit('细胞外机制','细胞外基质','术语',id='e')
        e['sourceIds']=['a','b']
        snap=dict(assistTargets=[dict(id='s',text=e['before'],edits=[e])],referenceEvidence=[dict(id=k,materialId=k,text='分泌细胞外基质') for k in 'ab'])
        response=dict(decisions=[dict(segmentId='s',edits=[dict(editId='e',decision='accept',evidence=[dict(sourceId='a',quote='细胞外基质')])])])
        def count():return assist.assess(snap,response)['counts']['confirmed']
        self.assertEqual(count(),0)
        snap['termMemory']=[dict(before=e['before'],after=e['after'])]
        self.assertEqual(count(),1)
        snap['termMemory']=[]
        response['decisions'][0]['edits'][0]['evidence'].append(dict(sourceId='b',quote='细胞外基质'))
        self.assertEqual(count(),1)
        snap['referenceEvidence'][1]['text']='没有这条引文'
        self.assertEqual(count(),0)
    def test_clipped_audio_never_replaces_transcript(self):
        self.store.db.execute("UPDATE materials SET kind='audio' WHERE id=?",(self.mid,))
        self.store.db.execute("INSERT INTO segment_times VALUES(?,1,6,'test')",(self.a,))
        self.store.db.commit()
        snap=dict(action='audio',materialId=self.mid,audioId=self.mid,target=self.lesson['id'],evidence=[],blocks=[],materialSegments=self.store.rows('SELECT id,version,text,reviewed FROM segments WHERE material_id=? ORDER BY position,id',(self.mid,)))
        snap['reviewClip']=assist.clip_range(self.store,snap,self.a)
        self.assertEqual((snap['reviewClip']['start'],snap['reviewClip']['end']),(0,8))
        key=self.finish(snap,dict(segments=[dict(page='00:00',text='只作参考')]))
        self.call('cloud.adopt',dict(id=key))
        self.assertEqual(self.store.exists('segments',self.a)['text'],'胃泌素胃泌素促进分泌。')
        self.assertEqual(self.store.rows('SELECT text FROM review_audio_evidence')[0]['text'],'只作参考')
        self.store.db.execute('UPDATE segment_times SET end=102 WHERE segment_id=?',(self.a,))
        with self.assertRaises(ValueError):assist.clip_range(self.store,snap,self.a)
    def test_risky_changes(self):
        for a,b in [('不不','不'),('2.5','25'),('促进促进','促进'),('A+B','A-B'),('无无','无'),('灵活性','酶活性')]:
            self.assertFalse(assist.mechanical(edit(a,b)))

    def test_conservative_speech_cleanup(self):
        for a,b in [('通信这个这个这个词','通信这个词'),('它当当当然','它当然'),('这这样的一个','这样的一个'),
                    ('被被分到','被分到'),('一个呃嗜中性粒细胞','一个嗜中性粒细胞'),
                    ('组织培。 培养的技术','组织培养的技术'),('肌球蛋白myosin','肌球蛋白 myosin')]:
            self.assertTrue(assist.mechanical(edit(a,b)),a)
        for a,b in [('它会。','它会……'),('membrane.  they','membrane. They')]:
            self.assertTrue(assist.mechanical(edit(a,b,'标点')),a)
        for a,b in [('人人','人'),('看看','看'),('常常','常'),('仅仅','仅'),('有呃逆症状','有逆症状'),
                    ('它有5种','它有4种'),('两次两次','两次'),('是不是？','是不是，'),('细胞A B','细胞AB'),
                    ('A²','A'),('Na⁺','Na'),('一个呃蛋白','一个酶'),('核酸，核酸？','核酸。')]:
            self.assertFalse(assist.mechanical(edit(a,b)),a)

    def test_evidence_checks_actual_substitution_not_entire_sentence(self):
        e=edit('因为在突出前细胞呢','因为在突触前细胞呢','术语',id='e')
        e.update(sourceIds=['a'],confidence='需确认')
        snap=dict(assistTargets=[dict(id='s',text=e['before'],edits=[e])],referenceEvidence=[
            dict(id='a',materialId='book',text='刺激突触前膜'),dict(id='b',materialId='ppt',text='突触信号传递')])
        vote=dict(editId='e',decision='accept',evidence=[dict(sourceId='a',quote='刺激突触前膜'),dict(sourceId='b',quote='突触信号传递')])
        raw=dict(decisions=[dict(segmentId='s',edits=[vote])])
        def count():return assist.assess(snap,raw)['counts']['confirmed']
        self.assertEqual(count(),1)
        snap['referenceEvidence'][1]['materialId']='book'
        self.assertEqual(count(),0)
        snap['referenceEvidence'][1]['materialId']='ppt'
        snap['referenceEvidence'][1]['useTerms']=False
        self.assertEqual(count(),0)
        snap['referenceEvidence'][1]['useTerms']=True
        snap['referenceUsedIds']=['b']
        self.assertEqual(count(),0)
        snap['referenceUsedIds']=['a','b']
        snap['referenceEvidence'][1]['text']+='突出前细胞'
        self.assertEqual(count(),0)
        snap['referenceEvidence'][1]['text']='突触信号传递'
        e['after']='因为在突触后细胞呢'
        self.assertEqual(count(),0)

    def test_raw_vote_is_audit_only_and_assess_is_idempotent(self):
        e=edit('机动蛋白单体','肌动蛋白单体','术语',id='e')
        e['sourceIds']=['a']
        snap=dict(assistTargets=[dict(id='s',text=e['before'],edits=[e])],
                  referenceEvidence=[dict(id='a',materialId='book',text='肌动蛋白')])
        vote=dict(editId='e',decision='accept',evidence=[dict(sourceId='a',quote='肌动蛋白')])
        plan=assist.assess(snap,dict(decisions=[dict(segmentId='s',edits=[vote])]))
        item=plan['decisions'][0]['edits'][0]
        self.assertEqual((item['modelDecision'],item['decision']),('accept','manual'))
        snap['termMemory']=[dict(before='机动蛋白',after='肌动蛋白')]
        self.assertEqual(assist.assess(snap,plan),plan)
        del item['modelDecision']
        self.assertIsNone(assist.assess(snap,plan)['decisions'][0]['edits'][0]['modelDecision'])
        self.assertEqual(assist.assess(snap,plan)['counts']['confirmed'],0)

    def test_local_homophone_never_becomes_a_style_decision(self):
        e=edit('总和','总和','待确认',id='e')
        e.update(localSeedSources=['slide'],suggestedAfter='种核',reason='原建议：文字风格')
        snap=dict(assistTargets=[dict(id='s',text='总和',edits=[e])])
        for decision in ('accept','keep'):
            vote=dict(editId='e',decision=decision)
            plan=assist.assess(snap,dict(decisions=[dict(segmentId='s',edits=[vote])]))
            self.assertEqual(plan['counts']['manual'],1)
            self.assertIn('种核',plan['decisions'][0]['edits'][0]['reason'])
            self.assertEqual(plan['counts']['confirmed'],0)

    def test_no_global_replacement_or_semantic_term_rewrites(self):
        for a,b in [('总和','种核'),('灵活性','酶活性'),('丝分裂期','丝分裂器'),('微管','微丝'),
                    ('acting as','actin as'),('突出作用','突触作用'),('机动蛋白增加','肌动蛋白减少')]:
            self.assertIsNone(assist.term_pair(edit(a,b,'术语'),'肌动蛋白 '+a))
        self.assertEqual(assist.term_pair(edit('acting','actin','术语'),'肌动蛋白 acting'),('acting','actin'))
        self.assertFalse(assist.contains_term('interacting','actin'))


class LocalPreviewTests(unittest.TestCase):
    def plan(self,before,after,context,term,kind='术语',mutate=None):
        e=edit(before,after,kind,id='e')
        e.update(start=context.index(before),end=context.index(before)+len(before),sourceIds=['a'])
        t=dict(id='s',text=context,edits=[e])
        snap=dict(assistLocal=True,localRules=2,assistTargets=[t],
                  referenceEvidence=[dict(id=k,materialId=k,location=k+' / 第 1 页',text=term+'的结构'+k) for k in 'ab'])
        if mutate:mutate(snap,e)
        result=assist.assess(snap,assist.local_plan(snap))
        self.assertEqual(assist.assess(snap,result),result)
        return result['decisions'][0]

    def test_exact_spelling_requires_two_materials_a_direct_source_and_context(self):
        args=('动力微管','动粒微管','纺锤体上的动力微管','动粒微管')
        d=self.plan(*args)
        self.assertTrue(d['confirm'])
        self.assertEqual(len(d['edits'][0]['evidence']),2)
        for change in [lambda s,e:s.update(localRules=1),lambda s,e:s.update(referenceUsedIds=['a']),
                       lambda s,e:e.update(sourceIds=['other']),lambda s,e:s['referenceEvidence'][1].update(materialId='a'),
                       lambda s,e:s['referenceEvidence'][1].update(role='lecture'),
                       lambda s,e:s['referenceEvidence'][1].update(useTerms=False),
                       lambda s,e:s['referenceEvidence'][0].update(text='动力微管和动粒微管'),
                       lambda s,e:s.update(termMemory=[dict(before='动力微管',after='极间微管')]),
                       lambda s,e:s['assistTargets'][0].update(flagged=True)]:
            self.assertFalse(self.plan(*args,mutate=change)['confirm'])
        self.assertFalse(self.plan('动力微管','动粒微管','讨论动力微管','动粒微管')['confirm'])
        self.assertFalse(self.plan('动力微管增加','动粒微管减少','纺锤体动力微管增加','动粒微管')['confirm'])
        self.assertFalse(self.plan('总和','种核','微丝提供一个总和','种核')['confirm'])

    def test_exact_spacing_and_stutters_never_swallow_quantities_or_negation(self):
        for a,b in [('我们身我们身体','我们身体'),('要要要填证明','要填证明'),
                    ('它它会会出现','它会出现'),('这是呃，这个过程','这是这个过程'),
                    ('如何搞 like type type GLP  one。','如何搞 like type type GLP one。')]:
            self.assertTrue(self.plan(a,b,a,'','文字')['confirm'],a)
        for a,b in [('不能不能直接','不能直接'),('要不要','要'),('十十','十'),('呃逆','逆'),
                    ('无无效','无效'),('有有丝分裂','有丝分裂'),('A B','AB'),('N A','NA'),
                    ('细胞增加','细胞减少'),('两两配对','两配对'),('一一对应','一对应')]:
            self.assertFalse(self.plan(a,b,a,'','文字')['confirm'],a)

    def test_incorrect_cut_in_named_phase_is_kept_not_rewritten(self):
        d=self.plan('丝分裂期','丝分裂器','进入有丝分裂期之后','有丝分裂期。有丝分裂器')
        self.assertTrue(d['confirm'])
        self.assertEqual(d['edits'][0]['decision'],'keep')
        self.assertFalse(self.plan('丝分裂期','丝分裂器','丝分裂期之后','有丝分裂期')['confirm'])
        self.assertFalse(self.plan('丝分裂期','丝分裂器','细胞周期中组装有丝分裂期','有丝分裂期。有丝分裂器')['confirm'])
        self.assertFalse(self.plan('细胞交往','细胞焦亡','凋亡后进行细胞交往','细胞焦亡')['confirm'])
        self.assertFalse(self.plan('camp','cAMP','第二信使scamp','cAMP')['confirm'])
        self.assertFalse(self.plan('but ','but','but not','',kind='文字')['confirm'])


class LessonQuoteTests(unittest.TestCase):
    def setUp(self):
        self.snap=dict(assistRules=3,assistTargets=[],referenceEvidence=[
            dict(id='a',materialId='book',text='突触前膜含有肌动蛋白（actin）'),
            dict(id='b',materialId='slides',text='突触信号传递。微丝由肌动蛋白组成。actin filament'),
            dict(id='c',materialId='book',text='肌动蛋白单体')])
        self.raw=dict(decisions=[])

    def add(self,before,after,source,quotes,context='',decision='accept'):
        sid=str(len(self.snap['assistTargets']))
        e=edit(before,after,'术语',id='e'+sid)
        e.update(sourceIds=[source],confidence='需确认')
        self.snap['assistTargets'].append(dict(id=sid,page='时间'+sid,text=before+context,edits=[e]))
        vote=dict(editId=e['id'],decision=decision,evidence=[dict(sourceId=k,quote=v) for k,v in quotes])
        self.raw['decisions'].append(dict(segmentId=sid,edits=[vote]))
        return vote

    def assess(self):
        plan=assist.assess(self.snap,self.raw)
        self.assertEqual(assist.assess(self.snap,plan),plan)
        return plan

    def test_complementary_sources_order_independence_and_direction(self):
        self.add('突出前细胞','突触前细胞','a',[('a','突触前膜')])
        self.add('突出信号传递','突触信号传递','b',[('b','突触信号传递')])
        self.add('突出后细胞','突触后细胞','a',[('a','突触前膜')])
        self.raw['decisions'].reverse()
        plan=self.assess()
        self.assertEqual([d['confirm'] for d in plan['decisions']],[True,True,False])
        v=plan['decisions'][0]['edits'][0]
        self.assertIn('时间1',v['reason'])
        self.assertEqual(v['evidence'][1]['borrowedFrom'],'e1')
        self.snap['referenceEvidence'][1]['materialId']='book'
        self.assertEqual(self.assess()['counts']['accepted'],0)

    def test_no_old_preview_upgrade_or_relay_of_borrowed_quotes(self):
        self.add('机动蛋白单体','肌动蛋白单体','a',[('a','肌动蛋白'),('b','肌动蛋白')])
        self.add('机动蛋白','肌动蛋白','c',[],context='加入微丝')
        self.snap['assistRules']=2
        old=self.assess()
        self.assertEqual(old['counts']['confirmed'],1)
        self.snap['assistRules']=3
        self.assertEqual(assist.assess(self.snap,old),old)
        plan=self.assess()
        self.assertEqual(plan['counts']['confirmed'],2)
        plan['decisions'].pop(0)
        self.assertEqual(assist.assess(self.snap,plan)['counts']['confirmed'],0)

    def test_no_sharing_without_context_unique_vote_or_own_first_round_source(self):
        self.add('机动蛋白单体','肌动蛋白单体','a',[('a','肌动蛋白'),('b','肌动蛋白')])
        self.add('机动蛋白','肌动蛋白','c',[],context='和其他分子')
        self.add('机动蛋白','肌动蛋白','c',[],context='加入微丝',decision='manual')
        self.add('机动蛋白','肌动蛋白','missing',[],context='加入微丝')
        v=self.add('机动蛋白','肌动蛋白','c',[],context='加入微丝')
        self.raw['decisions'][-1]['edits'].append(v)
        self.add('机动蛋白','肌动蛋白','c',[],context='加入微丝')
        self.snap['assistTargets'][-1]['flagged']=True
        self.assertEqual(self.assess()['counts']['confirmed'],1)

    def test_english_requires_literal_bilingual_definition_and_local_evidence(self):
        self.add('Acting','actin','a',[('a','肌动蛋白（actin）'),('b','actin filament')],context='也叫肌动蛋白')
        self.add('acting','actin','c',[('b','actin filament')],context='也叫肌动蛋白')
        self.add('acting','actin','c',[('b','actin filament')],context=' as a motor，微丝')
        self.add('acting','actin','c',[],context='也叫肌动蛋白')
        self.assertEqual(self.assess()['counts']['confirmed'],2)
        self.raw['decisions'][0]['edits'][0]['evidence'][0]['quote']='actin'
        self.assertEqual(self.assess()['counts']['confirmed'],1)
        self.snap['referenceEvidence'][0]['text']='interacting'
        self.assertEqual(self.assess()['counts']['confirmed'],0)

    def test_anchors_and_excluded_pages_cannot_seed_the_pool(self):
        self.add('机动蛋白单体','肌动蛋白单体','a',[('a','肌动蛋白'),('b','肌动蛋白')])
        self.add('机动蛋白','肌动蛋白','c',[],context='加入微丝')
        self.snap['referenceEvidence'][1]['role']='ignore'
        self.assertEqual(self.assess()['counts']['confirmed'],0)
        self.snap['referenceEvidence'][1]['role']='reference'
        self.snap['assistTargets'][0]['text']='改过的原文'
        self.assertEqual(self.assess()['counts']['confirmed'],0)
