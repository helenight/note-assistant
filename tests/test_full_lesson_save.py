"""Actual full-lesson failed save, no authored note content or network."""
import json,unittest
from pathlib import Path
from worker.cloud_store import validate_result
ROOT=Path(__file__).resolve().parents[1];RUN=ROOT/'.test-artifacts/v101-full-live-20261020'
class FullLessonSave(unittest.TestCase):
 def test_received_full_result_with_repeated_scope_metadata_can_be_saved(self):
  snap=json.loads((RUN/'cold-snapshot.json').read_text('utf8'))
  payload=json.loads((RUN/'cold-finish.json').read_text('utf8'))['result']
  self.assertGreater(len(json.dumps(payload,ensure_ascii=False)),1500000)
  self.assertLess(sum(len(b['text']) for b in payload['blocks']),100000)
  result=validate_result(snap,payload)
  self.assertEqual([b['text'] for b in result['blocks']],[b['text'] for b in payload['blocks']])
 def test_diagnostic_scope_references_round_trip_losslessly(self):
  from worker.note_diagnostics import compact,expand
  payload=json.loads((RUN/'cold-finish.json').read_text('utf8'))['result']
  before=json.dumps(payload,ensure_ascii=False)
  smaller=compact(payload)
  self.assertLess(len(json.dumps(smaller,ensure_ascii=False)),1500000)
  self.assertEqual(expand(smaller),payload)
  self.assertEqual(json.dumps(payload,ensure_ascii=False),before)
  self.assertEqual(compact(smaller),smaller)
 def test_oversized_note_body_still_rejected(self):
  snap=json.loads((RUN/'cold-snapshot.json').read_text('utf8'))
  with self.assertRaises(ValueError):validate_result(snap,{'blocks':[{'text':'x'*1500001}],'summary':[]})
if __name__=='__main__':unittest.main()
