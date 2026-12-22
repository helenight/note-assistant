// Apply point-level textbook labels to the re-imported lecture transcripts.
const fs = require('node:fs');
const path = require('node:path');
const { _electron: electron } = require('playwright');
const root = path.resolve(__dirname, '..');
const reportPath = path.join(root, 'reimport-v1.1.0', 'regroup-report.json');
const library = process.env.NOTE_ASSISTANT_REIMPORT_DIR || path.join(process.env.APPDATA, '学习笔记助手', 'library');
const exe = process.env.NOTE_ASSISTANT_TEST_EXE || path.join(process.env.LOCALAPPDATA, 'Programs', 'course-note-assistant', '学习笔记助手.exe');
const env = { ...process.env, NOTE_ASSISTANT_TEST_MODE: '1', NOTE_ASSISTANT_DATA_DIR: library };
delete env.ELECTRON_RUN_AS_NODE;
delete env.NOTE_ASSISTANT_PYTHON;
const report = { library, lessons: [], errors: [] };
let app, page;
const request = (method, params = {}) => page.evaluate(({ method, params }) => window.noteAssistant.request(method, params), { method, params });
async function main() {
  app = await electron.launch({ executablePath: exe, args: [], env, timeout: 60000 });
  page = await require('../tests/electron-window.cjs')(app);
  page.setDefaultTimeout(0);
  await page.getByRole('button', { name: '设置', exact: true }).waitFor();
  const overview = await request('overview');
  for (const course of overview.courses) {
    for (const lesson of course.lessons) {
      const data = await request('lesson.get', { lessonId: lesson.id });
      const item = { course: course.name, title: lesson.title, materials: [] };
      for (const material of data.materials.filter(m => m.kind === 'audio' && m.segments.some(s => s.text.trim()))) {
        try {
          const result = await request('review.group_sections', { materialId: material.id });
          const sections = await request('lesson.get', { lessonId: lesson.id });
          const current = sections.materials.find(m => m.id === material.id);
          item.materials.push({ name: material.name, units: result.units, source: result.source, titles: (result.titles || []).slice(0, 6), reviewed: current.segments.filter(s => s.reviewed).length, segments: current.segments.length });
        } catch (error) { item.materials.push({ name: material.name, error: error.message }); report.errors.push({ lesson: lesson.title, material: material.name, error: error.message }); }
      }
      report.lessons.push(item);
    }
  }
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log('REGROUP_DONE ' + reportPath);
  console.log(JSON.stringify(report, null, 2));
}
main().catch(error => { report.errors.push({ fatal: error.stack || String(error) }); fs.writeFileSync(reportPath, JSON.stringify(report, null, 2)); console.error(error.stack || error); process.exitCode = 1; }).finally(async () => { if (app) { await app.evaluate(({ BrowserWindow, app }) => { for (const w of BrowserWindow.getAllWindows()) w.destroy(); app.quit(); }).catch(() => {}); await app.close().catch(() => {}); } });
