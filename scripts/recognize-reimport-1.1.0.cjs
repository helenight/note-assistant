// Recognize scanned textbook/courseware pages in the clean re-import, then
// re-align existing lecture transcripts to the textbook sections.
const fs = require('node:fs');
const path = require('node:path');
const { _electron: electron } = require('playwright');
const root = path.resolve(__dirname, '..');
const reportPath = path.join(root, 'reimport-v1.1.0', 'recognize-report.json');
const library = process.env.NOTE_ASSISTANT_REIMPORT_DIR || path.join(process.env.APPDATA, '学习笔记助手', 'library');
const exe = process.env.NOTE_ASSISTANT_TEST_EXE || path.join(process.env.LOCALAPPDATA, 'Programs', 'course-note-assistant', '学习笔记助手.exe');
const env = { ...process.env, NOTE_ASSISTANT_TEST_MODE: '1', NOTE_ASSISTANT_DATA_DIR: library };
delete env.ELECTRON_RUN_AS_NODE;
delete env.NOTE_ASSISTANT_PYTHON;
const report = { library, started: new Date().toISOString(), lessons: [], errors: [] };
let app, page;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const request = (method, params = {}) => page.evaluate(({ method, params }) => window.noteAssistant.request(method, params), { method, params });
async function wait(fn, timeout = 3600000, label = 'condition') { const start = Date.now(); while (Date.now() - start < timeout) { if (await fn()) return; await sleep(1000); } throw new Error('Timed out: ' + label); }
async function waitJob(id) { await wait(async () => { const job = await request('cloud.job', { id }); return !['running', 'preparing'].includes(job.status); }, 3600000, 'cloud job'); return request('cloud.job', { id }); }

async function main() {
  app = await electron.launch({ executablePath: exe, args: [], env, timeout: 60000 });
  page = await require('../tests/electron-window.cjs')(app);
  page.setDefaultTimeout(0);
  await page.getByRole('button', { name: '设置', exact: true }).waitFor();
  const settings = await page.evaluate(() => window.noteAssistant.getSettings());
  if (!settings.hasKey) throw new Error('API key is not decryptable');
  const overview = await request('overview');
  const lessons = overview.courses.flatMap(c => c.lessons.map(l => ({ course: c.name, ...l })));
  for (const lesson of lessons) {
    const item = { course: lesson.course, title: lesson.title, id: lesson.id, recognized: [], regrouped: [], error: null };
    try {
      let data = await request('lesson.get', { lessonId: lesson.id });
      const documents = data.materials.filter(m => ['pdf', 'slides'].includes(m.kind));
      for (const material of documents) {
        const empty = (material.segments || []).filter(s => !String(s.text || '').trim()).length;
        const needs = Number(material.pdfInfo?.needsRecognition || 0) + Number(material.visualInfo?.needsRecognition || 0);
        if (!empty && !needs) { item.recognized.push({ name: material.name, skipped: true }); continue; }
        console.log('RECOGNIZE ' + lesson.title + ' / ' + material.name + ' empty=' + empty + ' needs=' + needs);
        try {
          const quote = await page.evaluate(async id => window.noteAssistant.prepareCloud({ action: 'image', materialId: id }), material.id);
          await page.evaluate(async id => window.noteAssistant.startCloud(id), quote.id);
          const job = await waitJob(quote.id);
          if (job.status !== 'completed') throw new Error(job.error || '识别未完成');
          await request('cloud.adopt', { id: quote.id });
          item.recognized.push({ name: material.name, pages: quote.sourceCount || null, cost: job.cost });
        } catch (error) {
          item.recognized.push({ name: material.name, error: error.message });
        }
        data = await request('lesson.get', { lessonId: lesson.id });
      }
      for (const material of data.materials.filter(m => m.kind === 'audio' && m.segments.some(s => s.text.trim()))) {
        try {
          const result = await request('review.group_sections', { materialId: material.id });
          item.regrouped.push({ name: material.name, units: result.units, source: result.source, titles: (result.titles || []).slice(0, 3) });
        } catch (error) { item.regrouped.push({ name: material.name, error: error.message }); }
      }
    } catch (error) { item.error = error.message; report.errors.push({ lesson: lesson.title, error: error.message }); }
    report.lessons.push(item); fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ lesson: lesson.title, recognized: item.recognized, regrouped: item.regrouped, error: item.error }, null, 2));
  }
  report.finished = new Date().toISOString(); fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log('RECOGNIZE_DONE ' + reportPath);
}
main().catch(error => { report.errors.push({ fatal: error.stack || String(error) }); fs.writeFileSync(reportPath, JSON.stringify(report, null, 2)); console.error(error.stack || error); process.exitCode = 1; }).finally(async () => { if (app) { await app.evaluate(({ BrowserWindow, app }) => { for (const w of BrowserWindow.getAllWindows()) w.destroy(); app.quit(); }).catch(() => {}); await app.close().catch(() => {}); } });
