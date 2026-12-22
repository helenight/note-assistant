import unittest
from worker.note_finalizer import finalize,card_hash,summary_paragraph

class FinalizerTests(unittest.TestCase):
    def test_same_hash_summary_is_refreshed_if_verified_graph_details_were_skipped(self):
        passages=['图表第%d条观察，完整保留标记、方向和单位，不以省略号结束。'%i for i in range(9)]
        card=dict(key='a',title='示例图',text='## 图示要点\n\n'+'\n\n'.join(passages),sourceIds=['s'],verifiedVisualFields=[dict(text=t,sourceId='r') for t in passages])
        value=dict(title=card['title'],text=passages[0],cardKeys=['a'],cardHash=card_hash(card),sourceIds=['s'])
        result=dict(blocks=[card],summary=[value],quality=dict(summary=dict(synchronized=True)))
        clean=finalize(dict(evidence=[]),result)
        for passage in passages:self.assertIn(passage,clean['summary'][0]['text'])
        self.assertEqual(clean['blocks'][0]['text'],card['text'])
        self.assertEqual(finalize(dict(evidence=[]),clean),clean)
        card['summaryExcludedQuotes']=[passages[4]]
        self.assertNotIn(passages[4],summary_paragraph(card))

    def test_an_unresolved_only_assertion_is_not_promoted_to_a_confident_summary(self):
        quote='发动蛋白利用ATP形成小泡。'
        card=dict(key='a',title='胞吞',text=quote+'\n\n> 资料疑点：能量分子尚无法核实。',sourceIds=['s'],summaryExcludedQuotes=[quote])
        result=dict(blocks=[card],summary=[dict(title='旧摘要',text=quote,sourceIds=['s'],cardKeys=['a'],cardHash='stale')],quality=dict(summary=dict(synchronized=True)))
        clean=finalize(dict(evidence=[dict(id='s',role='lecture',text=quote)]),result)
        self.assertNotIn(quote,clean['summary'][0]['text'])
        self.assertIn('未核实',clean['summary'][0]['text'])
        self.assertEqual(clean['blocks'][0]['text'],card['text'])

    def test_supplemental_cards_need_actual_lecture_quotes_and_go_before_later_topics(self):
        text='母体抗体通过母乳传递，经肠上皮细胞进入体内。后面讲信号。'
        snap={'evidence':[{'id':'one','role':'lecture','text':'前面讲运输。'},{'id':'two','role':'lecture','text':text}]}
        def block(key,title,source='two',quotes=[]):return dict(key=key,title=title,text='内容',sourceIds=[source],evidenceQuotes=quotes,relatedKeys=[])
        result={'blocks':[block('a','运输','one'),block('b','信号'),block('extra','参考资料扩写'),block('valid','抗体转运',quotes=[dict(sourceId='two',quote=text[:23])])],'summary':[],'quality':{'scope':{'topics':[dict(key='a'),dict(key='b')]}}}
        clean=finalize(snap,result)
        self.assertEqual([b['title'] for b in clean['blocks']],['运输','抗体转运','信号'])
        self.assertEqual(clean['quality']['localValidation']['supplementalRejected'],['参考资料扩写'])
        self.assertEqual(len(result['blocks']),4)
    def test_unfinished_doubt_annotation_is_localized_without_changing_the_valid_mechanism(self):
        result={'blocks':[dict(key='a',title='机制',text='一般机制。（资料疑点：名称（缩写）若则与\n\n## 其他内容\n实验结果。',sourceIds=[])],'summary':[]}
        clean=finalize({'evidence':[]},result)
        self.assertIn('一般机制。',clean['blocks'][0]['text']);self.assertIn('实验结果。',clean['blocks'][0]['text']);self.assertNotIn('若则与',clean['blocks'][0]['text']);self.assertEqual(clean['quality']['localValidation']['repairedDoubtNotes'],1)
        self.assertEqual(finalize({'evidence':[]},clean),clean)

    def test_verified_supplement_is_included_in_summary_without_another_provider_call(self):
        text='母体抗体通过母乳传递，经肠上皮细胞进入体内，这是课堂讨论的跨细胞转运过程。'
        snapshot={'evidence':[dict(id='one',role='lecture',text=text)]}
        result={'blocks':[dict(key='a',title='原主题',text='原内容',sourceIds=['one']),dict(key='extra',title='跨细胞转运',text=text,sourceIds=['one'],evidenceQuotes=[dict(sourceId='one',quote=text)])],'summary':[dict(title='复习重点',text='原摘要',sourceIds=['one'])],'quality':{'scope':{'topics':[dict(key='a')]}}}
        clean=finalize(snapshot,result);self.assertEqual(len(clean['summary']),2);self.assertEqual(clean['summary'][1]['text'],text)
        self.assertEqual(finalize(snapshot,clean),clean)

    def test_postprocessing_refresh_does_not_promote_a_scientific_risk_to_summary(self):
        risky='这一句的完整循环计数互相矛盾。';safe='下一句说明本课可以确认的一般机制。'
        card=dict(key='k',title='本课机制',text=risky+'\n\n'+safe,sourceIds=['one'],summaryExcludedQuotes=[risky])
        result=dict(blocks=[card],summary=[],quality=dict(summary=dict(synchronized=True)))
        clean=finalize(dict(evidence=[]),result)
        self.assertEqual(clean['summary'][0]['text'],safe)
        self.assertEqual(finalize(dict(evidence=[]),clean),clean)

    def test_abbreviated_keys_do_not_discard_taught_cards_or_their_summaries(self):
        topics=[dict(key='topic-01',title='已讲主题甲'),dict(key='topic-02',title='已讲主题乙')]
        blocks=[dict(key='t01',title='已讲主题甲',text='这是课堂完整解释甲。',sourceIds=['one'],relatedKeys=['t02']),dict(key='t02',title='已讲主题乙',text='这是课堂完整解释乙。',sourceIds=['one'],relatedKeys=['t01'])]
        r=finalize(dict(evidence=[]),dict(blocks=blocks,summary=[],quality=dict(scope=dict(topics=topics),summary=dict(synchronized=True))))
        self.assertEqual([b['key'] for b in r['blocks']],['topic-01','topic-02']);self.assertEqual(len(r['summary']),2);self.assertEqual(r['blocks'][0]['relatedKeys'],['topic-02'])
    def test_study_extras_stay_in_front_without_a_scope_and_no_card_is_deleted(self):
        blocks=[dict(key='n1',title='神经调节',text='神经调节通过反射弧完成。',sourceIds=['one']),dict(key='n2',title='突触传递',text='突触传递依赖神经递质。',sourceIds=['one'])]
        extras=[dict(title='本课总结',text='1. 神经调节。',sourceIds=['one']),dict(title='覆盖与出处',text='覆盖：1/1 段（100.0%）。',sourceIds=['one'])]
        cards=[dict(title=b['title'],text=b['text'],cardKeys=[b['key']],cardHash=card_hash(b),sourceIds=['one']) for b in blocks]
        result=dict(blocks=blocks,summary=extras+cards,quality=dict(workflow='study_notes_v1'))
        clean=finalize(dict(evidence=[]),result)
        self.assertEqual([b['key'] for b in clean['blocks']],['n1','n2'])
        self.assertEqual([s['title'] for s in clean['summary']][:2],['本课总结','覆盖与出处'])
        self.assertEqual(len(clean['summary']),4)
        self.assertEqual(clean['quality']['localValidation']['supplementalRejected'],[])
        self.assertEqual(finalize(dict(evidence=[]),clean),clean)
