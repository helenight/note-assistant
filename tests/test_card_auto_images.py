"""Production save/layout regressions. No models or scientific answers."""
import tempfile,unittest
from pathlib import Path
from pypdf import PdfWriter
from pypdf.generic import DictionaryObject,NameObject,DecodedStreamObject
from worker.main import Store,document_text

class AutoImageTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parents[1]/'.test-artifacts')
        self.root=Path(self.tmp.name);self.s=Store(self.root/'library')
        course=self.s.create_course('图文流程验证');self.lesson=self.s.create_lesson(course['id'],'无通用课件文件名')
        path=self.root/'Biology unit 2.pdf';writer=PdfWriter()
        for title in ['BlueFixture transport','YellowFixture experiment','GreenFixture structure']:
            page=writer.add_blank_page(960,540)
            font=DictionaryObject({NameObject('/Type'):NameObject('/Font'),NameObject('/Subtype'):NameObject('/Type1'),NameObject('/BaseFont'):NameObject('/Helvetica')})
            page[NameObject('/Resources')]=DictionaryObject({NameObject('/Font'):DictionaryObject({NameObject('/F1'):font})})
            stream=DecodedStreamObject();stream.set_data(('BT /F1 32 Tf 60 460 Td ('+title+') Tj 0 -100 Td /F1 20 Tf ('+title+' diagram and process.) Tj ET 100 140 280 120 re S 120 160 m 180 160 190 240 350 240 c S').encode())
            page[NameObject('/Contents')]=writer._add_object(stream)
        writer.write(path);self.m=self.s.import_material(self.lesson['id'],path)['materials'][0]
    def tearDown(self):self.s.db.close();self.tmp.cleanup()
    def block(self):
        return dict(title='BlueFixture transport',text='BlueFixture transport diagram and process.',sourceIds=[self.m['segments'][0]['id']],verifiedVisualFields=[])
    def test_slide_pdf_is_reference_until_the_user_selects_courseware(self):
        purpose=self.s.material_roles.purpose(self.s,self.s.exists('materials',self.m['id']))
        self.assertEqual(purpose['role'],'reference')
        self.assertEqual(purpose['contentAuthority'],'reference','automatic mode must not guess courseware from page layout')
        legacy=dict(action='notes',evidence=[dict(id=self.m['segments'][0]['id'],role='reference',contentAuthority='reference',roleVersion=0)])
        self.s.material_roles.snapshot_valid(self.s,legacy)
        self.s.dispatch('material.role_set',dict(materialId=self.m['id'],role='courseware',expectedVersion=0))
        with self.assertRaises(ValueError):self.s.material_roles.snapshot_valid(self.s,legacy)
    def test_card_save_can_attach_related_source_when_no_fact_was_certified(self):
        self.s.dispatch('material.role_set',dict(materialId=self.m['id'],role='courseware',expectedVersion=0))
        b=self.block();doc=self.s.card_presentation.document(self.s,b,self.lesson['id'],True)
        self.assertEqual(sum(n['type']=='noteFigure' for n in doc['content']),0,'automatic pictures are off in this product')
        self.assertEqual(b['text'],'BlueFixture transport diagram and process.')
        self.assertEqual(b['verifiedVisualFields'],[],'A screenshot must not fabricate a scientific verdict')
    def test_explicit_reference_or_unrelated_source_is_not_automatically_attached(self):
        self.s.dispatch('material.role_set',dict(materialId=self.m['id'],role='reference',expectedVersion=0))
        self.assertFalse(any(n['type']=='noteFigure' for n in self.s.card_presentation.document(self.s,self.block(),self.lesson['id'],True)['content']))
        self.s.dispatch('material.role_set',dict(materialId=self.m['id'],role='courseware',expectedVersion=1))
        b=self.block();b['title']='UnrelatedFixture history';b['text']='An unrelated subject.'
        self.assertFalse(any(n['type']=='noteFigure' for n in self.s.card_presentation.document(self.s,b,self.lesson['id'],True)['content']))
    def test_missing_reference_ids_on_a_card_do_not_hide_same_lesson_courseware(self):
        b=self.block();b['sourceIds']=[]
        doc=self.s.card_presentation.document(self.s,b,self.lesson['id'],True)
        self.assertFalse(any(n['type']=='noteFigure' for n in doc['content']))
        self.assertEqual(b['verifiedVisualFields'],[])
    def test_shared_cell_word_does_not_attach_a_different_named_cell_type(self):
        for span in self.m['segments']:
            self.s.db.execute('UPDATE segments SET original=?,text=? WHERE id=?',('B细胞活化的实验图。','B细胞活化的实验图。',span['id']))
        b=dict(title='T细胞活化',text='T细胞的作用。',sourceIds=[],verifiedVisualFields=[])
        self.assertFalse(any(n['type']=='noteFigure' for n in self.s.card_presentation.document(self.s,b,self.lesson['id'],True)['content']))
    def test_upgrade_open_and_new_save_both_add_images_without_duplicate_cards_or_rewriting(self):
        lecture=self.root/'课堂转写.txt';lecture.write_text('BlueFixture transport diagram and process.',encoding='utf-8')
        m=self.s.import_material(self.lesson['id'],lecture)['materials'][-1]
        for material in self.s.lesson(self.lesson['id'])['materials']:
            for span in material['segments']:self.s.confirm_segment(span['id'],span['version'])
        sid=m['segments'][0]['id'];b={**self.block(), 'key':'stable-fixture','kind':'机制','sourceIds':[sid]}
        result=dict(blocks=[b],summary=[dict(title=b['title'],text=b['text'],sourceIds=[sid])],quality=dict(workflow='evidence_cards_v4'))
        def save(version):
            snap=self.s.dispatch('cloud.snapshot',dict(action='notes',lessonId=self.lesson['id'],automaticNotes=True));snap['cardReadabilityVersion']=version
            job=self.s.dispatch('cloud.quote',dict(snapshot=snap,model='offline-fixture',reserved=.01))
            self.s.dispatch('cloud.claim',dict(id=job['id']))
            self.s.dispatch('cloud.finish',dict(id=job['id'],result=result,cost=0));self.s.dispatch('cloud.adopt',dict(id=job['id']))
            return self.s.lesson(self.lesson['id'])['blocks']
        old=save(0)[0];before=old['content'];upgraded=self.s.dispatch('lesson.get',dict(lessonId=self.lesson['id'],prepareFigures=True))['blocks'][0]
        self.assertEqual(upgraded['id'],old['id']);self.assertFalse(any(n['type']=='noteFigure' for n in upgraded['content']['content']))
        without_images={**upgraded['content'],'content':[n for n in upgraded['content']['content'] if n['type']!='noteFigure']}
        self.assertEqual(before,without_images)
        again=self.s.dispatch('lesson.get',dict(lessonId=self.lesson['id'],prepareFigures=True))['blocks'][0];self.assertEqual(again['content'],upgraded['content'])
        current=save(1);self.assertEqual(len(current),1);self.assertEqual(current[0]['id'],old['id'])
        self.assertFalse(any(n['type']=='noteFigure' for n in current[0]['content']['content']))
        deleted={**current[0]['content'],'content':[n for n in current[0]['content']['content'] if n['type']!='noteFigure']}
        self.s.save_block(current[0]['id'],current[0]['title'],current[0]['kind'],deleted,[sid],current[0]['version'])
        reopened=self.s.dispatch('lesson.get',dict(lessonId=self.lesson['id'],prepareFigures=True))['blocks'][0]
        self.assertFalse(any(n['type']=='noteFigure' for n in reopened['content']['content']))

if __name__=='__main__':unittest.main()
