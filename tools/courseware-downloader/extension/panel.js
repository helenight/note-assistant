'use strict';
const $ = id => document.getElementById(id);
const query = new URLSearchParams(location.search);
let targetTab = Number(query.get('tab')) || null;
let frames = [], files = [], pages = [], busy = false, cancelled = false;
let activeJob = null;
const MAX_BYTES = 157286400;
const prettyBytes = size => size < 1048576 ? (size / 1024).toFixed(0) + ' KB' : (size / 1048576).toFixed(1) + ' MB';
const safeTitle = () => ($('course-title').textContent || '课程课件').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/\.(pptx?|pdf)$/i, '').slice(0, 110).trim() || '课程课件';
const status = (text, kind = '') => { $('status').textContent = text; $('status').className = kind; };
function startJob(label) {
  busy = true; cancelled = false; $('job').hidden = false; $('job-label').textContent = label;
  $('job-detail').textContent = ''; $('progress').value = 0;
  for (const btn of document.querySelectorAll('button')) btn.disabled = btn.id !== 'cancel';
  for (const input of document.querySelectorAll('input[type=checkbox]')) input.disabled = true;
}
function finishJob() {
  busy = false; activeJob = null; $('job').hidden = true;
  for (const btn of document.querySelectorAll('button')) btn.disabled = false;
  render();
}
async function inFrame(frameId, func, args = []) {
  const results = await chrome.scripting.executeScript({ target: { tabId: targetTab, frameIds: [frameId] }, world: 'MAIN', func, args });
  if (!results.length) throw new Error('课件页面已关闭或发生跳转，请重新打开课件后检测。');
  return results[0].result;
}
function sourceOrigin(url) { try { const u = new URL(url); return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : '浏览器中的预览'; } catch { return '网页中的文件'; } }
function syncSelections() {
  const count = pages.filter(p => p.selected).length;
  $('all-pages').checked = Boolean(pages.length) && count === pages.length;
  $('all-pages').indeterminate = count > 0 && count < pages.length;
  $('all-pages').disabled = busy || !pages.length;
  $('export-pdf').disabled = $('export-pptx').disabled = busy || !count;
  $('page-count').textContent = `${pages.length} 页 · 已选 ${count} 页`;
}
function render() {
  $('files').replaceChildren();
  $('file-count').textContent = `${files.length} 个入口`;
  if (!files.length) { const text = document.createElement('p'); text.className = 'empty'; text.textContent = '当前页面没有提供可检测的文件入口。'; $('files').append(text); }
  for (const file of files) {
    const row = document.createElement('div'); row.className = 'file-row';
    const icon = document.createElement('div'); icon.className = 'file-icon'; icon.textContent = file.kind === 'pdfjs' ? 'PDF' : '文件';
    const info = document.createElement('div'); info.className = 'file-info';
    const title = document.createElement('strong'); title.textContent = file.label;
    const hint = document.createElement('small'); hint.textContent = file.kind === 'page' ? '网页入口 · 下载前检查实际格式' : sourceOrigin(file.url);
    info.append(title, hint);
    const btn = document.createElement('button'); btn.className = 'secondary'; btn.textContent = file.kind === 'pdfjs' ? '保存 PDF 预览' : '检测并下载'; btn.disabled = busy;
    btn.onclick = () => downloadFile(file);
    row.append(icon, info, btn); $('files').append(row);
  }
  $('pages').replaceChildren();
  pages.forEach((page, index) => {
    const item = document.createElement('div'); item.className = 'page';
    const img = document.createElement('img'); img.src = page.url; img.loading = 'lazy'; img.referrerPolicy = 'no-referrer'; img.alt = `预览第 ${index + 1} 页`;
    img.onerror = () => { img.alt = '缩略图无法显示，导出时将尝试从课件页读取'; };
    const label = document.createElement('label');
    const input = document.createElement('input'); input.type = 'checkbox'; input.checked = page.selected; input.disabled = busy;
    input.onchange = () => { page.selected = input.checked; syncSelections(); };
    label.append(input, document.createTextNode(`第 ${index + 1} 页`));
    const move = document.createElement('span'); move.className = 'move';
    for (const [symbol, step] of [['←', -1], ['→', 1]]) {
      const btn = document.createElement('button'); btn.textContent = symbol; btn.title = step < 0 ? '向前调整顺序' : '向后调整顺序'; btn.disabled = busy || index + step < 0 || index + step >= pages.length;
      btn.onclick = event => { event.preventDefault(); if (busy || index + step < 0 || index + step >= pages.length) return; [pages[index], pages[index + step]] = [pages[index + step], pages[index]]; render(); };
      move.append(btn);
    }
    label.append(move); item.append(img, label); $('pages').append(item);
  });
  $('preview-hint').textContent = pages.length ? '以下是已加载或页面明确列出的预览。请检查页数和顺序；尚未加载的页面，回到课件翻页后重新检测即可追加。' : '尚未发现可读取的预览图片。可以等待课件加载、滚动或翻页后重新检测。';
  syncSelections();
}
async function scan() {
  if (busy) return;
  if (!targetTab) { status('请打开已登录的课件页面，点击浏览器工具栏中的“课件下载器”。也可以使用上方按钮打开本次课件。', 'error'); return; }
  startJob('检测课件');
  try {
    const tab = await chrome.tabs.get(targetTab);
    if (new URL(tab.url).hostname !== 'jx.cau.edu.cn') throw new Error('请选择 jx.cau.edu.cn 上的课件页面，再点击扩展按钮。');
    $('course-url').value = tab.url;
    const results = await chrome.scripting.executeScript({ target: { tabId: targetTab, allFrames: true }, world: 'MAIN', func: inspectCoursePage });
    frames = results.filter(r => r.result).map(r => ({ ...r.result, frameId: r.frameId }));
    const top = frames.find(f => f.frameId === 0) || frames[0];
    if (!top) throw new Error('尚未读取到课件页面，请加载完成后重试。');
    $('course-title').textContent = top.title === '错误！' ? '当前课件页未获准访问' : top.title;
    files = [];
    for (const frame of frames) {
      for (const item of frame.candidates) {
        if (!files.some(f => f.url === item.url && f.kind === item.kind)) files.push({ ...item, frameId: frame.frameId });
      }
      for (const page of frame.previews) {
        if (!pages.some(p => p.url === page.url) && pages.length < 300) pages.push({ ...page, frameId: frame.frameId, selected: true });
      }
    }
    // Keep the exact DOM/collection order. Users can move pages when a viewer exposes a different order.
    render();
    if (top.blocked) status(top.message, 'error');
    else status(`检测完成：${files.length} 个文件入口、${pages.length} 张已收集预览。原文件能否下载，将以服务器实际返回的内容为准。`);
  } catch (error) { status(String(error.message || error), 'error'); }
  finally { finishJob(); }
}
async function saveBlob(url, filename) {
  const id = await chrome.downloads.download({ url, filename, saveAs: true, conflictAction: 'uniquify' });
  while (true) {
    const [item] = await chrome.downloads.search({ id });
    if (!item) throw new Error('无法取得下载状态，请查看浏览器下载列表。');
    if (cancelled && item.state === 'in_progress') { await chrome.downloads.cancel(id); throw new Error('已取消下载。'); }
    if (item.state === 'complete') return item;
    if (item.state === 'interrupted') throw new Error(item.error === 'USER_CANCELED' ? '已取消保存。' : `下载中断（${item.error || '网络或文件保存错误'}），请重试。`);
    $('job-detail').textContent = item.totalBytes > 0 ? `${prettyBytes(item.bytesReceived)} / ${prettyBytes(item.totalBytes)}` : prettyBytes(item.bytesReceived);
    if (item.totalBytes > 0) $('progress').value = 95 + Math.min(5, 5 * item.bytesReceived / item.totalBytes);
    await new Promise(resolve => setTimeout(resolve, 400));
  }
}
async function downloadFile(file) {
  if (busy) return;
  startJob('准备下载课件');
  const job = crypto.randomUUID(); activeJob = { frameId: file.frameId, job };
  let polling = false;
  const interval = setInterval(async () => {
    if (polling) return; polling = true;
    try {
      const p = await inFrame(file.frameId, courseFileProgress, [job]);
      if (p) {
        $('job-label').textContent = p.phase;
        $('job-detail').textContent = p.total ? `${prettyBytes(p.received)} / ${prettyBytes(p.total)}` : (p.received ? `已读取 ${prettyBytes(p.received)}` : '等待服务器响应');
        if (p.total) $('progress').value = Math.min(90, 90 * p.received / p.total); else $('progress').removeAttribute('value');
      }
    } catch { /* The awaited download reports a navigation failure. */ }
    finally { polling = false; }
  }, 450);
  try {
    const result = await inFrame(file.frameId, prepareCourseFile, [{ url: file.url, kind: file.kind, job, maxBytes: MAX_BYTES }]);
    clearInterval(interval);
    if (!result?.ok) throw new Error(result?.error || '课件读取失败。');
    if (cancelled) throw new Error('已取消下载。');
    $('progress').value = 95; $('job-label').textContent = '保存到电脑';
    const saved = await saveBlob(result.blob, `${safeTitle()}${file.kind === 'pdfjs' ? '_PDF预览' : ''}.${result.type}`);
    status(`已保存 ${result.type.toUpperCase()}（${prettyBytes(result.size)}）：${saved.filename.split(/[\\/]/).pop()}`, 'success');
  } catch (error) { status(String(error.message || error), 'error'); }
  finally { clearInterval(interval); try { await inFrame(file.frameId, releaseCourseFile, [{ job }]); } catch {} finishJob(); }
}
async function imageToJpeg(data) {
  const image = new Image();
  image.src = data;
  await image.decode();
  if (image.naturalWidth < 300 || image.naturalHeight < 150) throw new Error('预览尺寸太小，可能是界面图标。请取消选择这一页。');
  const scale = Math.min(1, 2560 / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement('canvas'); canvas.width = Math.round(image.naturalWidth * scale); canvas.height = Math.round(image.naturalHeight * scale);
  const ctx = canvas.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height); ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', .94));
  if (!blob) throw new Error('预览图片无法编码。');
  return { width: canvas.width, height: canvas.height, jpeg: new Uint8Array(await blob.arrayBuffer()) };
}
async function exportPreview(type) {
  if (busy) return;
  const selected = pages.filter(p => p.selected);
  if (!selected.length) return;
  startJob(`读取 ${selected.length} 页预览`);
  let blobUrl;
  try {
    const images = []; let total = 0;
    for (let i = 0; i < selected.length; i++) {
      if (cancelled) throw new Error('已取消导出。');
      const page = selected[i];
      $('job-detail').textContent = `${i + 1} / ${selected.length} 页`;
      $('progress').value = Math.round(i / selected.length * 85);
      let data = page.url;
      if (!page.url.startsWith('data:image/')) {
        const job = crypto.randomUUID(); activeJob = { frameId: page.frameId, job };
        let result;
        try { result = await inFrame(page.frameId, readPreviewImage, [{ url: page.url, job }]); }
        finally { try { await inFrame(page.frameId, releaseCourseFile, [{ job }]); } catch {} activeJob = null; }
        if (!result?.ok) throw new Error(`第 ${pages.indexOf(page) + 1} 页无法读取：${result?.error || '页面已跳转'}。已停止导出，避免遗漏页面。`);
        data = result.data;
      }
      const img = await imageToJpeg(data);
      total += img.jpeg.length;
      if (total > MAX_BYTES) throw new Error('本次预览超过 150 MB，请分批选择页面导出。');
      images.push(img);
    }
    if (cancelled) throw new Error('已取消导出。');
    $('job-label').textContent = '生成文件'; $('progress').value = 90;
    await new Promise(resolve => setTimeout(resolve, 20));
    const data = CourseFormats[type](images, safeTitle());
    blobUrl = URL.createObjectURL(new Blob([data], { type: type === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.presentationml.presentation' }));
    $('job-label').textContent = '保存到电脑'; $('progress').value = 95;
    await saveBlob(blobUrl, `${safeTitle()}_预览图片版.${type}`);
    status(`已保存 ${selected.length} 页${type.toUpperCase()}预览图片版。此文件保留页面外观，文字和图表不是可编辑对象。`, 'success');
  } catch (error) { status(String(error.message || error), 'error'); }
  finally { if (blobUrl) URL.revokeObjectURL(blobUrl); finishJob(); }
}
$('scan').onclick = scan;
$('all-pages').onchange = () => { for (const page of pages) page.selected = $('all-pages').checked; render(); };
$('export-pdf').onclick = () => exportPreview('pdf');
$('export-pptx').onclick = () => exportPreview('pptx');
$('cancel').onclick = async () => {
  cancelled = true; $('cancel').disabled = true; $('job-detail').textContent = '正在取消…';
  if (activeJob) try { await inFrame(activeJob.frameId, releaseCourseFile, [{ job: activeJob.job, cancel: true }]); } catch {}
};
$('back-course').onclick = async () => { if (targetTab) try { const tab = await chrome.tabs.update(targetTab, { active: true }); await chrome.windows.update(tab.windowId, { focused: true }); } catch { status('课件页已关闭，请重新打开。', 'error'); } };
$('open-course').onclick = async () => {
  try {
    const url = new URL($('course-url').value);
    if (!/^https?:$/.test(url.protocol) || url.hostname !== 'jx.cau.edu.cn') throw new Error('请输入中国农业大学教学平台（jx.cau.edu.cn）的课件地址。');
    const tab = await chrome.tabs.create({ url: url.href });
    targetTab = tab.id; frames = []; files = []; pages = []; render();
    status('已打开课件。请在课件页完成登录并等待预览加载，然后回到这里点击“重新检测”。');
  } catch (error) { status(String(error.message || error), 'error'); }
};
render(); scan();
