// Resume the clean re-import after the Chromium key store was copied.
const fs = require('node:fs');
const path = require('node:path');
const { _electron: electron } = require('playwright');
const root = path.resolve(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'reimport-v1.1.0', 'manifest.json'), 'utf8'));
const reportPath = path.join(root, 'reimport-v1.1.0', 'resume-report.json');
const library = process.env.NOTE_ASSISTANT_REIMPORT_DIR || path.join(process.env.APPDATA, '学习笔记助手', 'library');
const exe = process.env.NOTE_ASSISTANT_TEST_EXE || path.join(process.env.LOCALAPPDATA, 'Programs', 'course-note-assistant', '学习笔记助手.exe');
const env = { ...process.env, NOTE_ASSISTANT_TEST_MODE: '1', NOTE_ASSISTANT_DATA_DIR: library };
delete env.ELECTRON_RUN_AS_NODE;
delete env.NOTE_ASSISTANT_PYTHON;
const report = { library, started: new Date().toISOString(), lessons: [], errors: [] };
const sleep = ms => new Promise(r => setTimeout(r, ms));
let app, page;
const request = (method, params = {}) => page.evaluate(({ method, params }) => window.noteAssistant.request(method, params), { method, params });
async function wait(fn, timeout = 3600000, label = 'condition') { const start = Date.now(); while (Date.now() - start < timeout) { if (await fn()) return; await sleep(1000); } throw new Error('Timed out: ' + label); }
async function main() {
  app = await electron.launch({ executablePath: exe, args: [], env, timeout: 60000 });
  page = await require('../tests/electron-window.cjs')(app);
  page.setDefaultTimeout(120000);
  await page.getByRole('button', { name: '设置', exact: true }).waitFor();
  const settings = await page.evaluate(() => window.noteAssistant.getSettings());
  console.log(JSON.stringify({ hasKey: settings.hasKey, version: settings.version, cloudAvailable: settings.cloudAvailable }));
  if (!settings.hasKey) throw new Error('API key is not decryptable');
  const overview = await request('overview');
  const lessons = overview.courses.flatMap(c => c.lessons.map(l => ({ course: c.name, ...l })));
  for (const lesson of lessons) {
    const item = { course: lesson.course, title: lesson.title, id: lesson.id, materials: [], error: null };
    try {
      let data = await request('lesson.get', { lessonId: lesson.id });
      const audioIds = data.materials.filter(m => m.kind === 'audio').map(m => m.id);
      if (audioIds.length) {
        await page.evaluate(({ lessonId, materialIds }) => { window.__resumePrep = window.noteAssistant.request('pipeline.auto_prep', { lessonId, materialIds }); }, { lessonId: lesson.id, materialIds: audioIds });
        await wait(async () => {
          const materials = (await request('lesson.get', { lessonId: lesson.id })).materials;
          return materials.every(m => !['recognizing', 'proofreading', 'organizing'].includes(m.pipeline?.state || ''));
        }, 3600000, 'auto prep ' + lesson.title);
      }
      data = await request('lesson.get', { lessonId: lesson.id });
      item.materials = data.materials.map(m => ({ name: m.name, kind: m.kind, role: m.materialRole?.role, state: m.pipeline?.state || null, segments: m.segments.length, reviewed: m.segments.filter(s => s.reviewed).length, unreviewed: m.segments.filter(s => !s.reviewed && s.text.trim()).length, error: m.error || m.pipeline?.error || null }));
    } catch (error) { item.error = error.message; report.errors.push({ lesson: lesson.title, error: error.message }); }
    report.lessons.push(item); fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ lesson: lesson.title, error: item.error, materials: item.materials.map(m => ({ name: m.name, role: m.role, state: m.state, segments: m.segments, unreviewed: m.unreviewed, error: m.error })) }, null, 2));
  }
  report.finished = new Date().toISOString(); fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log('RESUME_DONE ' + reportPath);
}
main().catch(error => { report.errors.push({ fatal: error.stack || String(error) }); fs.writeFileSync(reportPath, JSON.stringify(report, null, 2)); console.error(error.stack || error); process.exitCode = 1; }).finally(async () => { if (app) { await app.evaluate(({ BrowserWindow, app }) => { for (const w of BrowserWindow.getAllWindows()) w.destroy(); app.quit(); }).catch(() => {}); await app.close().catch(() => {}); } });
