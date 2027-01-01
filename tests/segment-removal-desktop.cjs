const { _electron: electron } = require('playwright');
const firstWindow = require('./electron-window.cjs');
const { chooseImport, closeImport } = require('./import-modal.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const workspace = path.resolve(__dirname, '..');
const output = path.join(workspace, '.test-artifacts', `segment-removal-${Date.now()}`);
fs.mkdirSync(output, { recursive: true });
const library = path.join(output, 'library');
const fixture = path.join(output, '课堂转写.txt');
const paragraphs = '第一段课堂原文。\n第二段课堂原文。';
fs.writeFileSync(fixture, paragraphs, 'utf8');
const env = { ...process.env, NOTE_ASSISTANT_DATA_DIR: library, NOTE_ASSISTANT_TEST_MODE: '1' };
delete env.ELECTRON_RUN_AS_NODE;
if (process.env.NOTE_ASSISTANT_TEST_EXE) delete env.NOTE_ASSISTANT_PYTHON;
const launchOptions = process.env.NOTE_ASSISTANT_TEST_EXE
  ? { executablePath: process.env.NOTE_ASSISTANT_TEST_EXE, args: [], env, timeout: 60000 }
  : { args: [workspace], env, timeout: 60000 };
const errors = [];
let application, page;
function pass(label) { console.log('PASS ' + label); }
async function waitUntil(fn, timeout = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeout) { if (await fn()) return; await new Promise(resolve => setTimeout(resolve, 100)); }
  throw new Error('条件未在规定时间内满足');
}
async function request(method, params = {}) {
  return page.evaluate(({ method, params }) => window.noteAssistant.request(method, params), { method, params });
}
async function lesson() {
  const courses = (await request('overview')).courses;
  return request('lesson.get', { lessonId: courses[0].lessons[0].id });
}

(async () => {
  try {
    application = await electron.launch(launchOptions);
    page = await firstWindow(application);
    await application.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      window.webContents.setBackgroundThrottling(false);
      window.showInactive();
    });
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', entry => { if (entry.type() === 'error') errors.push(entry.text()); });
    await page.getByRole('button', { name: '设置', exact: true }).waitFor();
    await page.evaluate(() => window.noteAssistant.saveSettings({ automaticText: false, automaticNotes: false, onlineVerification: false }));
    await page.getByRole('heading', { name: '建立你的第一门课程' }).waitFor();
    await page.getByRole('button', { name: '动物生理学', exact: true }).click();
    await page.getByRole('button', { name: '添加课次', exact: true }).click();
    await page.getByLabel('课次标题', { exact: true }).fill('移除全文回归');
    await page.getByRole('button', { name: '创建课次', exact: true }).click();
    await page.getByRole('heading', { name: '移除全文回归', exact: true }).waitFor();

    await chooseImport(page, application, [fixture]);
    await waitUntil(async () => (await lesson()).materials.length === 1, 20000);
    await closeImport(page);
    await page.getByRole('button', { name: '资料校对', exact: true }).click();
    await page.getByRole('heading', { name: '资料校对', exact: true }).waitFor();
    const imported = (await lesson()).materials[0];
    const materialId = imported.id;
    assert.equal(imported.segments.length, 1, 'TXT 两段应作为单片段导入');
    assert.equal(imported.segments[0].text, paragraphs);
    await page.getByLabel('选择校对资料', { exact: true }).selectOption(materialId);
    const editor = page.getByRole('textbox', { name: '校对文字', exact: true });
    await editor.waitFor();
    await waitUntil(async () => await editor.inputValue() === paragraphs);

    assert.equal(await page.getByRole('button', { name: '回听本段', exact: true }).count(), 0, '无音频时不出现回听本段');
    assert.equal(await page.getByText('设置起止时间', { exact: true }).count(), 0, '无音频时不出现设置起止时间');
    assert.equal(await page.locator('.proofread-legend').count(), 0, '无 AI 时不显示校对图例');
    pass('无音频不显示回听与起止时间，无 AI 不显示图例');

    const removeAll = page.getByRole('button', { name: '移除全文', exact: true });
    await removeAll.click();
    let dialog = page.getByRole('dialog');
    await dialog.waitFor();
    await dialog.getByRole('button', { name: /取消/ }).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(await editor.inputValue(), paragraphs, '取消后编辑内容不变');
    assert.equal((await lesson()).materials[0].segments.length, 1);
    assert.equal((await lesson()).materials[0].segments[0].text, paragraphs);
    pass('点击移除全文出现确认框，取消后内容不变');

    await removeAll.click();
    dialog = page.getByRole('dialog');
    await dialog.waitFor();
    await dialog.getByRole('button', { name: '确认移除全文', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    await waitUntil(async () => (await lesson()).materials.find(m => m.id === materialId).segments.length === 0);
    const removedMaterial = (await lesson()).materials.find(m => m.id === materialId);
    assert.equal(removedMaterial.segments.length, 0, '库中不应再有活动片段');
    assert(removedMaterial.archivedSegments.some(span => span.id === imported.segments[0].id));
    const removedRows = await request('review.removed', { materialId });
    assert.deepEqual(removedRows.map(row => row.text), [paragraphs]);
    const removedPanel = page.locator('.removed-segments');
    await removedPanel.waitFor();
    const usageReport = page.locator('.usage-report');
    await usageReport.waitFor();
    const usageText = await usageReport.textContent();
    assert(!usageText.includes('扫描件') && !usageText.includes('尚未识别出文字'), '资料使用情况不应误报扫描件或未识别文字');
    assert.equal(await page.getByText('点击重新转写录音', { exact: false }).count(), 0);
    assert.equal(await page.getByText('扫描件或图片页 · 未识别文字', { exact: false }).count(), 0);
    assert.equal(await page.getByText('本页未提取到可用文字，需要图片识别或人工填写。', { exact: false }).count(), 0);
    assert.equal(await page.locator('.file-state').filter({ hasText: /扫描件|未识别文字/ }).count(), 0);
    assert.equal(await page.getByRole('button', { name: '重新转写录音', exact: true }).count(), 0);
    pass('确认移除后库无活动片段，界面无误报扫描件或重新转写录音');

    if (!await removedPanel.evaluate(element => element.open)) await removedPanel.locator('summary').click();
    await removedPanel.getByRole('button', { name: '恢复', exact: true }).click();
    await waitUntil(async () => {
      const material = (await lesson()).materials.find(m => m.id === materialId);
      return material.segments.length === 1 && material.segments[0].text === paragraphs && material.archivedSegments.length === 0;
    });
    await waitUntil(async () => await editor.inputValue() === paragraphs);
    assert.equal((await request('review.removed', { materialId })).length, 0);
    const restored = (await lesson()).materials.find(m => m.id === materialId);
    assert.equal(restored.segments[0].text, paragraphs, '两段原文应完整还原');
    pass('展开已移除句子并恢复，两段原文完整还原');

    assert.deepEqual(errors, [], '页面产生错误：' + errors.join('\n'));
    fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({ passed: true, errors }, null, 2));
    console.log('ARTIFACTS ' + output);
  } catch (error) {
    console.error(error.stack);
    if (page && !page.isClosed()) await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
    fs.writeFileSync(path.join(output, 'failure.json'), JSON.stringify({ error: String(error), errors }, null, 2));
    process.exitCode = 1;
  } finally {
    if (application) {
      await application.evaluate(({ BrowserWindow, app }) => { for (const window of BrowserWindow.getAllWindows()) window.destroy(); app.quit(); }).catch(() => {});
      await application.close().catch(() => {});
    }
  }
})();
