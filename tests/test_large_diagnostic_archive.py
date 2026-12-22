"""Replay the second complete-lesson persistence failure without provider access."""
import json,unittest
from pathlib import Path
from worker.note_diagnostics import compact,expand
from worker.cloud_store import validate_result
ROOT=Path(__file__).resolve().parents[1]
RUN=ROOT/'.test-artifacts/v102-full-continue-20261020'
class LargeDiagnosticArchive(unittest.TestCase):
 def test_corrupt_archive_and_unbounded_size_are_rejected(self):
  original=json.loads((RUN/'cold-checkpoint.json').read_text('utf8'))['candidateNotes']
  smaller=compact(original);smaller['quality']['diagnosticsEncoding']['sha256']='0'*64
  with self.assertRaises(ValueError):expand(smaller)
  smaller['quality']['diagnosticsEncoding']['bytes']=32000001
  with self.assertRaises(ValueError):expand(smaller)
 def test_real_candidate_fits_and_round_trips_without_changing_notes(self):
  original=json.loads((RUN/'cold-checkpoint.json').read_text('utf8'))['candidateNotes']
  smaller=compact(original)
  self.assertLess(len(json.dumps(smaller,ensure_ascii=False)),1400000)
  self.assertEqual(expand(smaller),original)
  self.assertEqual(smaller['blocks'],original['blocks'])
  self.assertEqual(smaller['summary'],original['summary'])
  self.assertEqual(smaller['quality']['usability'],original['quality']['usability'])
  self.assertEqual(compact(smaller),smaller)
  snap=json.loads((RUN/'cold-snapshot.json').read_text('utf8'))
  # Validation now stamps the v2 default card priority; the note body is unchanged.
  raw=validate_result(snap,original)['blocks']
  self.assertTrue(all(block.get('priority')==2 for block in raw))
  validated=[{key:value for key,value in block.items() if key!='priority'} for block in raw]
  self.assertEqual(validated,original['blocks'])
 def test_original_body_limit_is_not_relaxed(self):
  snap=json.loads((RUN/'cold-snapshot.json').read_text('utf8'))
  with self.assertRaises(ValueError):validate_result(snap,{'blocks':[{'text':'x'*1500001}],'summary':[]})
if __name__=='__main__':unittest.main()
