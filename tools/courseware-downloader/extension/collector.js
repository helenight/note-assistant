/* These functions execute in the selected course page. Keep them self-contained. */
function inspectCoursePage() {
  const base = document.baseURI;
  const candidates = [];
  const previews = [];
  const seen = new Set();
  const pageKey = location.href;
  const title = document.title || '课程课件';
  const cleanUrl = (raw) => {
    if (!raw || typeof raw !== 'string') return null;
    try {
      const url = new URL(raw.replace(/&amp;/g, '&').replace(/\\\//g, '/'), base);
      return ['http:', 'https:', 'blob:'].includes(url.protocol) || url.href.startsWith('data:image/') ? url.href : null;
    } catch { return null; }
  };
  const addFile = (raw, label, kind = 'file') => {
    const url = cleanUrl(raw);
    if (!url || url.startsWith('data:') || seen.has('file:' + url)) return;
    seen.add('file:' + url);
    candidates.push({ url, label: (label || '课件文件').trim().slice(0, 160), kind, frame: pageKey });
  };
  const addImage = (raw, width, height, label, order) => {
    const url = cleanUrl(raw);
    if (!url || seen.has('image:' + url) || width < 300 || height < 150) return;
    seen.add('image:' + url);
    previews.push({ url, width, height, label: label || '预览页面', order: order ?? previews.length, frame: pageKey });
  };
  const unwrapViewer = (raw, label) => {
    const url = cleanUrl(raw);
    if (!url) return;
    if (/\.(pptx?|pdf)(?:$|[?#])/i.test(url) || /(?:download|attachment)\b/i.test(new URL(url).pathname)) {
      addFile(url, label);
    }
    try {
      const parsed = new URL(url);
      for (const key of ['file', 'url', 'src', 'document', 'doc', 'pdf', 'downloadUrl', 'fileUrl']) {
        const value = parsed.searchParams.get(key);
        if (value && /\.(pptx?|pdf)(?:$|[?#])|^blob:/i.test(value)) {
          addFile(new URL(value, parsed).href, label + '（预览源文件）');
        }
      }
    } catch { /* Ignore malformed viewer URLs. */ }
  };
  for (const el of document.querySelectorAll('a[href],iframe[src],embed[src],object[data]')) {
    const raw = el.getAttribute('href') || el.getAttribute('src') || el.getAttribute('data');
    const label = el.textContent.trim() || el.getAttribute('title') || title;
    if (el.tagName === 'A' && /下载|download|原文件|原始文件/i.test(label + ' ' + (el.getAttribute('download') || ''))) {
      addFile(raw, label);
    }
    unwrapViewer(raw, label);
  }
  for (const el of document.querySelectorAll('[data-file],[data-url],[data-src],[data-download-url]')) {
    for (const attr of ['data-file', 'data-url', 'data-src', 'data-download-url']) unwrapViewer(el.getAttribute(attr), title);
  }
  for (const [index, img] of [...document.images].entries()) {
    const width = img.naturalWidth || Number(img.getAttribute('width')) || img.width;
    const height = img.naturalHeight || Number(img.getAttribute('height')) || img.height;
    addImage(img.currentSrc || img.src || img.dataset.src, width, height, img.alt || `预览 ${index + 1}`, index);
    if (img.dataset.src && img.dataset.src !== img.src) addImage(img.dataset.src, width, height, img.alt, index);
  }
  for (const [index, canvas] of [...document.querySelectorAll('canvas')].entries()) {
    if (canvas.width < 300 || canvas.height < 150) continue;
    try { addImage(canvas.toDataURL('image/png'), canvas.width, canvas.height, `画布预览 ${index + 1}`); }
    catch { /* A tainted canvas cannot be exported. Report the count, never bypass it. */ }
  }
  for (const el of document.querySelectorAll('svg')) {
    const rect = el.getBoundingClientRect();
    if (rect.width < 300 || rect.height < 150) continue;
    const clone = el.cloneNode(true);
    for (const unsafe of clone.querySelectorAll('script,foreignObject')) unsafe.remove();
    for (const child of [clone, ...clone.querySelectorAll('*')]) {
      for (const attr of [...child.attributes]) {
        if (/^on/i.test(attr.name) || (/href$/i.test(attr.name) && !attr.value.startsWith('#'))) child.removeAttribute(attr.name);
      }
    }
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    clone.setAttribute('width', String(Math.ceil(rect.width)));
    clone.setAttribute('height', String(Math.ceil(rect.height)));
    addImage('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(clone)), rect.width, rect.height, '矢量预览');
  }
  // Read only URLs explicitly present in page scripts; never invent an endpoint or page number.
  for (const script of document.scripts) {
    if (script.src || script.textContent.length > 2_000_000) continue;
    for (const match of script.textContent.matchAll(/["']([^"'\n]{1,1800}\.(?:pptx?|pdf)(?:\?[^"'\n]*)?)["']/gi)) {
      addFile(match[1], title + '（页面提供的文件地址）');
    }
    for (const match of script.textContent.matchAll(/["']([^"'\n]{1,1800}\.(?:jpe?g|png|webp)(?:\?[^"'\n]*)?)["']/gi)) {
      if (/page|slide|preview|\/\d+\./i.test(match[1])) {
        const url = cleanUrl(match[1]);
        if (url && !seen.has('image:' + url)) {
          seen.add('image:' + url);
          previews.push({ url, width: null, height: null, label: '页面列出的预览', order: previews.length, frame: pageKey });
        }
      }
    }
  }
  for (const entry of performance.getEntriesByType('resource')) {
    if (/\.(pptx?|pdf)(?:$|[?#])/i.test(entry.name)) addFile(entry.name, title + '（已加载的文件）');
  }
  const pdfViewer = window.PDFViewerApplication;
  const pdfJs = Boolean(pdfViewer?.pdfDocument?.getData);
  if (pdfJs) candidates.unshift({ url: pageKey, label: title + '（当前 PDF 预览）', kind: 'pdfjs', frame: pageKey });
  if (/\/download_preview\.jsp$/i.test(location.pathname)) addFile(pageKey, '检查当前网页是否直接提供文件', 'page');
  const text = (document.body?.innerText || '').slice(0, 4000);
  const blocked = /您无权下载|无权访问|没有.*权限|请先登录|登录已过期|登录失效/.test(text);
  return {
    title, frame: pageKey, candidates, previews, pdfJs,
    blocked, message: blocked ? '网页提示尚未登录、登录已失效，或当前账号没有下载权限。请回到课件页确认能正常查看。' : '',
    canvasBlocked: [...document.querySelectorAll('canvas')].filter(c => c.width >= 300 && c.height >= 150).length > previews.filter(p => p.url.startsWith('data:image/png')).length,
  };
}

async function prepareCourseFile({ url, job, kind, maxBytes = 157286400 }) {
  const registry = window.__coursewareDownloadJobs ||= {};
  const controller = new AbortController();
  const state = registry[job] = { received: 0, total: 0, phase: '连接服务器', controller };
  let timeout;
  try {
    timeout = setTimeout(() => controller.abort('timeout'), 90000);
    let data, type = '';
    if (kind === 'pdfjs') {
      if (!window.PDFViewerApplication?.pdfDocument?.getData) throw new Error('PDF 预览尚未加载，请回到课件页等待加载完成。');
      data = await Promise.race([
        window.PDFViewerApplication.pdfDocument.getData(),
        new Promise((_, reject) => controller.signal.addEventListener('abort', () => reject(new Error('读取已停止')), { once: true })),
      ]);
      state.received = state.total = data.length;
    } else {
      const response = await fetch(url, { credentials: 'include', signal: controller.signal });
      if (!response.ok) throw new Error(response.status === 401 || response.status === 403 ? '当前账号未获准下载，请确认登录和课程权限。' : `服务器返回 ${response.status}，请稍后重试。`);
      state.total = Number(response.headers.get('content-length')) || 0;
      if (state.total > maxBytes) throw new Error('文件超过 150 MB，请使用平台的原生下载按钮。');
      const chunks = [];
      const reader = response.body.getReader();
      state.phase = '读取文件';
      while (true) {
        const item = await reader.read();
        if (item.done) break;
        state.received += item.value.length;
        if (state.received > maxBytes) { await reader.cancel(); throw new Error('文件超过 150 MB，请使用平台的原生下载按钮。'); }
        chunks.push(item.value);
      }
      data = new Uint8Array(state.received);
      let offset = 0;
      for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.length; }
    }
    state.phase = '检查文件格式';
    if (controller.signal.aborted) throw new Error('已取消下载');
    if (data.length > maxBytes) throw new Error('文件超过 150 MB，请使用平台的原生下载按钮。');
    const prefix = new TextDecoder().decode(data.subarray(0, 8192));
    const zipNames = new TextDecoder().decode(data.subarray(Math.max(0, data.length - 2_000_000)));
    if (prefix.startsWith('%PDF-')) type = 'pdf';
    else if (data[0] === 0x50 && data[1] === 0x4b && /ppt\/presentation\.xml/.test(zipNames)) type = 'pptx';
    else if ([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].every((v, i) => data[i] === v)) {
      const pattern = new TextEncoder().encode('PowerPoint Document'.split('').join('\0') + '\0');
      let found = false;
      outer: for (let i = 0; i <= data.length - pattern.length; i++) {
        if (data[i] !== pattern[0]) continue;
        for (let j = 1; j < pattern.length; j++) if (data[i + j] !== pattern[j]) continue outer;
        found = true; break;
      }
      if (found) type = 'ppt';
    }
    if (!type) {
      if (/您无权下载|无权访问|请先登录|登录|login|sign.in/i.test(prefix)) throw new Error('返回的是登录或权限提示页面，未保存为课件。请回到课件页登录并确认权限。');
      if (/<!doctype|<html|<body/i.test(prefix)) throw new Error('该入口返回预览网页，未提供原文件。请选择另一个文件入口，或使用预览导出。');
      throw new Error('这个入口没有返回有效的 PPT、PPTX 或 PDF 文件。');
    }
    const mime = { pdf: 'application/pdf', ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' }[type];
    const blob = URL.createObjectURL(new Blob([data], { type: mime }));
    state.phase = '文件已准备';
    state.blob = blob;
    return { ok: true, blob, type, size: data.length };
  } catch (error) {
    state.phase = '已停止';
    const cancelled = controller.signal.aborted;
    return { ok: false, error: cancelled ? (controller.signal.reason === 'timeout' ? '读取超过 90 秒，请检查网络后重试。' : '已取消下载。') : String(error.message || error) };
  } finally { clearTimeout(timeout); }
}

function courseFileProgress(job) {
  const state = window.__coursewareDownloadJobs?.[job];
  return state ? { received: state.received, total: state.total, phase: state.phase } : null;
}

function releaseCourseFile({ job, cancel = false }) {
  const state = window.__coursewareDownloadJobs?.[job];
  if (!state) return;
  if (cancel) { state.controller.abort('cancel'); return; }
  if (state.blob) URL.revokeObjectURL(state.blob);
  delete window.__coursewareDownloadJobs[job];
}

async function readPreviewImage({ url, job }) {
  const controller = new AbortController();
  const registry = window.__coursewareDownloadJobs ||= {};
  if (job) registry[job] = { controller, received: 0, total: 0, phase: '读取预览' };
  try {
    const timeout = setTimeout(() => controller.abort(), 30000);
    try {
      const response = await fetch(url, { credentials: 'include', signal: controller.signal });
      if (!response.ok) throw new Error(`预览图片返回 ${response.status}`);
      if (Number(response.headers.get('content-length')) > 15_728_640) throw new Error('单页图片超过 15 MB');
      const chunks = []; let size = 0;
      const reader = response.body.getReader();
      while (true) {
        const item = await reader.read();
        if (item.done) break;
        size += item.value.length;
        if (size > 15_728_640) { await reader.cancel(); throw new Error('单页图片超过 15 MB'); }
        chunks.push(item.value);
      }
      const blob = new Blob(chunks, { type: response.headers.get('content-type') || '' });
      if (blob.size > 15_728_640) throw new Error('单页图片超过 15 MB');
      if (blob.type && !/^image\//i.test(blob.type)) throw new Error('预览入口返回的内容不是图片');
      const data = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error('图片读取失败'));
        reader.readAsDataURL(blob);
      });
      return { ok: true, data };
    } finally { clearTimeout(timeout); }
  } catch (error) { return { ok: false, error: controller.signal.aborted ? '读取已取消或超时，请重试。' : String(error.message || error) }; }
}

if (typeof module !== 'undefined') module.exports = { inspectCoursePage, prepareCourseFile, courseFileProgress, releaseCourseFile, readPreviewImage };
