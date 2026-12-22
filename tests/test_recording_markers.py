import tempfile
import unittest
from pathlib import Path
from pptx import Presentation
from worker.main import Store


class RecordingMarkerTests(unittest.TestCase):
    def setUp(self):
        base=Path(__file__).resolve().parents[1]/'.test-artifacts';base.mkdir(exist_ok=True)
        self.tmp=tempfile.TemporaryDirectory(dir=base);self.root=Path(self.tmp.name);self.s=Store(self.root/'library')
        c=self.s.create_course('录音标记测试');self.lesson=self.s.create_lesson(c['id'],'时间对应')
        audio=self.root/'课堂.m4a';audio.write_bytes(b'fixture');self.audio=self.s.import_material(self.lesson['id'],audio)['materials'][-1]
        text=self.root/'课堂.srt';text.write_text('1\n00:00:00,000 --> 00:00:10,000\n课堂已有第一主题。\n\n2\n00:00:10,000 --> 00:00:20,000\n第一主题中的详细机制。\n\n3\n00:00:20,000 --> 00:00:30,000\n课堂已有第二主题。',encoding='utf8')
        self.text=self.s.import_material(self.lesson['id'],text)['materials'][-1]
        self.s.dispatch('review.audio_link',dict(materialId=self.text['id'],audioId=self.audio['id']))
        for span in self.text['segments']:self.s.confirm_segment(span['id'],span['version'])
        p=Presentation()
        for _ in range(2):p.slides.add_slide(p.slide_layouts[6])
        deck=self.root/'课件.pptx';p.save(deck);self.deck=self.s.import_material(self.lesson['id'],deck)['materials'][-1]
    def tearDown(self):self.s.db.close();self.tmp.cleanup()
    def call(self,method,**p):return self.s.dispatch(method,dict(audioId=self.audio['id'],**p))
    def save(self,time=0,label='第1页',**p):return self.call('review.marker_save',time=time,label=label,kind='课件',**p)
    def rows(self):return self.call('review.markers')
    def test_create_edit_delete_and_persist_without_altering_sources(self):
        before=self.s.lesson(self.lesson['id']);self.save(time='00:08');mark=self.rows()[0]
        self.assertEqual(mark['time'],8);self.assertIsNone(mark['end'])
        self.assertEqual(self.s.lesson(self.lesson['id'])['materials'][1]['segments'],before['materials'][1]['segments'])
        self.save(time='00:00:09.500',id=mark['id'],expectedVersion=1);self.assertEqual(self.rows()[0]['version'],2)
        with self.assertRaises(ValueError):self.call('review.marker_delete',id=mark['id'],expectedVersion=1)
        self.s.db.close();self.s=Store(self.root/'library');self.assertEqual(self.rows()[0]['time'],9.5)
        self.call('review.marker_delete',id=mark['id'],expectedVersion=2);self.assertEqual(self.rows(),[])
    def test_batch_is_atomic_and_duplicate_paste_is_idempotent(self):
        body='00:20 第2页\n00:00 第1页\n00:10 重点：第一机制'
        self.assertEqual(self.call('review.marker_batch',text=body,referenceId=self.deck['id'])['added'],3)
        rows=self.rows();self.assertEqual([r['time'] for r in rows],[0,10,20]);self.assertEqual(rows[0]['end'],20);self.assertEqual(rows[1]['end'],20)
        self.assertEqual(self.call('review.marker_batch',text=body,referenceId=self.deck['id'])['added'],0)
        for body in ['00:30 其他\n格式错误','00:30 第9页\n00:40 第1页']:
            with self.assertRaises(ValueError):self.call('review.marker_batch',text=body,referenceId=self.deck['id'])
            self.assertEqual(len(self.rows()),3)
    def test_invalid_times_and_cross_lesson_references_are_rejected(self):
        for value in [-1,float('nan'),float('inf'),False,43201,'00:61','incorrect']:
            with self.assertRaises(ValueError):self.save(time=value)
        other=self.s.create_lesson(self.lesson['course_id'],'其他课次');m=self.s.import_material(other['id'],self.root/'课件.pptx')['materials'][-1]
        with self.assertRaises(ValueError):self.save(referenceId=m['id'],page=1)
        with self.assertRaises(ValueError):self.save(referenceId=self.deck['id'],page=3)
        self.assertEqual(self.rows(),[])
    def test_timestamp_intervals_are_included_in_proofreading_and_notes(self):
        self.save(time=0,referenceId=self.deck['id'],page=1)
        self.save(time=20,label='第2页',referenceId=self.deck['id'],page=2)
        snap=self.s.dispatch('cloud.snapshot',dict(action='proofread',materialId=self.text['id']))
        self.assertEqual([r['recordingMarkers'][0]['page'] for r in snap['materialSegments']],[1,1,2])
        self.assertEqual(snap['materialSegments'][0]['recordingMarkers'][0]['referenceLocation'],self.deck['name']+' / '+self.deck['segments'][0]['page'])
        notes=self.s.dispatch('cloud.snapshot',dict(action='notes',lessonId=self.lesson['id']))
        self.assertEqual(len(notes['recordingTimeline']),2)
        self.assertEqual([r['recordingMarkers'][0]['page'] for r in notes['evidence']],[1,1,2])
        self.assertTrue(all(r['recordingMarkers'][0]['basis']=='转写时间戳区间' for r in notes['evidence']))
    def test_plain_text_needs_manual_anchors_and_never_gets_invented_timing(self):
        plain=self.root/'普通文字.txt';plain.write_text('第一段开始。\n\n第二段解释。\n\n第三段新主题。',encoding='utf8');m=self.s.import_material(self.lesson['id'],plain)['materials'][-1]
        self.s.dispatch('review.audio_link',dict(materialId=m['id'],audioId=self.audio['id']))
        self.save(time=0);snap=self.s.dispatch('cloud.snapshot',dict(action='proofread',materialId=m['id']))
        self.assertTrue(all(not row['recordingMarkers'] for row in snap['materialSegments']))
        marker=self.rows()[0];self.save(time=0,id=marker['id'],expectedVersion=1,anchorSegmentId=m['segments'][0]['id'])
        self.save(time=20,label='第2页',anchorSegmentId=m['segments'][2]['id'])
        snap=self.s.dispatch('cloud.snapshot',dict(action='proofread',materialId=m['id']))
        self.assertEqual([row['recordingMarkers'][0]['label'] for row in snap['materialSegments']],['第1页','第1页','第2页'])
        self.assertTrue(all('start' not in span for span in self.s.lesson(self.lesson['id'])['materials'][-1]['segments']))
    def test_shared_audio_keeps_markers_and_unlinked_old_anchors_are_not_reused(self):
        self.save(anchorSegmentId=self.text['segments'][0]['id']);self.assertTrue(self.rows()[0]['anchorAvailable'])
        self.s.dispatch('review.audio_link',dict(materialId=self.text['id'],audioId=None));self.assertFalse(self.rows()[0]['anchorAvailable'])
        other=self.root/'其他文本.txt';other.write_text('另一个转写副本。',encoding='utf8');m=self.s.import_material(self.lesson['id'],other)['materials'][-1]
        self.s.dispatch('review.audio_link',dict(materialId=m['id'],audioId=self.audio['id']))
        current=self.s.lesson(self.lesson['id'])['materials'][-1];self.assertEqual(len(current['recordingMarkers']),1)
    def test_deleted_reference_is_visible_as_unavailable_and_can_be_restored(self):
        self.save(referenceId=self.deck['id'],page=1)
        p=dict(kind='material',materialId=self.deck['id']);p['signature']=self.s.dispatch('trash.preview',p)['signature']
        result=self.s.dispatch('trash.delete',p)
        self.assertFalse(self.rows()[0]['referenceAvailable'])
        self.s.dispatch('trash.restore',dict(id=result['id']))
        self.assertTrue(self.rows()[0]['referenceAvailable'])
    def test_old_recognition_segments_cannot_be_used_as_new_anchors(self):
        segment=self.text['segments'][0]
        with self.s.db:self.s.db.execute('UPDATE segments SET active=0 WHERE id=?',(segment['id'],))
        with self.assertRaises(ValueError):self.save(anchorSegmentId=segment['id'])
    def test_saving_markers_does_not_enqueue_or_charge_cloud_tasks(self):
        self.save(time=0);self.save(time=20,label='第二页')
        self.assertEqual(self.s.dispatch('cloud.list',{}),[]);self.assertEqual(self.s.dispatch('pipeline.list',{}),[])
        self.assertEqual(self.s.dispatch('cloud.budget',{})['used'],0)

    def test_legacy_asr_page_timestamps_are_used_when_time_table_is_absent(self):
        self.save(time=0,label='第一主题');span=dict(self.text['segments'][0])
        with self.s.db:self.s.db.execute('DELETE FROM segment_times WHERE segment_id=?',(span['id'],))
        hints=self.s.review_store.recording_markers.hints(self.s,self.audio,span,self.rows())
        self.assertEqual(len(hints),1);self.assertEqual(hints[0]['basis'],'转写时间戳区间')


if __name__=='__main__':unittest.main()
