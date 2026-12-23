const { _electron: electron } = require('playwright');
const firstWindow = require('./electron-window.cjs');
const {chooseImport,closeImport} = require('./import-modal.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const workspace = path.resolve(__dirname, '..');
const output = path.join(workspace, '.test-artifacts', `desktop-${Date.now()}`);
fs.mkdirSync(output, {recursive: true});
const library = path.join(output, 'library');
const fixture = path.join(output, '课堂转写.txt');
fs.writeFileSync(fixture, '课堂资料测试：原始第一段。\n原始第二段。', 'utf8');
const photo = path.join(output, '照片.png');
fs.writeFileSync(photo, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64'));
const env = {...process.env, NOTE_ASSISTANT_DATA_DIR: library, NOTE_ASSISTANT_TEST_MODE: '1'};
delete env.ELECTRON_RUN_AS_NODE;
if (process.env.NOTE_ASSISTANT_TEST_EXE) delete env.NOTE_ASSISTANT_PYTHON;
const launchOptions = process.env.NOTE_ASSISTANT_TEST_EXE
  ? {executablePath: process.env.NOTE_ASSISTANT_TEST_EXE, args: [], env, timeout: 60000}
  : {args: [workspace], env, timeout: 60000};
const errors = [];
const checks = [];
let application, page;
function checked(label) {checks.push(label);console.log('PASS ' + label);}
async function waitUntil(fn, timeout = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {if (await fn()) return;await new Promise(resolve=>setTimeout(resolve, 100));}
  throw new Error('条件未在规定时间内满足');
}
async function request(method, params={}) {return page.evaluate(({method,params})=>window.noteAssistant.request(method,params),{method,params});}
async function current() {const courses=(await request('overview')).courses;return request('lesson.get',{lessonId:courses[0].lessons[0].id});}
async function dismiss() {const close=page.getByRole('button',{name:'关闭提示',exact:true});if(await close.count())await close.click();}
async function open() {
  application = await electron.launch(launchOptions);
  page = await firstWindow(application);
  await application.evaluate(({BrowserWindow})=>{
    const window=BrowserWindow.getAllWindows()[0];
    window.webContents.setBackgroundThrottling(false);
    window.showInactive();
  });
  page.setDefaultTimeout(10000);
  page.on('pageerror', error=>errors.push(error.message));
  page.on('console', entry=>{if(entry.type()==='error')errors.push(entry.text());});
  await page.getByRole('button',{name:'设置',exact:true}).waitFor();await page.evaluate(()=>window.noteAssistant.saveSettings({automaticText:false}));
}
async function mockImport(files) {
  const before=(await current()).materials.length;
  await chooseImport(page,application,files);
  await waitUntil(async()=>(await current()).materials.length===before+files.length,20000);
  await closeImport(page);
  await page.getByRole('button',{name:'资料校对',exact:true}).click();
  await page.getByRole('heading',{name:'资料校对',exact:true}).waitFor();
}
async function mockExport(file, click) {
  await application.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},file);
  await click();
  await waitUntil(()=>fs.existsSync(file)&&fs.statSync(file).size>20,20000);
  assert(fs.statSync(file).size>20);
}

