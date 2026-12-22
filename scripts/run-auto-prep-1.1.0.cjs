// Run the automatic transcription/proofread chain lesson by lesson and keep
// the app alive until every job has settled.
const fs = require('node:fs');
const path = require('node:path');
const { _electron: electron } = require('playwright');
const root = path.resolve(__dirname, '..');
const reportPath = path.join(root, 'reimport-v1.1.0', 'auto-prep-report.json');
const library = process.env.NOTE_ASSISTANT_REIMPORT_DIR || path.join(process.env.APPDATA, '学习笔记助手', 'library');
const exe = process.env.NOTE_ASSISTANT_TEST_EXE || path.join(process.env.LOCALAPPDATA, 'Programs', 'course-note-assistant', '学习笔记助手.exe');
const env = { ...process.env, NOTE_ASSISTANT_TEST_MODE: '1', NOTE_ASSISTANT_DATA_DIR: library };
delete env.ELECTRON_RUN_AS_NODE;
delete env.NOTE_ASSISTANT_PYTHON;
const report = { library, started: new Date().toISOString(), lessons: [], errors: [] };
let app, page;
const request = (method, params = {}) => page.evaluate(({ method, params }) => window.noteAssistant.request(method, params), { method, params });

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
    const item = { course: lesson.course, title: lesson.title, id: lesson.id, before: null, after: null, error: null };
    try {
      const data = await request('lesson.get', { lessonId: lesson.id });
      item.before = data.materials.map(m => ({ name: m.name, kind: m.kind, role: m.materialRole?.role, segments: m.segments.length, state: m.pipeline?.state || null }));
      const audioIds = data.materials.filter(m => m.kind === 'audio').map(m => m.id);
      console.log('START ' + lesson.title + ' audio=' + audioIds.length);
      if (audioIds.length) await page.evaluate(async ({ lessonId, materialIds }) => {
        await window.noteAssistant.request('pipeline.auto_prep', { lessonId, materialIds });
      }, { lessonId: lesson.id, materialIds: audioIds });
      const after = await request('lesson.get', { lessonId: lesson.id });
      item.after = after.materials.map(m => ({ name: m.name, kind: m.kind, role: m.materialRole?.role, segments: m.segments.length, reviewed: m.segments.filter(s => s.reviewed).length, unreviewed: m.segments.filter(s => !s.reviewed && s.text.trim()).length, state: m.pipeline?.state || null, error: m.error || m.pipeline?.error || null }));
      console.log('DONE ' + lesson.title + ' ' + JSON.stringify(item.after.map(m => ({ name: m.name, kind: m.kind, segs: m.segments, unreviewed: m.unreviewed, state: m.state, error: m.error }))));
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
  console.log('AUTO_PREP_DONE ' + reportPath);
}
main().catch(error => { report.errors.push({ fatal: error.stack || String(error) }); fs.writeFileSync(reportPath, JSON.stringify(report, null, 2)); console.error(error.stack || error); process.exitCode = 1; }).finally(async () => { if (app) { await app.evaluate(({ BrowserWindow, app }) => { for (const w of BrowserWindow.getAllWindows()) w.destroy(); app.quit(); }).catch(() => {}); await app.close().catch(() => {}); } });
