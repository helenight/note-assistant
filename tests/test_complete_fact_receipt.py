import json,unittest
from worker.notes_store import reusable_response
class CompleteFactReceipt(unittest.TestCase):
 def test_only_completed_required_units_are_reusable_with_original_length_marker(self):
  units=[dict(key='u1',facts=[],visualSourceIds=[])]
  raw=json.dumps(dict(units=units))[:-1]+',"visuals":[{"text":"unfinished'
  response=dict(choices=[dict(finish_reason='length',message=dict(content=raw))],usage=dict(prompt_tokens=10,completion_tokens=100))
  self.assertTrue(reusable_response(response));self.assertEqual(response['choices'][0]['finish_reason'],'length')
  response['choices'][0]['message']['content']='{"units":[{"key":"u1","facts":['
  self.assertFalse(reusable_response(response))
  response['choices'][0]['message']['content']=raw;response['usage']={}
  self.assertFalse(reusable_response(response))
