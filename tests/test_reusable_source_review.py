import unittest
from copy import deepcopy
from worker.cloud_store import reusable_source_review


class SourceReviewReuseTests(unittest.TestCase):
    def test_reuse_requires_identical_sources_complete_review_and_bounded_policy(self):
        old = dict(notesPolicyVersion=8, notesPlan=dict(focusedReview=True, structuredFigures=True, typedDoubts=True), evidence=[dict(id='a',version=1,text='课堂')], recordingWitnesses=[dict(id='audio',text='录音')])
        notes = dict(blocks=[dict(key='k')], quality=dict(professionalReview=dict(model='auditor',reviewed=1,partial=False)))
        self.assertIsNotNone(reusable_source_review(old,deepcopy(old),notes))
        for mutate in [lambda x:x['evidence'][0].update(text='已修订'),lambda x:x['recordingWitnesses'][0].update(text='变更录音')]:
            current=deepcopy(old);mutate(current);self.assertIsNone(reusable_source_review(old,current,notes))
        for update in [dict(partial=True),dict(reviewed=0),dict(model=None)]:
            changed=deepcopy(notes);changed['quality']['professionalReview'].update(update);self.assertIsNone(reusable_source_review(old,old,changed))
        legacy=deepcopy(old);legacy['notesPolicyVersion']=7;self.assertIsNone(reusable_source_review(legacy,old,notes))


if __name__ == '__main__':unittest.main()
