import json
import hashlib
import unittest
from datetime import datetime, timedelta, timezone
from tests import test_notes_workflow as fixture


class StageCacheTests(unittest.TestCase):
    setUp=fixture.NotesWorkflowTests.setUp
    tearDown=fixture.NotesWorkflowTests.tearDown
    call=fixture.NotesWorkflowTests.call
    material=fixture.NotesWorkflowTests.material
    quote=fixture.NotesWorkflowTests.quote
    result=fixture.NotesWorkflowTests.result

    def public_response(self, query='membrane transport', urls=None, day=None, pages=None, version=1):
        descriptor=dict(version=version,query=query,urls=sorted(set(urls or [])),day=day or datetime.now(timezone.utc).date().isoformat())
        payload=dict(version=version,kind='public-source',query=descriptor['query'],urls=descriptor['urls'],day=descriptor['day'])
        fingerprint=hashlib.sha256(json.dumps(payload,ensure_ascii=False,separators=(',',':')).encode('utf8')).hexdigest()
        if pages is None:pages=[dict(url='https://pubmed.ncbi.nlm.nih.gov/123/',text='A returned scholarly abstract.',fetchedAt=descriptor['day']+'T00:00:00Z')]
        return dict(localStage=True,_requestFingerprint=fingerprint,_publicCache=descriptor,choices=[dict(finish_reason='stop',message=dict(content=json.dumps(dict(pages=pages))))])

    def next_task(self, task, job, snap):
        self.call('cloud.finish',id=job['id'],result=self.result(snap),cost=.01)
        self.call('notes.settle',taskId=task['id'])
        second=self.call('notes.request',lessonId=self.lesson['id']);self.quote(second)
        return second

    def test_public_evidence_is_reused_without_changing_original_receipt_or_fetch_time(self):
        first=self.call('notes.request',lessonId=self.lesson['id']);job,snap=self.quote(first)
        response=self.public_response(query='膜转运 + Na⁺',urls=['https://pubmed.ncbi.nlm.nih.gov/123/'])
        self.call('notes.stage_local',taskId=first['id'],stage=1,response=response)
        original=self.call('notes.stage_read',taskId=first['id'],stage=1)
        second=self.next_task(first,job,snap)
        key=response['_requestFingerprint']
        hit=self.call('notes.stage_find',taskId=second['id'],fingerprint=key)
        self.assertIsNotNone(hit)
        self.assertEqual(hit['response']['_reusedFromJobId'],job['id'])
        self.assertEqual(hit['response']['choices'],response['choices'])
        self.call('notes.stage_cached',taskId=second['id'],stage=1,fingerprint=key)
        self.assertEqual(self.call('notes.stage_read',taskId=first['id'],stage=1),original)
        self.assertNotIn('_reusedFromJobId',original['response'])
        for changed in [self.public_response(query='different'),self.public_response(urls=['https://pubmed.ncbi.nlm.nih.gov/456/']),self.public_response(day='2000-01-01')]:
            self.assertIsNone(self.call('notes.stage_find',taskId=second['id'],fingerprint=changed['_requestFingerprint']))

    def test_public_evidence_cache_rejects_empty_failed_stale_or_mismatched_results(self):
        task=self.call('notes.request',lessonId=self.lesson['id']);self.quote(task)
        stale=(datetime.now(timezone.utc)-timedelta(days=1)).date().isoformat()
        responses=[self.public_response(pages=[]),self.public_response(pages=[dict(url='https://example.org',text='')]),
            self.public_response(day=stale),self.public_response(),self.public_response(),self.public_response(),self.public_response()]
        responses[3]['_publicCache']['query']='mismatched descriptor'
        responses[4]['_optionalFailure']='network failure'
        responses[5]['choices'][0]['finish_reason']='length'
        responses[6]['outputIncomplete']=True
        for number,response in enumerate(responses,1):
            self.call('notes.stage_local',taskId=task['id'],stage=number,response=response)
            self.assertIsNone(self.call('notes.stage_find',taskId=task['id'],fingerprint=response['_requestFingerprint']))

    def test_public_extraction_versions_never_cross_reuse_even_for_identical_query_urls_and_day(self):
        first=self.call('notes.request',lessonId=self.lesson['id']);job,snap=self.quote(first)
        old=self.public_response(version=1);new=self.public_response(version=2)
        self.assertNotEqual(old['_requestFingerprint'],new['_requestFingerprint'])
        self.call('notes.stage_local',taskId=first['id'],stage=1,response=old)
        self.assertIsNone(self.call('notes.stage_find',taskId=first['id'],fingerprint=new['_requestFingerprint']))
        self.call('notes.stage_local',taskId=first['id'],stage=2,response=new)
        malformed=self.public_response(version=1);malformed['_publicCache']['version']=2
        # A mismatched descriptor cannot be registered under a different hash.
        self.call('notes.stage_local',taskId=first['id'],stage=3,response=malformed)
        second=self.next_task(first,job,snap)
        for response in [old,new]:
            cached=self.call('notes.stage_find',taskId=second['id'],fingerprint=response['_requestFingerprint'])
            self.assertEqual(cached['response']['_publicCache']['version'],response['_publicCache']['version'])
            self.assertEqual(cached['response']['_reusedFromJobId'],job['id'])

    def test_completed_public_cache_expires_without_rewriting_its_receipt(self):
        task=self.call('notes.request',lessonId=self.lesson['id']);self.quote(task)
        response=self.public_response()
        self.call('notes.stage_local',taskId=task['id'],stage=1,response=response)
        from unittest.mock import patch
        from worker import notes_store
        tomorrow=datetime.now(timezone.utc)+timedelta(days=1)
        with patch.object(notes_store,'datetime') as date_class:
            date_class.now.return_value=tomorrow
            self.assertIsNone(self.call('notes.stage_find',taskId=task['id'],fingerprint=response['_requestFingerprint']))
        self.assertEqual(self.call('notes.stage_read',taskId=task['id'],stage=1)['response'],response)

    def search_response(self, **updates):
        value=dict(_nativeSearchCacheVersion=1,searchPerformed=True,verificationSources=[dict(url='https://pubmed.ncbi.nlm.nih.gov/123/',title='Returned result')],
            searchCount=1,searchFee=.003,usage=dict(prompt_tokens=20,completion_tokens=10),choices=[dict(finish_reason='stop',message=dict(content='Search found the following scholarly result.'))])
        value.update(updates)
        return value

    def test_native_search_plain_text_and_explicit_zero_results_reuse_actual_receipt(self):
        first=self.call('notes.request',lessonId=self.lesson['id']);job,snap=self.quote(first)
        for number,sources in enumerate([[dict(url='https://pubmed.ncbi.nlm.nih.gov/123/')],[]],1):
            key=str(number)*64
            self.call('notes.stage_start',taskId=first['id'],stage=number,fingerprint=key)
            self.call('notes.stage_received',taskId=first['id'],stage=number,response=self.search_response(verificationSources=sources))
        original=self.call('notes.stage_read',taskId=first['id'],stage=1)
        second=self.next_task(first,job,snap)
        for number in (1,2):
            key=str(number)*64
            hit=self.call('notes.stage_find',taskId=second['id'],fingerprint=key)
            self.assertIsNotNone(hit)
            self.assertEqual(hit['response']['_reusedFromJobId'],job['id'])
            self.assertEqual(hit['response']['searchCount'],1)
            self.assertEqual(hit['response']['searchFee'],.003,'Original billing evidence must be retained; the caller reports reused calls as zero new charge.')
        self.assertEqual(self.call('notes.stage_read',taskId=first['id'],stage=1),original)

    def test_native_search_unknown_truncated_failed_or_unversioned_responses_are_not_reused(self):
        task=self.call('notes.request',lessonId=self.lesson['id']);self.quote(task)
        responses=[self.search_response(),self.search_response(outputIncomplete=True),self.search_response(_optionalFailure='provider_error'),
            self.search_response(notSubmitted=True),self.search_response(searchPerformed=False),self.search_response(verificationSources=None),self.search_response(_nativeSearchCacheVersion=0)]
        responses[0]['choices'][0]['finish_reason']='length'
        for number,response in enumerate(responses,1):
            key=str(number)*64
            self.call('notes.stage_start',taskId=task['id'],stage=number,fingerprint=key)
            self.assertIsNone(self.call('notes.stage_find',taskId=task['id'],fingerprint=key))
            self.call('notes.stage_received',taskId=task['id'],stage=number,response=response)
            self.assertIsNone(self.call('notes.stage_find',taskId=task['id'],fingerprint=key))

    def test_optional_unknown_recovery_preserves_request_identity_without_zeroing_or_caching_the_charge(self):
        task=self.call('notes.request',lessonId=self.lesson['id']);job,_=self.quote(task)
        key='d'*64
        self.call('notes.stage_start',taskId=task['id'],stage=1,fingerprint=key,optionalVerification=True)
        self.call('cloud.recover');self.call('notes.recover')
        receipt=self.call('notes.stage_read',taskId=task['id'],stage=1)
        self.assertEqual(receipt['state'],'received')
        self.assertEqual(receipt['response']['_requestFingerprint'],key)
        self.assertEqual(receipt['response']['_optionalFailure'],'previous_optional_response_unknown')
        self.assertNotIn('usage',receipt['response'])
        self.assertNotIn('notSubmitted',receipt['response'])
        self.assertIsNone(self.call('notes.stage_find',taskId=task['id'],fingerprint=key))
        recovered=self.call('cloud.job',id=job['id'])
        self.assertIsNone(recovered['cost'])
        self.assertEqual(recovered['usage']['unreportedBatches'],1)
        self.call('notes.resume',taskId=task['id'])
        self.assertEqual(self.call('notes.stage_read',taskId=task['id'],stage=1),receipt)

    def test_exact_stage_reuse_survives_a_new_task_and_never_claims_a_second_charge(self):
        first=self.call('notes.request',lessonId=self.lesson['id']);job,snap=self.quote(first)
        key='a'*64
        self.call('notes.stage_start',taskId=first['id'],stage=1,fingerprint=key)
        response=dict(usage=dict(prompt_tokens=100,completion_tokens=20),choices=[dict(finish_reason='stop',message=dict(content=json.dumps(dict(topics=[]))))])
        self.call('notes.stage_received',taskId=first['id'],stage=1,response=response)
        self.call('cloud.finish',id=job['id'],result=self.result(snap),cost=.01)
        self.call('notes.settle',taskId=first['id'])
        second=self.call('notes.request',lessonId=self.lesson['id']);second_job,_=self.quote(second)
        cached=self.call('notes.stage_find',taskId=second['id'],stage=1,fingerprint=key)
        self.assertEqual(cached['response']['_reusedFromJobId'],job['id'])
        self.call('notes.stage_cached',taskId=second['id'],stage=1,fingerprint=key)
        self.assertEqual(self.call('notes.stage_read',taskId=second['id'],stage=1),cached)
        self.assertIsNone(self.call('notes.stage_find',taskId=second['id'],stage=2,fingerprint='b'*64))
        self.assertEqual(len(self.call('cloud.list')),2)

    def test_unknown_and_truncated_responses_are_not_reused(self):
        task=self.call('notes.request',lessonId=self.lesson['id']);self.quote(task)
        for number,reason in [(1,'length'),(2,'stop')]:
            key=str(number)*64;self.call('notes.stage_start',taskId=task['id'],stage=number,fingerprint=key)
            self.assertIsNone(self.call('notes.stage_find',taskId=task['id'],fingerprint=key))
            self.call('notes.stage_received',taskId=task['id'],stage=number,response=dict(choices=[dict(finish_reason=reason,message=dict(content='{}'))]))
            self.assertIsNone(self.call('notes.stage_find',taskId=task['id'],fingerprint=key))

    def test_interrupted_notes_keep_received_usage_once_without_pricing_the_unknown_request(self):
        task=self.call('notes.request',lessonId=self.lesson['id']);job,_=self.quote(task)
        self.call('notes.stage_start',taskId=task['id'],stage=1)
        response=dict(usage=dict(prompt_tokens=100,completion_tokens=20),choices=[dict(finish_reason='stop',message=dict(content='{}'))])
        for _ in range(2):self.call('notes.stage_received',taskId=task['id'],stage=1,response=response)
        self.call('notes.stage_local',taskId=task['id'],stage=2,response=dict(localStage=True,choices=[dict(finish_reason='stop',message=dict(content='{}'))]))
        self.call('notes.stage_start',taskId=task['id'],stage=3)
        self.call('cloud.recover')
        public=self.call('cloud.job',id=job['id'])
        self.assertEqual(public['status'],'unknown');self.assertIsNone(public['cost'])
        self.assertEqual(public['usage']['prompt_tokens'],100);self.assertEqual(public['usage']['completion_tokens'],20)
        self.assertEqual(public['usage']['unreportedBatches'],1)
