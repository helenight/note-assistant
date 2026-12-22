// One-off clean re-import for 1.1.0.
// Launches the packaged app against a fresh library, recreates the real
// courses/lessons, imports source files, recognizes scanned pages, then runs
// the automatic transcription/proofread chain. It never generates notes.
const fs = require('node:fs');
const path = require('node:path');
const { _electron: electron } = require('playwright');

const root = path.resolve(__dirname, '..');
const manifestPath = path.join(root, 'reimport-v1.1.0', 'manifest.json');
const reportPath = path.join(root, 'reimport-v1.1.0', 'report.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const library = process.env.NOTE_ASSISTANT_REIMPORT_DIR || path.join(process.env.APPDATA, '学习笔记助手', 'library');
const exe = process.env.NOTE_ASSISTANT_TEST_EXE || path.join(process.env.LOCALAPPDATA, 'Programs', 'course-note-assistant', '学习笔记助手.exe');
const env = { ...process.env, NOTE_ASSISTANT_TEST_MODE: '1', NOTE_ASSISTANT_DATA_DIR: library };
delete env.ELECTRON_RUN_AS_NODE;
delete env.NOTE_ASSISTANT_PYTHON;

let app, page;
const report = { library, started: new Date().toISOString(), courses: [], errors: [] };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const request = (method, params = {}) => page.evaluate(({ method, params }) => window.noteAssistant.request(method, params), { method, params });

async function wait(fn, timeout = 120000, label = 'condition') {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await fn()) return;
    await sleep(1000);
  }
  throw new Error('Timed out waiting for ' + label);
}

async function waitJob(id, timeout = 3600000) {
  await wait(async () => {
    const job = await request('cloud.job', { id });
    return !['running', 'preparing'].includes(job.status);
  }, timeout, 'cloud job ' + id);
  return request('cloud.job', { id });
}

async function recognize(material) {
  const fresh = material;
  const needs = Number(fresh.pdfInfo?.needsRecognition || 0) + Number(fresh.visualInfo?.needsRecognition || 0);
  if (!needs && (fresh.segments || []).some(span => span.text.trim())) return { skipped: true };
  const quote = await page.evaluate(async ({ materialId }) => window.noteAssistant.prepareCloud({ action: 'image', materialId }), { materialId: fresh.id });
  await page.evaluate(async id => window.noteAssistant.startCloud(id), quote.id);
  const job = await waitJob(quote.id);
  if (job.status !== 'completed') throw new Error((job.error || '图片识别未完成') + '：' + fresh.name);
  await request('cloud.adopt', { id: quote.id });
  return { pages: quote.sourceCount || null, cost: job.cost };
}

async function main() {
  app = await electron.launch({ executablePath: exe, args: [], env, timeout: 60000 });
  page = await require('../tests/electron-window.cjs')(app);
  page.setDefaultTimeout(120000);
  await page.getByRole('button', { name: '设置', exact: true }).waitFor();
  for (const course of manifest.courses) {
    const created = await request('course.create', { name: course.name });
    const courseReport = { name: course.name, id: created.id, lessons: [] };
    for (const lesson of course.lessons) {
      const item = { title: lesson.title, chapter: lesson.chapter, files: [], recognition: [], error: null };
      try {
        const createdLesson = await request('lesson.create', { courseId: created.id, title: lesson.title, chapter: lesson.chapter });
        for (const file of lesson.files) {
          const result = await request('material.import', { lessonId: createdLesson.id, path: file.path });
          const material = result.materials.find(m => m.name === file.name && m.kind === file.kind);
          if (!material) throw new Error('导入结果中找不到 ' + file.name);
          item.files.push({ name: file.name, kind: file.kind, id: material.id });
        }
        let data = await request('lesson.get', { lessonId: createdLesson.id });
        for (const material of data.materials.filter(m => ['pdf', 'slides'].includes(m.kind))) {
          try {
            item.recognition.push({ name: material.name, ...(await recognize(material)) });
            data = await request('lesson.get', { lessonId: createdLesson.id });
          } catch (error) {
            item.recognition.push({ name: material.name, error: error.message });
          }
        }
        const audioIds = data.materials.filter(m => m.kind === 'audio').map(m => m.id);
        if (audioIds.length) {
          await page.evaluate(({ lessonId, materialIds }) => {
            window.__reimportPrep = window.__reimportPrep || {};
            window.__reimportPrep[lessonId] = window.noteAssistant.request('pipeline.auto_prep', { lessonId, materialIds });
          }, { lessonId: createdLesson.id, materialIds: audioIds });
          await wait(async () => {
            const materials = (await request('lesson.get', { lessonId: createdLesson.id })).materials;
            return materials.every(m => !['recognizing', 'proofreading', 'organizing'].includes(m.pipeline?.state || ''));
          }, 3600000, 'auto prep ' + lesson.title);
        }
        data = await request('lesson.get', { lessonId: createdLesson.id });
        item.materials = data.materials.map(m => ({
          name: m.name, kind: m.kind, role: m.materialRole?.role, state: m.pipeline?.state || null,
          segments: m.segments.length, reviewed: m.segments.filter(s => s.reviewed).length,
          unreviewed: m.segments.filter(s => !s.reviewed && s.text.trim()).length,
          error: m.error || m.pipeline?.error || null,
        }));
      } catch (error) {
        item.error = error.message;
        report.errors.push({ lesson: lesson.title, error: error.message });
      }
      courseReport.lessons.push(item);
      fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
      console.log(JSON.stringify({ course: course.name, lesson: lesson.title, error: item.error, materials: item.materials?.map(m => ({ name: m.name, state: m.state, reviewed: m.reviewed, unreviewed: m.unreviewed })) }, null, 2));
    }
    report.courses.push(courseReport);
  }
  report.finished = new Date().toISOString();
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log('REIMPORT_DONE ' + reportPath);
}

main().catch(error => {
  report.errors.push({ fatal: error.stack || String(error) });
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.error(error.stack || error);
  process.exitCode = 1;
}).finally(async () => {
  if (app) {
    await app.evaluate(({ BrowserWindow, app }) => { for (const w of BrowserWindow.getAllWindows()) w.destroy(); app.quit(); }).catch(() => {});
    await app.close().catch(() => {});
  }
});
