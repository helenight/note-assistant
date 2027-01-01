const {_electron:electron}=require('playwright');
const firstWindow=require('./electron-window.cjs');
const {chooseImport,closeImport}=require('./import-modal.cjs');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');

const workspace=path.resolve(__dirname,'..');
const output=path.join(workspace,'.test-artifacts',`draft-navigation-${Date.now()}`);
fs.mkdirSync(output,{recursive:true});
const library=path.join(output,'library');
const firstFixture=path.join(output,'第一课资料.txt');
const secondFixture=path.join(output,'第二课资料.txt');

const firstTitle='第一课 · 草稿导航';
const secondTitle='第二课 · 搜索跳转';
const firstPart1='第一课原始第一段：细胞膜控制物质进出。';
const firstPart2='第一课原始第二段：动作电位沿神经纤维传导。';
const firstInitial=firstPart1+'\n'+firstPart2;
const firstRevised='第一课修订第一段：钠钾泵维持膜电位。';
const secondRevised='第一课修订第二段：动作电位沿神经纤维传导。';
const firstReturned='第一课返回修改第一段：钠钾泵维持膜电位与兴奋性。';
const secondInitial='第二课原始文字：心肌细胞具有自动节律性。';
const secondEdited='第二课编辑后的文字：心肌细胞具有自动节律性。';
const searchQuery='钠钾泵维持膜电位';

fs.writeFileSync(firstFixture,firstInitial,'utf8');
fs.writeFileSync(secondFixture,secondInitial,'utf8');

const env={...process.env,NOTE_ASSISTANT_DATA_DIR:library,NOTE_ASSISTANT_TEST_MODE:'1'};
delete env.ELECTRON_RUN_AS_NODE;
if(process.env.NOTE_ASSISTANT_TEST_EXE)delete env.NOTE_ASSISTANT_PYTHON;
const launchOptions=process.env.NOTE_ASSISTANT_TEST_EXE
  ?{executablePath:process.env.NOTE_ASSISTANT_TEST_EXE,args:[],env,timeout:60000}
  :{args:[workspace],env,timeout:60000};

const checks=[];
const errors=[];
let application,page;
let courseId,firstLessonId,secondLessonId,firstMaterialId,secondMaterialId;

function checked(label) {
  checks.push(label);
  console.log('PASS '+label);
}

