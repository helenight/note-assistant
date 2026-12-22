import hashlib
import json
import tempfile
import unittest
from pathlib import Path
from worker.main import Store

class EvidenceStoreTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parents[1]/'.test-artifacts')
        self.root=Path(self.temp.name)
        self.store=Store(self.root/'library')
        c=self.store.create_course('离线证据')
        self.lesson=self.store.create_lesson(c['id'],'课堂')
        f=self.root/'课堂.txt';f.write_text('课堂讲过的机制和条件。',encoding='utf8')
        self.material=self.store.import_material(self.lesson['id'],f)['materials'][0]
        self.span=self.material['segments'][0]
        self.params=dict(key='a'*64,kind='unit-facts',dependencies=[dict(id=self.span['id'],hash=hashlib.sha256(self.span['text'].encode()).hexdigest())])
    def tearDown(self):
        self.store.db.close();self.temp.cleanup()
    def call(self,m,**p):return self.store.dispatch(m,p)
    def test_durable_evidence_survives_restart_and_metadata_rename(self):
        value=dict(facts=[dict(text='课堂事实',sourceId=self.span['id'])])
        self.assertTrue(self.call('evidence.write',**self.params,value=value)['saved'])
        with self.store.db:self.store.db.execute('UPDATE materials SET name=? WHERE id=?',('另一个显示名',self.material['id']))
        self.store.db.close();self.store=Store(self.root/'library')
        self.assertEqual(self.call('evidence.read',**self.params),value)
    def test_changed_or_deleted_source_never_reuses_its_artifact(self):
        self.call('evidence.write',**self.params,value=dict(text='旧事实'))
        self.store.save_segment(self.span['id'],'修改后的课堂解释。',self.span['version'])
        self.assertIsNone(self.call('evidence.read',**self.params))
        self.assertFalse(self.call('evidence.write',**self.params,value=dict(text='过期结果'))['saved'])
    def test_new_snapshots_select_reduction_route_without_affecting_frozen_jobs(self):
        self.store.confirm_segment(self.span['id'],self.span['version'])
        snap=self.call('cloud.snapshot',action='notes',lessonId=self.lesson['id'])
        self.assertEqual(snap['reductionVersion'],6)
        self.assertEqual(snap['notesPolicyVersion'],21)
        self.assertEqual(snap['reviewRevisionVersion'],2)
        self.assertEqual(snap['unitTransportVersion'],1)
        self.assertEqual(snap['visualObservationVersion'],1)
    def test_unmodified_classroom_window_survives_an_edit_elsewhere_in_the_source(self):
        excerpt=self.span['text']
        params={**self.params,'dependencies':[dict(id=self.span['id'],hash=hashlib.sha256(excerpt.encode()).hexdigest(),excerpt=excerpt)]}
        self.call('evidence.write',**params,value=dict(text='本窗口的事实'))
        self.store.save_segment(self.span['id'],excerpt+'\n新补充的另一主题。',self.span['version'])
        self.assertEqual(self.call('evidence.read',**params),dict(text='本窗口的事实'))
        self.store.save_segment(self.span['id'],'原窗口已被替换。',self.span['version']+1)
        self.assertIsNone(self.call('evidence.read',**params))

    def test_existing_frozen_task_does_not_silently_upgrade_its_wire_protocol(self):
        self.store.confirm_segment(self.span['id'],self.span['version'])
        task=self.call('notes.request',lessonId=self.lesson['id'])
        old=self.call('cloud.snapshot',action='notes',notesTaskId=task['id'])
        old['notesPolicyVersion']=20
        old.pop('unitTransportVersion',None)
        old.pop('visualObservationVersion',None)
        with self.store.db:
            self.store.db.execute('UPDATE notes_tasks SET snapshot=? WHERE id=?',(json.dumps(old,ensure_ascii=False),task['id']))
        restored=self.call('cloud.snapshot',action='notes',notesTaskId=task['id'])
        self.assertEqual(restored,old)
        self.assertNotIn('unitTransportVersion',restored)