(async()=>{
  try {
    await open();
    await page.getByRole('heading',{name:'建立你的第一门课程'}).waitFor();
    await page.screenshot({path:path.join(output,'first-launch.png')});
    await page.getByRole('button',{name:'动物生理学',exact:true}).click();
    await page.getByRole('button',{name:'添加课次',exact:true}).click();
    await page.getByLabel('课次标题',{exact:true}).fill('第一课 · 课堂整理');
    await page.getByLabel('所属章节',{exact:true}).fill('第一章');
    await page.getByRole('button',{name:'创建课次',exact:true}).click();
    await page.getByRole('heading',{name:'第一课 · 课堂整理',exact:true}).waitFor();
    assert.equal(await page.getByRole('button',{name:'导入资料',exact:true}).count(),1,'empty lesson has one import entry');
    assert.equal(await page.getByRole('button',{name:'添加知识块',exact:true}).count(),1,'empty lesson has one add-block entry');
    checked('真实空库建立课程和课次');

    await mockImport([fixture]);
    let textarea=page.getByRole('textbox',{name:'校对文字',exact:true});
    await textarea.fill('课堂资料测试：校对后的第一段。\n校对后的第二段。');
    await page.getByRole('button',{name:'笔记',exact:true}).click();
    await waitUntil(async()=>(await current()).materials[0].segments[0].text==='课堂资料测试：校对后的第一段。\n校对后的第二段。');
    await page.getByRole('button',{name:'资料校对',exact:true}).click();
    await textarea.fill('课堂资料测试：校对后的第一段。\n关闭前自动保存的第二段。');
    const closing=page.waitForEvent('close');await application.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].close());
    await closing;await application.close().catch(()=>{});application=null;
    await open();await page.getByRole('button',{name:'资料校对',exact:true}).click();
    textarea=page.getByRole('textbox',{name:'校对文字',exact:true});
    assert.equal(await textarea.inputValue(),'课堂资料测试：校对后的第一段。\n关闭前自动保存的第二段。');
    checked('校对文字切换和正常关闭前自动保存，重启后可继续校对');
    await page.getByRole('button',{name:'校对完成',exact:true}).click();
    await waitUntil(async()=>(await current()).materials[0].segments[0].reviewed===1);
    const confirmedVersion=(await current()).materials[0].segments[0].version;
    await page.getByRole('alert').waitFor({state:'hidden'});
    await page.screenshot({path:path.join(output,'proofreading.png')});
    await page.getByRole('button',{name:'复制到笔记',exact:true}).click();
    await waitUntil(async()=>(await current()).blocks.length===1);
    await page.getByRole('heading',{name:'课堂转写 / 全文',exact:true}).waitFor();
    checked('原文对照、校对确认和带出处复制为知识块');

    await page.getByRole('button',{name:'编辑',exact:true}).click();
    await page.getByRole('textbox',{name:'知识块标题',exact:true}).fill('知识点一 · 整理后的课堂内容');
    const editor=page.getByRole('textbox',{name:'知识块正文',exact:true});
    await editor.fill('课堂资料测试：校对后的第一段。\n保留主要解释，人工合并重复内容。');
    await page.getByRole('button',{name:'立即保存',exact:true}).click();
    await waitUntil(async()=>(await current()).blocks[0].title==='知识点一 · 整理后的课堂内容');
    await page.getByRole('button',{name:'完成编辑',exact:true}).click();
    await page.getByRole('button',{name:'出处',exact:true}).click();
    await page.getByRole('heading',{name:'知识块出处'}).waitFor();
    assert(await page.locator('.citation').getByText('课堂转写.txt',{exact:true}).isVisible());
    await dismiss();
    await page.screenshot({path:path.join(output,'workbench.png')});
    checked('知识块编辑、自动保存及出处侧栏');
    await page.getByRole('button',{name:'关闭出处',exact:true}).click();

    await page.getByRole('button',{name:'资料校对',exact:true}).click();
    await textarea.fill('课堂资料测试：原资料修订后的文字。');
    await page.getByRole('button',{name:'校对完成',exact:true}).click();
    await waitUntil(async()=>(await current()).materials[0].segments[0].version===confirmedVersion+1);
    await page.getByRole('button',{name:'笔记',exact:true}).click();
    await page.locator('.warning').filter({hasText:'关联资料已修改'}).waitFor();
    assert(!(await page.getByRole('button',{name:'已核对，更新出处',exact:true}).isDisabled()));
    assert.equal((await current()).blocks[0].sources[0].version,confirmedVersion);
    checked('资料修订保留笔记正文并标记过期出处');
    await page.getByRole('button',{name:'资料校对',exact:true}).click();
    await page.getByRole('button',{name:'校对完成',exact:true}).click();
    await waitUntil(async()=>(await current()).materials[0].segments[0].reviewed===1);
    await page.getByRole('button',{name:'笔记',exact:true}).click();
    await page.getByRole('button',{name:'已核对，更新出处',exact:true}).click();
    await waitUntil(async()=>(await current()).blocks[0].source_stale===0);
    await page.getByRole('button',{name:'编辑',exact:true}).click();
    await page.getByRole('textbox',{name:'知识块标题',exact:true}).fill('知识点一 · 整理后的课堂内容（已核对）');
    await page.getByRole('button',{name:'立即保存',exact:true}).click();
    await waitUntil(async()=>(await current()).blocks[0].source_stale===0);
    await page.getByRole('button',{name:'完成编辑',exact:true}).click();

    await page.getByRole('button',{name:'添加知识块',exact:true}).click();
    await page.getByRole('textbox',{name:'知识块标题',exact:true}).fill('知识点二 · 课后补记');
    await page.getByRole('textbox',{name:'知识块正文',exact:true}).fill('课堂资料测试：第二个知识块。');
    await page.getByRole('button',{name:'完成编辑',exact:true}).click();
    await page.getByRole('button',{name:'上移',exact:true}).click();
    await waitUntil(async()=>(await current()).blocks[0].title==='知识点二 · 课后补记');
    checked('知识块顺序调整');
    await page.getByRole('button',{name:'历史版本',exact:true}).click();
    await page.getByRole('dialog',{name:'知识块历史版本'}).waitFor();
    assert(await page.locator('.history-entry').count()>=1);
    await page.getByRole('button',{name:'关闭对话框',exact:true}).click();
    checked('历史版本可查看（恢复另由数据库测试覆盖）');

    for (const [format,label] of [['markdown','Markdown 文件'],['docx','Word 文档'],['pdf','PDF 文档']]) {
      const file=path.join(output,'export.'+{markdown:'md',docx:'docx',pdf:'pdf'}[format]);
      await page.getByRole('button',{name:'导出笔记',exact:true}).click();
      await mockExport(file,()=>page.getByRole('button',{name:label}).click());
      await page.getByRole('dialog').waitFor({state:'hidden'});
    }
    assert(fs.readFileSync(path.join(output,'export.md'),'utf8').includes('课堂转写.txt'));
    assert.equal(fs.readFileSync(path.join(output,'export.pdf')).subarray(0,4).toString(),'%PDF');
    checked('通过真实桌面导出 Markdown、Word 和 PDF');

    await mockImport([path.join(output,'export.pdf')]);
    await waitUntil(async()=>(await current()).materials.some(m=>m.kind==='pdf'&&m.segments.some(s=>s.text.includes('知识点'))));
    const pdfId=(await current()).materials.find(m=>m.kind==='pdf').id;
    await page.getByLabel('选择校对资料',{exact:true}).selectOption(pdfId);
    await page.locator('img.pdf-page-preview').first().waitFor();await waitUntil(()=>page.locator('img.pdf-page-preview').first().evaluate(i=>i.complete&&i.naturalWidth>0));
    await page.screenshot({path:path.join(output,'pdf-reference.png')});
    checked('PDF 逐页提取含中文文字并进入参考页');

    await page.getByRole('button',{name:'复习',exact:true}).click();
    await page.getByRole('button',{name:'课程导图',exact:true}).click();
    const cardNodes=await request('card.map',{courseId:(await current()).lesson.course_id});
    await waitUntil(async()=>(await page.locator('.react-flow__node').count())===cardNodes.nodes.length);
    await page.locator('.react-flow__node').filter({hasText:'知识点一'}).click();
    await page.getByRole('heading',{name:'知识点一 · 整理后的课堂内容（已核对）'}).waitFor();
    await page.getByRole('button',{name:'复习',exact:true}).click();
    await page.getByRole('button',{name:'课程导图',exact:true}).click();
    await page.screenshot({path:path.join(output,'course-map.png')});
    await mockExport(path.join(output,'export.mm'),()=>page.getByRole('button',{name:'导出 FreeMind',exact:true}).click());
    assert(fs.readFileSync(path.join(output,'export.mm'),'utf8').startsWith('<map version="1.0.1">'));
    checked('独立课程导图跳转对应知识卡片与 FreeMind 原生导出');

    await page.getByRole('button',{name:'笔记',exact:true}).click();
    await mockImport([photo]);
    const materials=(await current()).materials;
    const photoId=materials.find(m=>m.kind==='image').id;
    await page.getByRole('combobox',{name:'选择校对资料'}).selectOption(photoId);
    await waitUntil(async()=>page.locator('img.reference-image').evaluate(img=>img.complete&&img.naturalWidth===1));
    await textarea.fill('人工确认的照片文字');
    await page.getByRole('button',{name:'校对完成',exact:true}).click();
    await page.getByText('原照片的本机副本已在校对后清除，用户原文件保留。',{exact:false}).waitFor();
    assert(fs.existsSync(photo));
    assert.equal(fs.readdirSync(path.join(library,'temporary-images')).length,0);
    await textarea.fill('修改后的照片文字');
    await page.getByRole('button',{name:'校对完成',exact:true}).click();
    await waitUntil(async()=>(await current()).materials.find(m=>m.kind==='image').segments[0].version===3);
    assert((await current()).materials.find(m=>m.kind==='image').original_cleared);
    await page.getByRole('button',{name:'校对完成',exact:true}).click();
    await waitUntil(async()=>(await current()).materials.find(m=>m.kind==='image').status==='confirmed');
    checked('照片预览、手动确认和仅清理软件临时副本');

    await page.getByRole('button',{name:'设置',exact:true}).click();
    await page.getByLabel('业务空间 ID 或 API Host',{exact:true}).fill('llm-test-workspace.cn-beijing.maas.aliyuncs.com');
    const fakeKey='test-only-not-a-real-key-267a';
    await page.getByLabel('API 密钥',{exact:true}).fill(fakeKey);
    await page.getByRole('button',{name:'保存设置',exact:true}).click();
    await page.getByRole('dialog').waitFor({state:'hidden'});
    const settings=await page.evaluate(()=>window.noteAssistant.getSettings());
    assert(settings.hasKey);
    assert.equal(settings.cloudAvailable,true);
    assert.equal(settings.monthlyBudget,undefined);
    assert(!JSON.stringify(settings).includes(fakeKey));
    assert(!fs.readFileSync(path.join(library,'provider-key.enc')).includes(Buffer.from(fakeKey)));
    const blocked=await page.evaluate(()=>window.noteAssistant.request('material.asset',{materialId:'invalid'}).then(()=>false,()=>true));
    assert(blocked);
    checked('密钥本机加密保存、百炼配置及通信权限限制');

    await page.getByRole('button',{name:'笔记',exact:true}).click();
    await application.close();
    application=null;
    await open();
    await page.getByRole('heading',{name:'知识点二 · 课后补记',exact:true}).waitFor();
    assert.equal((await current()).blocks.length,2);
    await page.locator('.lesson-item').first().click();
    await page.getByRole('heading',{name:'知识点二 · 课后补记',exact:true}).waitFor();
    assert.equal((await current()).materials.find(m=>m.kind==='image').status,'confirmed');
    checked('重启后课程、顺序、笔记和确认资料仍保留');
    assert.deepEqual(errors,[],'页面产生错误：'+errors.join('\n'));
    checked('真实 Electron 界面无脚本或资源错误');
    fs.writeFileSync(path.join(output,'result.json'),JSON.stringify({passed:checks.length,checks,errors,packaged:Boolean(process.env.NOTE_ASSISTANT_TEST_EXE)},null,2));
    console.log('ARTIFACTS '+output);
  } catch(error) {
    console.error(error.stack);
    if(page&&!page.isClosed())await page.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});
    fs.writeFileSync(path.join(output,'failure.json'),JSON.stringify({checks,errors,error:String(error)},null,2));
    process.exitCode=1;
  } finally {
    if(application) {
      await application.evaluate(({BrowserWindow,app})=>{for(const window of BrowserWindow.getAllWindows())window.destroy();app.quit();}).catch(()=>{});
      await application.close().catch(()=>{});
    }
  }
})();