async function waitUntil(predicate,timeout=20000,label='条件') {
  const start=Date.now();
  while(Date.now()-start<timeout) {
    if(await predicate())return;
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  throw new Error(`等待超时：${label}`);
}

async function request(method,params={}) {
  return page.evaluate(({method,params})=>window.noteAssistant.request(method,params),{method,params});
}

async function lessonData(lessonId) {
  return request('lesson.get',{lessonId});
}

function materialOf(data,materialId) {
  const material=data.materials.find(item=>item.id===materialId);
  assert.ok(material,`真实库中应有资料 ${materialId}`);
  return material;
}

async function close() {
  if(!application)return;
  await application.evaluate(({BrowserWindow,app})=>{
    for(const window of BrowserWindow.getAllWindows())window.destroy();
    app.quit();
  }).catch(()=>{});
  await application.close().catch(()=>{});
  application=null;
}

async function open() {
  application=await electron.launch(launchOptions);
  page=await firstWindow(application);
  await application.evaluate(({BrowserWindow})=>{
    const window=BrowserWindow.getAllWindows()[0];
    window.webContents.setBackgroundThrottling(false);
    window.showInactive();
  });
  page.setDefaultTimeout(15000);
  page.on('pageerror',error=>errors.push(error.message));
  page.on('console',entry=>{if(entry.type()==='error')errors.push(entry.text());});
  await page.getByRole('button',{name:'设置',exact:true}).waitFor();
  await page.evaluate(()=>window.noteAssistant.saveSettings({automaticText:false,automaticNotes:false,onlineVerification:false}));
}

async function importText(lessonId,file) {
  const before=(await lessonData(lessonId)).materials.length;
  await chooseImport(page,application,[file]);
  await waitUntil(async()=>(await lessonData(lessonId)).materials.length===before+1,20000,'导入文字写入真实库');
  const imported=(await lessonData(lessonId)).materials.at(-1);
  assert.equal(imported.name,path.basename(file));
  assert.ok(imported.segments.length>0,'导入文字应生成真实片段');
  const dialog=page.getByRole('dialog',{name:'导入本课资料',exact:true});
  await dialog.getByText(path.basename(file),{exact:true}).waitFor();
  await closeImport(page);
  await dialog.waitFor({state:'hidden'});
  await page.getByRole('button',{name:'资料校对',exact:true}).click();
  await page.getByRole('heading',{name:'资料校对',exact:true}).waitFor();
  const picker=page.getByLabel('选择校对资料',{exact:true});
  await picker.waitFor();
  await picker.locator(`option[value="${imported.id}"]`).waitFor({state:'attached'});
  await picker.selectOption(imported.id);
  await waitUntil(async()=>await picker.inputValue()===imported.id,15000,'选择新导入资料');
  return imported;
}

async function openReviewTools() {
  const tools=page.locator('.review-tools');
  await tools.waitFor();
  if(await tools.getAttribute('open')===null)await tools.locator('summary').click();
  await tools.getByRole('button',{name:'按换行或句号拆为多段',exact:true}).waitFor();
}

(async()=>{
  try {
    await open();
    await page.getByRole('button',{name:'动物生理学',exact:true}).click();
    await page.getByRole('button',{name:'添加课次',exact:true}).click();
    const createDialog=page.getByRole('dialog',{name:'新建课次',exact:true});
    await createDialog.waitFor();
    await page.getByLabel('课次标题',{exact:true}).fill(firstTitle);
    await page.getByLabel('所属章节',{exact:true}).fill('第一章');
    await page.getByRole('button',{name:'创建课次',exact:true}).click();
    await page.getByRole('heading',{name:firstTitle,exact:true}).waitFor();
    const overview=await request('overview');
    assert.equal(overview.courses.length,1);
    assert.equal(overview.courses[0].name,'动物生理学');
    assert.equal(overview.courses[0].lessons.length,1);
    assert.equal(overview.courses[0].lessons[0].title,firstTitle);
    courseId=overview.courses[0].id;
    firstLessonId=overview.courses[0].lessons[0].id;
    const created=await lessonData(firstLessonId);
    assert.equal(created.lesson.title,firstTitle);
    assert.equal(created.materials.length,0);

    const firstMaterial=await importText(firstLessonId,firstFixture);
    firstMaterialId=firstMaterial.id;
    assert.equal(firstMaterial.kind,'text');
    assert.equal(firstMaterial.segments.length,1);
    assert.equal(firstMaterial.segments[0].text,firstInitial);
    await openReviewTools();
    await page.locator('.review-tools').getByRole('button',{name:'按换行或句号拆为多段',exact:true}).click();
    await waitUntil(async()=>materialOf(await lessonData(firstLessonId),firstMaterialId).segments.length===2,20000,'按换行拆分为两段');
    const split=materialOf(await lessonData(firstLessonId),firstMaterialId);
    assert.deepEqual(split.segments.map(segment=>segment.text),[firstPart1,firstPart2]);
    assert.deepEqual(split.segments.map(segment=>segment.page),['第 1 段','第 2 段']);
    assert(split.segments.every(segment=>segment.reviewed===0));
    await page.getByRole('button',{name:'逐段校对',exact:true}).waitFor();
    checked('创建课程课次，导入两句换行TXT并通过录音与AI处理选项拆为两段');

    await page.getByRole('button',{name:'逐段校对',exact:true}).click();
    const editor=page.getByRole('textbox',{name:'校对文字',exact:true});
    await editor.waitFor();
    await waitUntil(async()=>await editor.inputValue()===firstPart1,15000,'逐段校对显示第一段');
    await page.getByRole('button',{name:'校对完成',exact:true}).click();
    await waitUntil(async()=>materialOf(await lessonData(firstLessonId),firstMaterialId).segments[0].reviewed===1,20000,'第一段校对确认写入真实库');
    await page.locator('.review-panel .review-status.ok').waitFor();
    let segments=materialOf(await lessonData(firstLessonId),firstMaterialId).segments;
    assert.equal(segments[0].reviewed,1);
    assert.equal(segments[1].reviewed,0);

    await editor.fill(firstRevised);
    assert.equal(await editor.inputValue(),firstRevised);
    const onlyConfirm=page.locator('.slide-review-toolbar').getByRole('checkbox',{name:/只看需确认/});
    await onlyConfirm.waitFor();
    await onlyConfirm.click();
    await waitUntil(async()=>await onlyConfirm.isChecked(),15000,'只看需确认勾选生效');
    await waitUntil(async()=>await page.getByLabel('选择资料页',{exact:true}).inputValue()===segments[1].id,15000,'只看需确认自动跳到第二段');
    await waitUntil(async()=>await editor.inputValue()===firstPart2,15000,'第二段编辑器就绪');
    assert.equal(await onlyConfirm.isChecked(),true);

    await editor.fill(secondRevised);
    assert.equal(await editor.inputValue(),secondRevised);
    const firstTab=page.locator('.view-tabs button').first();
    await firstTab.waitFor();
    await firstTab.click();
    await page.locator('.note-page').waitFor();
    await waitUntil(async()=>{
      const current=materialOf(await lessonData(firstLessonId),firstMaterialId).segments;
      return current.length===2&&current[0].text===firstRevised&&current[1].text===secondRevised;
    },20000,'通过主导航离开后保存两段校对文字');
    segments=materialOf(await lessonData(firstLessonId),firstMaterialId).segments;
    assert.equal(segments[0].text,firstRevised);
    assert.equal(segments[1].text,secondRevised);
    assert.equal(segments[0].page,'第 1 段');
    assert.equal(segments[1].page,'第 2 段');
    checked('修改已确认第一段后勾只看需确认自动跳第二段，编辑第二段并通过主导航离开时两段均保存');

    await page.getByRole('button',{name:'资料校对',exact:true}).click();
    await page.getByRole('heading',{name:'资料校对',exact:true}).waitFor();
    const picker=page.getByLabel('选择校对资料',{exact:true});
    await picker.waitFor();
    await waitUntil(async()=>await picker.inputValue()===firstMaterialId,15000,'返回第一课资料校对');
    await page.getByRole('button',{name:'逐段校对',exact:true}).click();
    const returnEditor=page.getByRole('textbox',{name:'校对文字',exact:true});
    await returnEditor.waitFor();
    await waitUntil(async()=>await returnEditor.inputValue()===firstRevised,15000,'返回逐段校对显示已保存的第一段');
    await returnEditor.fill(firstReturned);
    assert.equal(await returnEditor.inputValue(),firstReturned);

    await page.getByRole('button',{name:'新建课次',exact:true}).click();
    const newLessonDialog=page.getByRole('dialog',{name:'新建课次',exact:true});
    await newLessonDialog.waitFor();
    await page.getByLabel('课次标题',{exact:true}).fill(secondTitle);
    await page.getByLabel('所属章节',{exact:true}).fill('第二章');
    await page.getByRole('button',{name:'创建课次',exact:true}).click();
    await newLessonDialog.waitFor({state:'hidden'});
    await page.getByRole('heading',{name:secondTitle,exact:true}).waitFor();
    await page.locator('.lesson-item.active').filter({hasText:secondTitle}).waitFor();
    const twoLessons=await request('overview');
    assert.equal(twoLessons.courses.length,1);
    assert.equal(twoLessons.courses[0].lessons.length,2);
    assert.equal(twoLessons.courses[0].lessons[0].title,firstTitle);
    assert.equal(twoLessons.courses[0].lessons[1].title,secondTitle);
    secondLessonId=twoLessons.courses[0].lessons[1].id;
    const secondData=await lessonData(secondLessonId);
    assert.equal(secondData.lesson.title,secondTitle);
    assert.equal(secondData.materials.length,0);
    assert.equal(secondData.blocks.length,0);
    await waitUntil(async()=>materialOf(await lessonData(firstLessonId),firstMaterialId).segments[0].text===firstReturned,20000,'新建课次保存第一课改动');
    segments=materialOf(await lessonData(firstLessonId),firstMaterialId).segments;
    assert.equal(segments[0].text,firstReturned);
    assert.equal(segments[1].text,secondRevised);
    checked('返回逐段修改文字后新建课次进入第二课，并保存第一课改动');

    const secondMaterial=await importText(secondLessonId,secondFixture);
    secondMaterialId=secondMaterial.id;
    assert.equal(secondMaterial.kind,'text');
    assert.equal(secondMaterial.segments.length,1);
    assert.equal(secondMaterial.segments[0].text,secondInitial);
    const secondEditor=page.getByRole('textbox',{name:'校对文字',exact:true});
    await secondEditor.waitFor();
    await waitUntil(async()=>await secondEditor.inputValue()===secondInitial,15000,'第二课校对文字就绪');
    await secondEditor.fill(secondEdited);
    assert.equal(await secondEditor.inputValue(),secondEdited);

    await page.getByRole('button',{name:'搜索',exact:true}).click();
    const searchDialog=page.getByRole('dialog',{name:'搜索本机资料',exact:true});
    await searchDialog.waitFor();
    const searchInput=page.getByLabel('搜索关键词',{exact:true});
    await searchInput.waitFor();
    await searchInput.fill(searchQuery);
    await searchDialog.getByRole('button',{name:'搜索',exact:true}).click();
    const hit=page.locator('.search-hit').filter({hasText:firstTitle}).filter({hasText:'钠钾泵'}).first();
    await hit.waitFor();
    assert.match(await hit.locator('.search-kind').innerText(),/资料/);
    await hit.click();
    await searchDialog.waitFor({state:'hidden'});
    await page.getByRole('heading',{name:'资料校对',exact:true}).waitFor();
    await page.locator('.lesson-item.active').filter({hasText:firstTitle}).waitFor();
    const resultPicker=page.getByLabel('选择校对资料',{exact:true});
    await resultPicker.waitFor();
    await waitUntil(async()=>await resultPicker.inputValue()===firstMaterialId,15000,'搜索跳转到第一课资料');
    const firstResultRow=page.locator('.slide-review-row textarea').first();
    await firstResultRow.waitFor();
    await waitUntil(async()=>await firstResultRow.inputValue()===firstReturned,15000,'搜索打开第一课已保存正文');
    await waitUntil(async()=>{
      const current=materialOf(await lessonData(secondLessonId),secondMaterialId);
      return current.segments.length===1&&current.segments[0].text===secondEdited;
    },20000,'搜索切换前保存第二课校对草稿');
    const savedSecond=materialOf(await lessonData(secondLessonId),secondMaterialId);
    assert.equal(savedSecond.segments.length,1);
    assert.equal(savedSecond.segments[0].text,secondEdited);
    assert.equal(savedSecond.segments[0].reviewed,0);
    const stillFirst=materialOf(await lessonData(firstLessonId),firstMaterialId);
    assert.equal(stillFirst.segments[0].text,firstReturned);
    assert.equal(stillFirst.segments[1].text,secondRevised);
    checked('第二课编辑校对文字后通过搜索打开第一课资料，切换前第二课草稿已保存');

    assert.deepEqual(errors,[],'页面产生错误：'+errors.join('\n'));
    checked('真实桌面回归过程无页面脚本或资源错误');
    fs.writeFileSync(path.join(output,'result.json'),JSON.stringify({passed:checks.length,checks,errors,packaged:Boolean(process.env.NOTE_ASSISTANT_TEST_EXE)},null,2));
    console.log('ARTIFACTS '+output);
  } catch(error) {
    console.error(error.stack);
    if(page&&!page.isClosed())await page.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});
    fs.writeFileSync(path.join(output,'failure.json'),JSON.stringify({checks,errors,error:String(error)},null,2));
    process.exitCode=1;
  } finally {
    await close();
  }
})();
