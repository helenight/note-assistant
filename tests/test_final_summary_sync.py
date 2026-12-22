import hashlib
import json
import unittest
from worker.note_finalizer import finalize


def fingerprint(card):
    return hashlib.sha256(json.dumps([card.get('key',''),card['title'],card['text']],ensure_ascii=False,separators=(',',':')).encode()).hexdigest()


class FinalSummarySyncTests(unittest.TestCase):
    def test_finalizer_removal_cannot_leave_a_reference_expansion_in_summary(self):
        card=dict(key='t1',title='课堂内容',text='这是课堂实际涉及的完整说明。',sourceIds=['s'])
        extra=dict(key='outside',title='课外扩展',text='这是被本机范围验证移除的课外内容。',sourceIds=['r'])
        result=dict(blocks=[card,extra],summary=[dict(title=b['title'],text=b['text'],cardKeys=[b['key']],cardHash=fingerprint(b),sourceIds=b['sourceIds']) for b in [card,extra]],quality=dict(scope=dict(topics=[dict(key='t1')]),summary=dict(derivedFrom='final-cards')))
        actual=finalize(dict(evidence=[dict(id='s',role='lecture',text=card['text'])]),result)
        self.assertEqual(len(actual['blocks']),1)
        self.assertEqual(len(actual['summary']),1)
        self.assertNotIn('课外',json.dumps(actual['summary'],ensure_ascii=False))

    def test_postprocessing_text_change_refreshes_summary_from_the_new_card(self):
        old=dict(key='t1',title='课堂内容',text='旧的确定断言。',sourceIds=['s'])
        card=dict(old,text='新的局部资料疑点已经替换旧断言。')
        result=dict(blocks=[card],summary=[dict(title=old['title'],text=old['text'],cardKeys=['t1'],cardHash=fingerprint(old),sourceIds=['s'])],quality=dict(summary=dict(derivedFrom='final-cards')))
        actual=finalize(dict(evidence=[]),result)
        self.assertEqual(actual['summary'][0]['text'],card['text'])
        self.assertEqual(actual['summary'][0]['cardHash'],fingerprint(card))

    def test_the_framework_overview_survives_a_card_summary_refresh(self):
        card=dict(key='t1',title='课堂内容',text='这是课堂实际涉及的完整说明。',sourceIds=['s'])
        framework=dict(title='本课知识框架',text='先有框架再有卡片。',sourceIds=['s'])
        result=dict(blocks=[card],summary=[framework,dict(title=card['title'],text=card['text'],cardKeys=['t1'],cardHash=fingerprint(card),sourceIds=['s'])],quality=dict(summary=dict(derivedFrom='final-cards')))
        actual=finalize(dict(evidence=[dict(id='s',role='lecture',text=card['text'])]),result)
        self.assertEqual(actual['summary'][0]['title'],'本课知识框架')
        self.assertEqual(actual['quality']['summary']['cardCount'],1)
