import unittest
from worker.note_finalizer import finalize, card_hash

class GeneratedNoteViewTests(unittest.TestCase):
    def payload(self, text, risks=None):
        return dict(blocks=[dict(key='k',title='本课过程',text=text,sourceIds=['L1'],relatedKeys=[])],summary=[],quality=dict(workflow='grounded_cards_v3',summary=dict(synchronized=True),scope=dict(topics=[dict(key='k')]),scientificDoubts=dict(risks=risks or [])))

    def test_processing_explanations_move_to_history_without_becoming_resolved_facts(self):
        meta='【资料疑点】候选笔记原有未讲授的例子，无课堂支持，已删除。'
        concern='关于这一条过程说明需核查。'
        risk=dict(cardKey='k',quote=meta,concern=concern)
        real='资料疑点：这个已有量的单位尚需核实。'
        result=self.payload('课堂解释该过程。\n\n'+meta+'\n\n'+real+'\n\n> **资料疑点（暂不作为确定结论）**：'+concern,[risk])
        result['professionalVerification']=dict(requested=1,resolved=0,remaining=1)
        clean=finalize(dict(automaticNotes=True,generatedViewVersion=1,evidence=[]),result)
        self.assertNotIn(meta,clean['blocks'][0]['text']);self.assertIn(real,clean['blocks'][0]['text'])
        self.assertEqual(clean['quality']['generatedView']['movedProcessingNotes'][0]['text'],meta)
        self.assertEqual(clean['professionalVerification']['resolved'],0)
        self.assertEqual(clean['professionalVerification']['excludedMetaRisks'],1)
        self.assertEqual(clean['summary'][0]['cardHash'],card_hash(clean['blocks'][0]))
        self.assertEqual(finalize(dict(automaticNotes=True,generatedViewVersion=1,evidence=[]),clean),clean)
        self.assertIn(meta,result['blocks'][0]['text'])

    def test_only_identical_repeated_sections_are_deduplicated(self):
        section='### 转运步骤\n\n先结合，再发生构象变化。'
        result=self.payload(section+'\n\n'+section+'\n\n### 第二个情境\n\n先结合，再发生构象变化。')
        clean=finalize(dict(automaticNotes=True,generatedViewVersion=1,evidence=[]),result)
        self.assertEqual(clean['blocks'][0]['text'].count('### 转运步骤'),1)
        self.assertIn('### 第二个情境',clean['blocks'][0]['text'])
        self.assertEqual(clean['quality']['generatedView']['duplicateSections'],1)

    def test_verified_unspoken_process_prose_cannot_be_promoted_to_classroom_knowledge(self):
        before='资料疑点：课件图中的这个量课堂未讲授，仅作为课件图事实记录。'
        after='图示对象的这个量为二。'
        result=self.payload('课堂解释基本机制。\n\n'+after)
        result['professionalVerification']=dict(requested=1,resolved=1,corrected=1,retained=0,remaining=0,items=[dict(cardKey='k',quote=before,before=before,after=after,decision='correct')])
        clean=finalize(dict(automaticNotes=True,generatedViewVersion=1,evidence=[]),result)
        self.assertNotIn(after,clean['blocks'][0]['text'])
        self.assertEqual(clean['professionalVerification']['resolved'],0)
        self.assertEqual(clean['professionalVerification']['excludedMetaRisks'],1)
        self.assertEqual(clean['quality']['generatedView']['excludedProcessResolutions'][0]['after'],after)
        self.assertEqual(finalize(dict(automaticNotes=True,generatedViewVersion=1,evidence=[]),clean),clean)

    def test_scientific_doubts_formula_signs_and_user_quotations_are_preserved(self):
        text='资料疑点：式中 $E=-70$ 的负号和该数值需要核实。\n\n> 老师说“候选笔记已删除”是编辑示例。\n\n用户批注（保留原式）。'
        result=self.payload(text)
        for automatic in (True,False):
            clean=finalize(dict(automaticNotes=automatic,generatedViewVersion=1,evidence=[]),result)
            self.assertEqual(clean['blocks'][0]['text'],text)
