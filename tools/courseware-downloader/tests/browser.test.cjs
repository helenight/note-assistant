const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { pptx, pdf } = require('../extension/formats.js');
const artifact = path.resolve(__dirname, '../../../.test-artifacts/courseware-downloader');
const extension = path.resolve(__dirname, '../extension');
const origin = 'https://jx.cau.edu.cn';
const fixture = origin + '/courseware-test/lesson';
const results = [];
const check = (name, value) => { assert.ok(value, name); results.push(name); console.log('PASS', name); };

(async () => {
  fs.mkdirSync(artifact, { recursive: true });
  const jpeg = fs.readFileSync(path.join(artifact, 'sample-slide.jpg'));
  const seed = [{ width: 960, height: 540, jpeg }];
  const original = pptx(seed, '原始测试课件');
  const originalPdf = pdf(seed);
  const executable = process.env.COURSEWARE_CHROMIUM_PATH || chromium.executablePath();
  const profile = path.join(artifact, 'browser-profile-' + Date.now());
  const context = await chromium.launchPersistentContext(profile, {
    executablePath: executable, channel: 'chromium', headless: true, viewport: { width: 1280, height: 980 }, acceptDownloads: true,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  try {
    await context.route(origin + '/courseware-test/**', async route => {
      const url = new URL(route.request().url());
      const file = url.pathname.split('/').pop();
      if (file === 'source.pptx') return route.fulfill({ status: 200, contentType: 'application/octet-stream', body: Buffer.from(original) });
      if (file === 'denied.pptx') return route.fulfill({ status: 200, contentType: 'text/html;charset=utf-8', body: '<html><body>您无权下载！！</body></html>' });
      if (file === 'slow.pptx') { await new Promise(r=>setTimeout(r,1200)); try { return await route.fulfill({ status: 200, body: Buffer.from(original) }); } catch { return; } }
      if (/^page\d\.jpg$/.test(file)) return route.fulfill({ status: 200, contentType: 'image/jpeg', body: jpeg });
      if (file === 'broken.jpg') return route.fulfill({ status: 404, body: 'not found' });
      if (file === 'pdfviewer') return route.fulfill({ status: 200, contentType: 'text/html', body: `<html><title>PDF 预览</title><script>window.PDFViewerApplication={pdfDocument:{getData:async()=>new Uint8Array(${JSON.stringify([...originalPdf])})}};</script><p>PDF 测试预览</p></html>` });
      return route.fulfill({ status: 200, contentType: 'text/html;charset=utf-8', body: '<html><head><title>免疫生理 · 下载器测试资料</title></head><body><a href="source.pptx">下载原始 PPT</a><a href="denied.pptx">权限错误入口</a><a href="slow.pptx">慢速入口</a><iframe src="pdfviewer"></iframe><img width="960" height="540" src="page1.jpg"><img width="960" height="540" src="page2.jpg"><img width="960" height="540" src="page3.jpg"></body></html>' });
    });
    const course = await context.newPage();
    await course.goto(fixture);
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', { timeout: 12000 });
    const extensionId = new URL(worker.url()).host;
    const target = await worker.evaluate(async url => (await chrome.tabs.query({})).find(tab=>tab.url===url).id, fixture);
    const panel = await context.newPage();
    await panel.addInitScript(() => {
      if (globalThis.chrome?.downloads?.download) {
        const actual = chrome.downloads.download.bind(chrome.downloads);
        chrome.downloads.download = options => actual({ ...options, saveAs: false });
      }
    });
    const saved = [];
    panel.on('download', download => {
      const destination = path.join(artifact, download.suggestedFilename());
      const promise = download.saveAs(destination).then(()=>destination);
      saved.push(promise);
    });
    await panel.goto(`chrome-extension://${extensionId}/panel.html?tab=${target}`);
    await panel.locator('#status').filter({ hasText: '检测完成' }).waitFor();
    check('collects all three loaded preview pages', await panel.locator('.page').count() === 3);
    check('detects already loaded PDF.js document', await panel.locator('.file-info').filter({ hasText: '当前 PDF 预览' }).count() === 1);
    await panel.locator('#pages').scrollIntoViewIfNeeded();
    await panel.waitForFunction(()=>[...document.querySelectorAll('.page img')].every(img=>img.complete && img.naturalWidth > 0));
    check('preview thumbnails display in the extension page', true);
    await panel.screenshot({ path: path.join(artifact, '工具界面.png'), fullPage: true });
    await panel.locator('.file-row').filter({ hasText: '下载原始 PPT' }).getByRole('button').click();
    await panel.locator('#status').filter({ hasText: '已保存 PPTX' }).waitFor({ timeout: 15000 });
    check('real extension validates and downloads the original PPTX', true);
    await panel.locator('.file-row').filter({ hasText: '权限错误入口' }).getByRole('button').click();
    await panel.locator('#status').filter({ hasText: '登录或权限提示' }).waitFor();
    check('refuses HTTP 200 permission HTML disguised as PPTX', saved.length === 1);
    await panel.locator('.file-row').filter({ hasText: '当前 PDF 预览' }).getByRole('button').click();
    await panel.locator('#status').filter({ hasText: '已保存 PDF' }).waitFor();
    check('exports PDF.js document without reconstructing its URL', true);
    await panel.locator('#export-pptx').click();
    await panel.locator('#status').filter({ hasText: '已保存 3 页PPTX' }).waitFor();
    check('exports the selected images as a three-slide PPTX', true);
    await panel.locator('#export-pdf').click();
    await panel.locator('#status').filter({ hasText: '已保存 3 页PDF' }).waitFor();
    check('exports the selected images as a three-page PDF', true);
    await course.evaluate(() => { const img = new Image(); img.width=960;img.height=540;img.src='page4.jpg';document.body.append(img); });
    await course.waitForFunction(()=>[...document.images].every(img=>img.complete));
    await panel.locator('#scan').click();
    await panel.locator('#status').filter({ hasText: '检测完成' }).waitFor();
    check('repeat scanning appends new pages and does not duplicate existing ones', await panel.locator('.page').count() === 4);
    check('edge page reorder buttons remain correctly disabled after jobs', await panel.locator('.page').first().getByRole('button',{name:'←',exact:true}).isDisabled());
    await panel.locator('.file-row').filter({ hasText: '慢速入口' }).getByRole('button').click();
    await panel.waitForFunction(()=>!document.getElementById('job').hidden);
    await panel.locator('#cancel').click();
    await panel.locator('#status').filter({ hasText: '已取消' }).waitFor();
    check('download can be cancelled while waiting for server', true);
    await course.evaluate(() => { const img = new Image(); img.width=960;img.height=540;img.src='broken.jpg';document.body.append(img); });
    await panel.locator('#scan').click();
    await panel.locator('#status').filter({ hasText: '检测完成' }).waitFor();
    await panel.locator('#export-pptx').click();
    await panel.locator('#status').filter({ hasText: '已停止导出，避免遗漏页面' }).waitFor();
    check('missing preview image stops export instead of silently dropping a page', saved.length === 4);
    await course.frames().find(frame=>frame.url().endsWith('/pdfviewer')).evaluate(()=>{
      window.PDFViewerApplication.pdfDocument.getData=()=>new Promise(()=>{});
    });
    await panel.locator('.file-row').filter({ hasText: '当前 PDF 预览' }).getByRole('button').click();
    await panel.waitForFunction(()=>!document.getElementById('job').hidden);
    await panel.locator('#cancel').click();
    await panel.locator('#status').filter({ hasText: '已取消' }).waitFor();
    check('a stalled PDF.js request can also be cancelled', true);
    const outputs = await Promise.all(saved);
    fs.writeFileSync(path.join(artifact,'browser-verification.json'), JSON.stringify({scope:'isolated fixtures, not the real authenticated university lesson',results,outputs},null,2));
    console.log('Verified',results.length,'browser checks');
  } finally { await context.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
