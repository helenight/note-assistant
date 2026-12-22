import base64
import io
import json
import tempfile
import unittest
import zipfile
from pathlib import Path
from PIL import Image
from worker.main import Store,validate_document,document_text
from worker import card_presentation


class NoteImageTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parents[1]/'.test-artifacts')
        self.root=Path(self.tmp.name);self.s=Store(self.root/'library')
        course=self.s.create_course('测试');self.lesson=self.s.create_lesson(course['id'],'插图课','章')
        self.other=self.s.create_lesson(course['id'],'另课','章')
        path=self.root/'图示.png';im=Image.new('RGB',(400,200),'white')
        for x in range(200):
            for y in range(200):im.putpixel((x,y),(255,0,0))
        im.save(path);im.close()
        material=self.s.import_material(self.lesson['id'],str(path))['materials'][0]
        self.segment=material['segments'][0]['id'];self.material=material['id']
    def tearDown(self):self.s.db.close();self.tmp.cleanup()
    def create(self,**p):return self.s.dispatch('note.figure_create',dict(lessonId=self.lesson['id'],segmentId=self.segment,**p))
    def node(self,asset):return dict(type='noteFigure',attrs=dict(imageId=asset['imageId'],caption='测试截图',sourceLabel=asset['sourceLabel']))
    def test_crop_dedup_durability_ownership_and_validation(self):
        a=self.create(region=[0,0,.5,1]);self.assertEqual((a['width'],a['height']),(200,200))
        self.assertEqual(self.create(region=[0,0,.5,1])['imageId'],a['imageId'])
        row=self.s.note_images.asset(self.s,a['imageId'])
        with Image.open(row['path']) as im:self.assertGreater(im.getpixel((50,50))[0],240)
        doc=dict(type='doc',content=[self.node(a)]);validate_document(doc)
        self.s.note_images.validate(self.s,doc,self.lesson['id'])
        with self.assertRaises(ValueError):self.s.note_images.validate(self.s,doc,self.other['id'])
        with self.assertRaises(ValueError):self.create(region=[0,0,float('nan'),1])
        with self.assertRaises(ValueError):self.create(region=[0,0,.001,.001])
        doc['content'][0]['attrs']['src']='https://example.com/track.png'
        with self.assertRaises(ValueError):validate_document(doc)
        # Material cleanup does not delete an independently stored note image.
        Path(self.s.asset(self.material)['path']).unlink()
        self.assertTrue(Path(self.s.note_images.asset(self.s,a['imageId'])['path']).is_file())
    def test_save_export_word_backup_and_restart(self):
        a=self.create();block=self.s.add_block(self.lesson['id'])['blocks'][0]
        doc=dict(type='doc',content=[dict(type='paragraph',content=[dict(type='text',text='原文与公式 -70 mV。')]),self.node(a),dict(type='noteDetails',attrs=dict(title='详细说明'),content=[dict(type='paragraph',content=[dict(type='text',text='完整细节。')])])])
        self.s.save_block(block['id'],'配图卡','机制',doc,[],block['version'])
        self.assertIn('data:image/png;base64,',self.s.export_lesson(self.lesson['id'],'html')['content'])
        markdown=self.s.export_lesson(self.lesson['id'],'markdown');self.assertEqual(len(markdown['assets']),1);self.assertIn('note-images/'+a['imageId'],markdown['content'])
        target=self.root/'图文.docx';self.s.export_docx(self.lesson['id'],str(target))
        with zipfile.ZipFile(target) as z:self.assertTrue(any(n.startswith('word/media/') for n in z.namelist()))
        backup=self.s.dispatch('library.backup',{})
        self.assertTrue((Path(backup['path'])/'note-images'/(a['imageId']+'.png')).exists())
        self.s.db.close();self.s=Store(self.root/'library');self.assertEqual(self.s.lesson(self.lesson['id'])['blocks'][0]['content'],doc)
        restored=self.s.revisions(block['id'])[0];self.s.restore(block['id'],restored['id'],2)
        self.assertNotIn('noteFigure',json.dumps(self.s.lesson(self.lesson['id'])['blocks'][0]['content']))
    def test_fold_is_lossless_and_idempotent(self):
        doc=self.s.cloud_store.note_document.document('## 机制\n\n第一段保持原句。\n\n'+('解释与限定 -70 mV。'*90)+'\n\n最后一步。\n\n### 课件图表 · 原图\n- 横轴单位原文。\n- 图例原文。')
        folded=card_presentation.fold(doc)
        self.assertTrue(any(n['type']=='noteDetails' for n in folded['content']))
        # Exact leaf order/content, including numbers and signs, is unchanged.
        leaves=lambda n:[n['text']] if n['type']=='text' else sum((leaves(c) for c in n.get('content',[])),[])
        # Machine section heading becomes the details title; all facts remain.
        self.assertEqual([x for x in leaves(doc) if x!='课件图表 · 原图'],leaves(folded))
        self.assertEqual(card_presentation.fold(folded),folded)
    def test_generation_adds_real_image_without_dropping_observations(self):
        version=self.s.material_roles.purpose(self.s,self.s.exists('materials',self.material))['version']
        self.s.dispatch('material.role_set',dict(materialId=self.material,role='courseware',expectedVersion=version))
        b=dict(title='结构',text='结构的核心解释。',sourceIds=[self.segment],verifiedVisualFields=[dict(sourceId=self.segment,text='图注保持原文。')])
        doc=card_presentation.document(self.s,b,self.lesson['id'],True)
        self.assertEqual(sum(n['type']=='noteFigure' for n in doc['content']),0,'automatic pictures are off')
        self.assertIn('图注保持原文。',document_text(doc));validate_document(doc)
        self.assertEqual(b['text'],'结构的核心解释。')
    def test_offline_library_clone_retains_existing_durable_note_images(self):
        import importlib.util
        source=Path(__file__).resolve().parents[1]/'verification/pilot-test-plan-20261018/clone_library.py'
        spec=importlib.util.spec_from_file_location('clone_images_fixture',source);mod=importlib.util.module_from_spec(spec);spec.loader.exec_module(mod)
        image=self.create();destination=self.root/'cloned-library'
        result=mod.clone_library(self.s.root,destination)
        cloned=Store(destination)
        try:
            row=cloned.note_images.asset(cloned,image['imageId'])
            self.assertTrue(Path(row['path']).is_relative_to(destination))
            self.assertEqual(result['noteImages'],1)
            self.assertEqual(self.s.note_images.asset(self.s,image['imageId'])['hash'],row['hash'])
        finally:cloned.db.close()
    def test_reference_page_is_not_automatically_attached_as_a_whole(self):
        b=dict(title='结构',text='课堂解释。',sourceIds=[self.segment],verifiedVisualFields=[dict(sourceId=self.segment,text='主题内图示观察。')])
        doc=card_presentation.document(self.s,b,self.lesson['id'],True)
        self.assertFalse(any(n['type']=='noteFigure' for n in doc['content']))
        self.assertIn('主题内图示观察。',document_text(doc))
    def test_photo_can_be_attached_after_temporary_ocr_copy_cleanup(self):
        span=self.s.save_segment(self.segment,'已识别的结构图。',1)
        self.s.confirm_segment(self.segment,span['version'])
        self.assertIsNone(self.s.exists('materials',self.material)['path'])
        a=self.create();self.assertEqual((a['width'],a['height']),(400,200))
        self.assertTrue(Path(self.s.asset(self.material)['path']).is_file())


if __name__=='__main__':unittest.main()
