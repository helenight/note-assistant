// Generate notes for every re-imported lesson through the real quote/start path.
const fs = require('node:fs');
const path = require('node:path');
const { _electron: electron } = require('playwright');
const root = path.resolve(__dirname, '..');
const reportPath = path.join(root, 'reimport-v1.1.0', 'generate-report.json');
const library = process.env.NOTE_ASSISTANT_REIMPORT_DIR || path.join(process.env.APPDATA, '学习笔记助手', 'library');
const exe = process.env.NOTE_ASSISTANT_TEST_EXE || path.join(process.env.LOCALAPPDATA, 'Programs', 'course-note-assistant', '学习笔记助手.exe');
const env = { ...process.env, NOTE_ASSISTANT_TEST_MODE: '1', NOTE_ASSISTANT_DATA_DIR: library };
delete env.ELECTRON_RUN_AS_NODE;
delete env.NOTE_ASSISTANT_PYTHON;
const report = { library, started: new Date().toISOString(), lessons: [], errors: [] };
let app, page;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const request = (method, params = {}) => page.evaluate(({ method, params }) => window.noteAssistant.request(method, params), { method, params });
async function wait(fn, timeout = 3600000, label = 'condition') { const start = Date.now(); while (Date.now() - start < timeout) { if (await fn()) return; await sleep(2000); } throw new Error('Timed out: ' + label); }

async function main() {
  app = await electron.launch({ executablePath: exe, args: [], env, timeout: 60000 });
  page = await require('../tests/electron-window.cjs')(app);
  page.setDefaultTimeout(0);
  await page.getByRole('button', { name: '设置', exact: true }).waitFor();
  const overview = await request('overview');
  const lessons = overview.courses.flatMap(c => c.lessons.map(l => ({ course: c.name, ...l })));
  for (const lesson of lessons) {
    const item = { course: lesson.course, title: lesson.title, id: lesson.id, quote: null, job: null, blocks: 0, error: null };
    try {
      const before = await request('lesson.get', { lessonId: lesson.id });
      console.log('GENERATE ' + lesson.title + ' beforeBlocks=' + before.blocks.length);
      const quote = await page.evaluate(async lessonId => window.noteAssistant.prepareCloud({ action: 'notes', lessonId }), lesson.id);
      item.quote = { id: quote.id, reserved: quote.reserved, model: quote.model };
      console.log('QUOTE ' + lesson.title + ' reserved=' + quote.reserved);
      await page.evaluate(async id => window.noteAssistant.startCloud(id), quote.id);
      await wait(async () => { const job = await request('cloud.job', { id: quote.id }); return !['running', 'quoted', 'preparing'].includes(job.status); }, 3600000, lesson.title);
      const job = await request('cloud.job', { id: quote.id });
      item.job = { status: job.status, cost: job.cost, error: job.error };
      if (job.status !== 'completed') throw new Error(job.error || '笔记生成未完成');
      // The note workflow settles in the main process; wait for the saved blocks.
      await wait(async () => (await request('lesson.get', { lessonId: lesson.id })).blocks.length > 0, 600000, 'saved blocks ' + lesson.title);
      const after = await request('lesson.get', { lessonId: lesson.id });
      item.blocks = after.blocks.length;
      item.titles = after.blocks.map(b => b.title).slice(0, 40);
      console.log('DONE ' + lesson.title + ' blocks=' + after.blocks.length + ' cost=' + job.cost);
    } catch (error) {
      item.error = error.message;
      report.errors.push({ lesson: lesson.title, error: error.message });
      console.log('ERROR ' + lesson.title + ' ' + error.message);
    }
    report.lessons.push(item);
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  }
  report.finished = new Date().toISOString();
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log('GENERATE_DONE ' + reportPath);
}
main().catch(error => { report.errors.push({ fatal: error.stack || String(error) }); fs.writeFileSync(reportPath, JSON.stringify(report, null, 2)); console.error(error.stack || error); process.exitCode = 1; }).finally(async () => { if (app) { await app.evaluate(({ BrowserWindow, app }) => { for (const w of BrowserWindow.getAllWindows()) w.destroy(); app.quit(); }).catch(() => {}); await app.close().catch(() => {}); } });
