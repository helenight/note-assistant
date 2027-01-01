const { _electron } = require('playwright');
const firstWindow = require('./electron-window.cjs');
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const fs = require('node:fs'), path = require('node:path');
const root = path.resolve(__dirname, '..');
fs.mkdirSync(path.join(root,'.test-artifacts'),{recursive:true});
const dir = fs.mkdtempSync(path.join(root, '.test-artifacts', 'review-position-'));
const library = path.join(dir, 'library');
const file = path.join(dir, '课堂转写.txt');
fs.writeFileSync(file, Array.from({length:process.env.REVIEW_LONG_TEST?220:6},(_,i)=>'第'+i+'段。这种自分泌的过程，经常会见在一些肿瘤细胞当中发生。'+(i===0?'受体结合信号分子后发生构象变化。'.repeat(28):i===7?'消耗atp。':'')).join('\n\n'));
const seed = JSON.parse(execFileSync(process.execPath,['scripts/python.cjs','-c',`
import json,sys
from pathlib import Path
from worker.main import Store
s=Store(Path(sys.argv[1]))
c=s.create_course('细胞生物学')
l=s.create_lesson(c['id'],'信号转导','第十章')
m=s.import_material(l['id'],sys.argv[2])['materials'][0]
snap=s.dispatch('cloud.snapshot',dict(action='proofread',materialId=m['id'],automatic=True,handsFree=True))
j=s.dispatch('cloud.quote',dict(snapshot=snap,reserved=.1,model='fixture'))
s.dispatch('cloud.claim',dict(id=j['id']))
rows=[]
for r in m['segments']:
    a='经常会见在一些肿瘤细胞当中发生'
    start=r['text'].index(a)
    e=dict(start=start,end=start+len(a),before=a,after='经常会见于一些肿瘤细胞当中',kind='文字',confidence='较确定',reason='语序调整',sourceIds=[])
    rows.append(dict(segmentId=r['id'],page=r['page'],edits=[e]))
    if len(rows)==8:
        pos=r['text'].index('atp')
        e.update(start=pos,end=pos+3,before='atp',after='ATP',reason='规范写法')
    if len(rows)==6:
        key='自分泌'
        pos=r['text'].index(key)
        rows[-1]['edits'].insert(0,dict(start=pos,end=pos+len(key),before=key,after=key,kind='待确认',confidence='需确认',reason='请回听核对原话。',sourceIds=[]))
s.dispatch('cloud.finish',dict(id=j['id'],result=dict(segments=rows),cost=0))
if len(rows)>7:
    # Seed a pre-2.8 edition that still has a pending capitalization edit.
    from unittest.mock import patch
    with patch.object(s.pipeline_store,'spelling_rule',return_value=None):
        s.dispatch('cloud.adopt',dict(id=j['id']))
else:
    s.dispatch('cloud.adopt',dict(id=j['id']))
print(json.dumps(dict(course=c['id'],material=m['id'],ids=[r['segmentId'] for r in rows])))
s.db.close()
`,library,file],{cwd:root,encoding:'utf8'}));
(async()=>{
  const env={...process.env,NOTE_ASSISTANT_TEST_MODE:'1',NOTE_ASSISTANT_DATA_DIR:library};
  delete env.ELECTRON_RUN_AS_NODE;
  const executablePath=process.env.NOTE_ASSISTANT_TEST_EXE;
  const app=await _electron.launch(executablePath?{executablePath,args:[],env}:{args:[root],env});
  try {
    const page=await firstWindow(app);
    page.setDefaultTimeout(12000);
    // Hidden Electron windows can stop painting between captures. Keep
    // optional visual artifacts separate from the interaction assertions.
    const capture=async name=>{
      if(process.env.REVIEW_SCREENSHOTS)await page.screenshot({path:path.join(dir,name+'.png')});
    };
    await page.getByLabel('选择课程',{exact:true}).selectOption(seed.course);
    await page.getByRole('button',{name:'信号转导',exact:true}).click();
    await page.getByRole('button',{name:'资料校对',exact:true}).click();
    await page.getByLabel('选择校对资料',{exact:true}).selectOption(seed.material);
    await page.getByLabel(/只看需确认/).check();
    const row=i=>page.locator('#slide-review-'+seed.ids[i]);
    if(process.env.REVIEW_LONG_TEST){
      assert.equal(seed.ids.length,220);
      const jump=page.getByLabel('跳转资料片段',{exact:true});
      for(const i of [165,45,45]){
        await jump.selectOption(seed.ids[i]);
        await page.waitForFunction(id=>{
          const page=document.querySelector('.page').getBoundingClientRect();
          const y=document.getElementById('slide-review-'+id)?.getBoundingClientRect().top;
          return y>=page.top-2&&y<page.bottom-60;
        },seed.ids[i]);
      }
      await page.getByRole('button',{name:'首个待确认'}).click();
      await row(0).waitFor();
      await page.getByRole('button',{name:/批量采用建议/}).click();
      const modal=page.getByRole('dialog',{name:'批量采用建议'});
      assert.equal(await modal.locator('.batch-line').count(),220);
      await modal.getByLabel(/全选当前结果/).check();
      await modal.getByRole('button',{name:'采用所选并完成 219 段'}).waitFor();
      await modal.getByRole('button',{name:'取消',exact:true}).click();
      const select=i=>row(i).getByRole('checkbox',{name:/选中建议/});
      await select(0).check();
      await jump.selectOption(seed.ids[165]);
      await select(165).check();
      await jump.selectOption(seed.ids[5]);
      await select(5).first().waitFor();
      assert.equal(await row(5).locator('.inline-suggestion input').count(),1);
      await select(5).check();
      await capture('inline');
      await page.getByRole('button',{name:'接受所选（3）'}).click();
      await page.getByText('剩余 218 段',{exact:true}).waitFor();
      await row(5).getByText('仅提示疑问，原文未改').waitFor();
      assert.ok((await row(5).locator('textarea').inputValue()).includes('会见于'));
      assert.ok((await row(4).locator('textarea').inputValue()).includes('会见在'));
      await page.getByRole('button',{name:'直接接受规范写法（1）'}).click();
      await page.getByText('剩余 217 段',{exact:true}).waitFor();
      await jump.selectOption(seed.ids[7]);
      assert.ok((await row(7).locator('textarea').inputValue()).includes('消耗ATP'));
      console.log('PASS 正文跨屏勾选三条，一键采用，保留疑问和未选项');
      console.log('PASS 220 段跨屏跳转、返回首段、全选预览排除疑问、取消');
      return;
    }
    const box=row(0).locator('textarea');
    await box.waitFor();
    await page.waitForTimeout(180);
    const scrolls=await box.evaluate(el=>{
      const layers=[];
      for(let p=el;p;p=p.parentElement){
        if(/auto|scroll/.test(getComputedStyle(p).overflowY)&&p.scrollHeight>p.clientHeight+2)
          layers.push(p.className||p.tagName);
      }
      return layers;
    });
    console.log('滚动层',scrolls);
    assert.deepEqual(scrolls,['page'],'校对正文只能有一个滚动层');
    assert.ok(await box.evaluate(e=>e.scrollHeight<=e.clientHeight+2),'长文应完整展示');
    await row(2).waitFor();
    await row(2).evaluate(el=>{
      el.scrollIntoView({block:'center',behavior:'instant'});
      let p=el.parentElement;
      while(p && !p.scrollTop)p=p.parentElement;
      if(p)p.scrollTop-=95;
    });
    await page.waitForTimeout(350);
    const button=row(2).getByRole('button',{name:'采用建议并完成',exact:true});
    await button.scrollIntoViewIfNeeded();
    await page.waitForTimeout(150);
    const before=(await row(2).boundingBox()).y;
    await button.click();
    await row(2).waitFor({state:'detached'});
    await page.waitForTimeout(450);
    const after=(await row(3).boundingBox()).y;
    console.log({before,after});
    const top=(await page.locator('.page').boundingBox()).y;
    await capture('review');
    console.log(dir);
    assert.ok(Math.abs(after-Math.max(top,before))<4,'下一段应停在已完成段落的位置，不可超出可见区域');
    // Reproduce the clipped header on a tall segment even in the compact layout.
    await row(3).locator('.proofread-item').evaluate(el=>el.style.paddingTop='650px');
    const next=row(3).getByRole('button',{name:'采用建议并完成',exact:true});
    await next.scrollIntoViewIfNeeded();
    await page.waitForTimeout(250);
    await next.click();
    await row(3).waitFor({state:'detached'});
    await page.waitForTimeout(350);
    const bounds=await page.locator('.page').boundingBox();
    const y=(await row(4).boundingBox()).y;
    assert.ok(y>=bounds.y-2&&y<bounds.y+bounds.height-40,'长段处理后下一段标题必须在可视区域：'+y+' / '+bounds.y);
    await page.getByRole('button',{name:'首个待确认'}).click();
    await page.waitForFunction(()=>Math.abs(document.querySelector('.slide-bulk-list').getBoundingClientRect().top-document.querySelector('.page').getBoundingClientRect().top)<3);
    await page.getByRole('button',{name:'免费筛查'}).click();
    await page.getByRole('button',{name:'应用并确认 3 段'}).click();
    await page.getByText('剩余 1 段',{exact:true}).waitFor();
    await page.getByRole('button',{name:'撤销上次复核'}).click();
    await page.getByText('剩余 4 段',{exact:true}).waitFor();
    console.log('PASS 短段、长段、首个待确认、只整理口语、撤销');
    const batch=page.getByRole('button',{name:/批量采用建议/});
    const dialog=page.getByRole('dialog',{name:'批量采用建议'});
    const checks=dialog.locator('.batch-line input');
    await batch.click();
    assert.equal(await checks.count(),4);
    await dialog.getByLabel(/全选当前结果/).check();
    await checks.first().uncheck();
    await capture('batch');
    await dialog.getByRole('button',{name:'取消',exact:true}).click();
    await batch.click();
    assert.equal(await dialog.locator('.batch-line input:checked').count(),0);
    await checks.first().check();
    await checks.last().check();
    await dialog.getByRole('button',{name:'采用所选并完成 1 段'}).click();
    await page.getByText('剩余 3 段',{exact:true}).waitFor();
    await row(5).getByText('仅提示疑问，原文未改').waitFor();
    assert.ok((await row(5).locator('textarea').inputValue()).includes('会见于'));
    assert.ok((await row(1).locator('textarea').inputValue()).includes('会见在'));
    await row(5).scrollIntoViewIfNeeded();
    await capture('question');
    await row(5).getByRole('button',{name:'保留原文并完成'}).click();
    await page.getByText('剩余 2 段',{exact:true}).waitFor();
    await page.getByLabel('查找资料文字').fill('第1段');
    await batch.click();
    assert.equal(await checks.count(),1);
    await checks.first().check();
    await dialog.getByRole('button',{name:'仅采用所选'}).click();
    await dialog.waitFor({state:'hidden'});
    assert.ok((await row(1).locator('textarea').inputValue()).includes('会见于'));
    await page.getByText('剩余 2 段',{exact:true}).waitFor();
    console.log('PASS 批量勾选、取消、保留疑问、筛选范围、仅采用不确认');
    const savedText=await row(1).locator('textarea').inputValue();
    await page.getByRole('button',{name:'完成已采用段落（1）'}).click();
    await page.getByText('剩余 1 段',{exact:true}).waitFor();
    await page.getByLabel('查找资料文字').fill('');
    await page.getByLabel(/只看需确认/).uncheck();
    await page.getByLabel('跳转资料片段',{exact:true}).selectOption(seed.ids[1]);
    assert.equal(await row(1).locator('textarea').inputValue(),savedText);
    const last=row(4).getByRole('checkbox',{name:/选中建议/});
    await last.check();
    await page.getByRole('button',{name:'取消选择',exact:true}).click();
    assert.equal(await last.isChecked(),false);
    await last.check();
    await page.getByRole('button',{name:'接受所选（1）'}).click();
    await page.getByText('剩余 0 段',{exact:true}).waitFor();
    console.log('PASS 旧段只完成不改写、正文取消选择和一键接受');
  } finally { await app.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
