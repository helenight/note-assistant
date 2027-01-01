const { app, BrowserWindow, ipcMain, dialog, shell, protocol, net, safeStorage, nativeImage } = require('electron');
const nodeModule=require('node:module');
const path=require('node:path');
try{const enable=nodeModule.enableCompileCache||require('node:v8').enableCompileCache;if(!enable)throw new Error('current Node does not expose compile cache');const cache=enable(path.join(app.getPath('userData'),'compile-cache'));console.log('compile-cache',cache.status||'enabled',cache.path||'');}catch(error){console.log('compile-cache failed',error.message);}
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');
const { DEFAULTS, configuration, createCloud } = require('./cloud.cjs');
const {createUpdates}=require('./updates.cjs');
const {createNoteWorkflow}=require('./note-workflow.cjs');
const {importMaterials,scheduleImports}=require('./material-import.cjs');
const {createAutoPrep}=require('./auto-prep.cjs');
const billing=require('./billing.cjs');
const math=require('./math.cjs');
const {audioResponse}=require('./audio-response.cjs');

protocol.registerSchemesAsPrivileged([{ scheme: 'study-asset', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);
app.setName('学习笔记助手');
const dataDirectory = path.resolve(process.env.NOTE_ASSISTANT_DATA_DIR || (app.isPackaged ? path.join(app.getPath('appData'), '学习笔记助手', 'library') : path.join(app.getAppPath(), '.local-data')));
fs.mkdirSync(dataDirectory, { recursive: true });
app.setPath('userData', dataDirectory);
if (process.env.NOTE_ASSISTANT_TEST_MODE !== '1') {
  if (!app.requestSingleInstanceLock()) app.quit();
  app.on('second-instance', () => {
    if (mainWindow) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.show(); mainWindow.focus(); }
  });
}
let mainWindow;
let pendingCard=cardIdFromArguments(process.argv);
function cardIdFromArguments(args){for(const arg of args){try{const url=new URL(arg);if(url.protocol==='note-assistant:'&&url.hostname==='card'&&/^\/[a-f0-9]{32}$/.test(url.pathname)&&!url.search&&!url.hash)return url.pathname.slice(1);}catch{}}return null;}
function receiveCard(args){const id=cardIdFromArguments(args);if(id){pendingCard=id;if(mainWindow&&!mainWindow.webContents.isLoading()){mainWindow.webContents.send('card:open',id);pendingCard=null;}}}
app.on('second-instance',(_event,args)=>receiveCard(args));
app.on('open-url',(_event,url)=>receiveCard([url]));
let worker;
let assistPilotDirectory;
const pending = new Map();
const exposedMethods = new Set(['overview', 'course.create', 'lesson.create', 'lesson.get', 'segment.save', 'segment.confirm', 'material.review', 'block.add', 'block.save', 'block.move', 'block.history', 'block.restore', 'settings.get', 'settings.save', 'cloud.budget', 'cloud.list', 'cloud.job', 'cloud.adopt', 'cloud.answer', 'cloud.reconcile']);
for(const method of ['cloud.bill_set','cloud.bill_clear','cloud.open_source'])exposedMethods.add(method);

for(const method of ['card.location','card.list','card.map','card.annotation_add','card.annotation_save','card.annotation_delete','card.link_add','card.link_remove'])exposedMethods.add(method);
exposedMethods.add('pipeline.notes_regenerate');
exposedMethods.add('pipeline.notes_generate');
exposedMethods.add('notes.request');
exposedMethods.add('cloud.quote_cancel');
exposedMethods.add('pipeline.notes_shadow');
exposedMethods.add('pipeline.asr_shadow');
exposedMethods.add('pipeline.transcript_cleanup');
exposedMethods.add('pipeline.normalize_material');
exposedMethods.add('material.role_set');
exposedMethods.add('material.local_ocr');
// Imports only accept paths chosen by the main-process file dialog. The worker
// still handles material.import for that dialog, but the renderer must not be
// able to ask it to read an arbitrary local path.
for(const method of ['note.figure_preview','note.figure_create','note.figure_layout','note.figure_audit'])exposedMethods.add(method);
for(const method of ['cardctx.get','cardctx.build','cardctx.save','cardctx.feedback'])exposedMethods.add(method);
exposedMethods.add('note.page_thumb');
exposedMethods.add('pipeline.auto_prep');
for(const name of ['preview','local','undo','history','comparison'])exposedMethods.add('review.assist_'+name);
for(const method of ['search.query','search.rebuild'])exposedMethods.add(method);
exposedMethods.add('export.lesson');
exposedMethods.add('export.map');
for(const method of ['pipeline.notes_retry','pipeline.notes_state','pipeline.list','proofread.list','proofread.decide','proofread.accept_review','review.audio_link','review.group_sections','review.segment_remove','review.segment_restore','review.removed','review.auto_decide','review.timing','review.split','trash.preview','trash.delete','trash.list','trash.restore','block.flag','versions.create','versions.list','versions.restore','study.list','study.save','library.backup'])exposedMethods.add(method);
for(const method of ['atomic.list','atomic.stats','atomic.generate','atomic.grade','atomic.page'])exposedMethods.add(method);
const updates=createUpdates({app,dialog,request,openInstaller:async filename=>{const error=await shell.openPath(filename);if(error)throw new Error('安装向导未能打开，请到文件夹中手动运行；资料备份已保存');},quit:()=>setTimeout(()=>{mainWindow?.destroy();app.quit();},250)});
async function readKey() {
  const filename=path.join(dataDirectory,'provider-key.enc');
  if(!fs.existsSync(filename))return null;
  try{return safeStorage.decryptString(await fs.promises.readFile(filename));}
  catch{throw new Error('密钥无法解密，请在当前 Windows 用户下重新填写');}
}
async function readBillingKey() {
  const filename=path.join(dataDirectory,'billing-key.enc');
  if(!fs.existsSync(filename))return null;
  try{return JSON.parse(safeStorage.decryptString(await fs.promises.readFile(filename)));}
  catch{throw new Error('账单密钥无法解密，请在当前 Windows 用户下重新填写');}
}
async function saveBillingKey(accessKeyId,accessKeySecret){
  if(!safeStorage.isEncryptionAvailable())throw new Error('本机加密保存尚不可用，账单密钥没有保存');
  const id=String(accessKeyId||'').trim(),secret=String(accessKeySecret||'').trim();
  if(!id||!secret)throw new Error('AccessKey ID 和 Secret 必须同时填写');
  if(id.length>200||secret.length>500||/\s/.test(id)||/\s/.test(secret))throw new Error('AccessKey 格式无效');
  const encrypted=safeStorage.encryptString(JSON.stringify({accessKeyId:id,accessKeySecret:secret}));
  const file=path.join(dataDirectory,'billing-key.enc');
  const temporary=file+'.tmp';
  await fs.promises.writeFile(temporary,encrypted);
  await fs.promises.rename(temporary,file);
}
function billingMonth(value){
  return /^\d{4}-\d{2}$/.test(String(value||''))?String(value):new Date(Date.now()+8*3600*1000).toISOString().slice(0,7);
}
const glossaryDirectory=path.join(dataDirectory,'glossaries');
// Textbook / courseware term tables live in the data directory so they survive
// app upgrades. They only feed free ASR hotwords.
async function glossaryTerms(courseName){
  const tables=[];
  let names=[];
  try{names=await fs.promises.readdir(glossaryDirectory);}catch{return tables;}
  for(const name of names){
    if(!name.endsWith('.json')||/[._-](?:before|backup|bak|old)(?:[._-]|$)/i.test(name))continue;
    if(courseName&&name.slice(0,-5)!==courseName)continue;
    try{
      const value=JSON.parse(await fs.promises.readFile(path.join(glossaryDirectory,name),'utf8'));
      if(value&&Array.isArray(value.terms))tables.push(value);
    }catch{}
  }
  return tables;
}
// Textbook chapters are attached per lesson; their bookmark outline tells the
// note framework which structure the course follows.
async function lessonOutline(lessonId){
  try{
    const directory=path.join(dataDirectory,'outlines');
    const map=JSON.parse(await fs.promises.readFile(path.join(directory,'lesson-map.json'),'utf8'));
    const wanted=String(map[lessonId]||'').replace(/\s+/g,' ');
    if(!wanted)return null;
    for(const name of await fs.promises.readdir(directory)){
      if(!name.endsWith('.json')||name==='lesson-map.json')continue;
      const book=JSON.parse(await fs.promises.readFile(path.join(directory,name),'utf8'));
      const chapter=(book.chapters||[]).find(item=>String(item.title).replace(/\s+/g,' ')===wanted);
      if(chapter)return {book:book.book,chapter};
    }
  }catch{}
  return null;
}
const cloud=createCloud({request,readKey,nativeImage,fetchImpl:(...args)=>fetch(...args),glossaryTerms,lessonOutline,cacheDirectory:dataDirectory});
const notes=createNoteWorkflow({request,cloud,readKey});
const autoPrep=createAutoPrep({request,cloud,readKey,onChanged:lessonId=>{if(mainWindow&&!mainWindow.isDestroyed())mainWindow.webContents.send('data:changed',{lessonId});}});

function needsReferenceRecognition(material,imageMode=null){
  if(imageMode===false)return false;
  const role=material.materialRole||{},use=role.use||{};
  const participates=role.role==='textbook'||role.contentAuthority==='textbook'||role.contentAuthority==='courseware'||role.displayRole==='courseware';
  if(!participates||!['pdf','slides','image'].includes(material.kind))return false;
  if(imageMode===null&&!use.terms&&!use.figures&&!use.tables)return false;
  const pending=Number(material.pdfInfo?.needsRecognition||0)+Number(material.visualInfo?.needsRecognition||0);
  if(imageMode===true)return pending>0;
  const hasText=(material.segments||[]).some(segment=>String(segment.text||'').trim());
  if(!hasText)return true;
  if(!use.figures&&!use.tables)return false;
  return pending>0;
}
function prepSelection(options={}){
  const raw=options&&typeof options.selection==='object'&&options.selection?options.selection:{};
  return {
    selected:id=>raw[id]?raw[id].selected!==false:true,
    image:id=>raw[id]&&typeof raw[id].image==='boolean'?raw[id].image:null,
  };
}
function referenceMaterial(material){
  const role=material.materialRole||{};
  return role.role==='textbook'||role.contentAuthority==='textbook'||role.contentAuthority==='courseware'||role.displayRole==='courseware';
}
async function previewPrep(lessonId,options={}){
  const data=await request('lesson.get',{lessonId});
  const selection=prepSelection(options);
  const selected=data.materials.filter(material=>selection.selected(material.id));
  if(!selected.some(m=>m.materialRole?.role==='lecture'))throw new Error('请至少选择一份课堂录音');
  const items=[],quotes=[];
  try{
    for(const material of selected){
      const role=material.materialRole||{};
      if(role.role==='lecture'&&material.kind==='audio'&&!material.segments?.some(segment=>String(segment.text||'').trim())){
        const quote=await cloud.prepare({action:'audio',materialId:material.id,estimateOnly:true});
        quotes.push(quote.id);items.push({quoteId:quote.id,materialId:material.id,name:material.name,action:'audio',reserved:quote.reserved,seconds:quote.seconds});
      }else if(needsReferenceRecognition(material,selection.image(material.id))){
        const quote=await cloud.prepare({action:'image',materialId:material.id});
        quotes.push(quote.id);items.push({quoteId:quote.id,materialId:material.id,name:material.name,action:'image',reserved:quote.reserved,pages:quote.sourceCount});
      }
    }
    return {lessonId,items,total:items.reduce((sum,item)=>sum+Number(item.reserved||0),0)};
  }finally{
    for(const id of quotes)await request('cloud.quote_cancel',{id}).catch(()=>{});
  }
}
async function startPrep(lessonId,options={}){
  const data=await request('lesson.get',{lessonId});
  const selection=prepSelection(options);
  const selected=data.materials.filter(material=>selection.selected(material.id));
  if(!selected.some(m=>m.materialRole?.role==='lecture'))throw new Error('请至少选择一份课堂录音');
  // Apply the image/text choice before the worker starts. autoPrep adopts each
  // completed recognition result automatically; no second "采用结果" click.
  for(const material of selected){
    const role=material.materialRole||{};
    if(!referenceMaterial(material)||!role.use)continue;
    const wanted=selection.image(material.id);
    if(typeof wanted!=='boolean')continue;
    const current=!!role.use.figures||!!role.use.tables;
    if(wanted===current)continue;
    await request('material.role_set',{materialId:material.id,role:role.choice||role.displayRole||'reference',use:{...role.use,figures:wanted,tables:wanted},scope:role.scope,primary:!!role.primary,note:role.note||'',expectedVersion:role.version||0});
  }
  const refreshed=await request('lesson.get',{lessonId});
  const materialIds=refreshed.materials.filter(m=>selection.selected(m.id)&&m.materialRole?.role==='lecture').map(m=>m.id);
  const referenceIds=refreshed.materials.filter(m=>selection.selected(m.id)&&referenceMaterial(m)).map(m=>m.id);
  const imageModes=Object.fromEntries(refreshed.materials.filter(m=>selection.selected(m.id)&&referenceMaterial(m)).map(m=>[m.id,selection.image(m.id)!==false]));
  void autoPrep.run({lessonId,materialIds,referenceIds,imageModes}).catch(()=>{});
  return {started:true,lessonId};
}

function startWorker() {
  let executable, args;
  if (app.isPackaged) {
    executable = path.join(process.resourcesPath, 'python', 'note-worker', 'note-worker.exe');
    args = ['--data-dir', dataDirectory];
  } else {
    const localPython = path.join(app.getAppPath(), '.venv', 'Scripts', 'python.exe');
    executable = process.env.NOTE_ASSISTANT_PYTHON || (fs.existsSync(localPython) ? localPython : 'python');
    args = [path.join(app.getAppPath(), 'worker', 'main.py'), '--data-dir', assistPilotDirectory || dataDirectory];
  }
  const child = spawn(executable, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, PYTHONUTF8: '1' } });
  worker = child;
  const lines = createInterface({ input: child.stdout });
  lines.on('line', (line) => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    const operation = pending.get(message.id);
    if (!operation) return;
    clearTimeout(operation.timer);
    pending.delete(message.id);
    message.ok ? operation.resolve(message.result) : operation.reject(new Error(message.error || '处理失败'));
  });
  const fail = () => {
    if (worker === child) worker = null;
    for (const operation of pending.values()) {
      clearTimeout(operation.timer);
      operation.reject(new Error('本机处理模块已停止，请重新操作；已保存的数据仍在本机'));
    }
    pending.clear();
  };
  child.on('error', fail);
  child.on('exit', fail);
  // Logs intentionally omit document text, file content and provider credentials.
  child.stderr.on('data', data => {if(process.env.NOTE_ASSISTANT_TEST_MODE==='1'&&process.env.NOTE_ASSISTANT_DEBUG_BOOT==='1')process.stderr.write(data);});
}

function request(method, params = {}) {
  if (!worker) startWorker();
  return new Promise((resolve, reject) => {
    const id = randomUUID();
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error('操作仍未返回，请等待处理完成后刷新；不要重复导入同一资料'));
    }, 180000);
    pending.set(id, { resolve, reject, timer });
    worker.stdin.write(JSON.stringify({ id, method, params }) + '\n', (error) => {
      if (error) {
        clearTimeout(timer);
        pending.delete(id);
        reject(new Error('无法连接本机处理模块，请重试'));
      }
    });
  });
}

function trusted(event) {
  if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) throw new Error('操作来源无效');
}

async function exportFile(scope, id, format) {
  if (!['markdown', 'pdf', 'docx', 'freemind'].includes(format)) throw new Error('导出格式无效');
  if (scope !== 'lesson' && scope !== 'course') throw new Error('导出范围无效');
  if ((format === 'freemind') !== (scope === 'course')) throw new Error('导出范围与格式不匹配');
  const exported = format === 'freemind'
    ? await request('export.map', { courseId: id })
    : await request('export.lesson', { lessonId: id, format: format === 'markdown' ? 'markdown' : 'html' });
  const extension = { markdown: 'md', pdf: 'pdf', docx: 'docx', freemind: 'mm' }[format];
  const title = exported.title.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 80);
  const selected = await dialog.showSaveDialog(mainWindow, { defaultPath: `${title}.${extension}`, filters: [{ name: format === 'freemind' ? 'FreeMind 导图' : '笔记文件', extensions: [extension] }] });
  if (selected.canceled || !selected.filePath) return null;
  const destination = selected.filePath;
  if (format === 'markdown' || format === 'freemind') {
    let content=exported.content;
    if(format==='markdown'&&Object.keys(exported.assets||{}).length){
      const folder=path.basename(destination,path.extname(destination))+'_files',directory=path.join(path.dirname(destination),folder);
      await fs.promises.mkdir(directory,{recursive:true});
      for(const [name,data] of Object.entries(exported.assets)){
        if(!/^[a-f0-9]{32}\.png$/.test(name)||!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(data))throw Error('配图导出格式无效');
        await fs.promises.writeFile(path.join(directory,name),Buffer.from(data.split(',')[1],'base64'));
        content=content.split('note-images/'+name).join(encodeURI(folder)+'/'+name);
      }
    }
    await fs.promises.writeFile(destination, content, 'utf8');
  } else if (format === 'pdf') {
    const printWindow = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
    printWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const temporary=path.join(dataDirectory,'.export-'+randomUUID()+'.html');
    try {
      // Source screenshots can exceed Chromium's data-URL length limit. Load
      // our own temporary file; all image/font bytes are already embedded.
      await fs.promises.writeFile(temporary,math.renderedHtml(exported.content).replace('<meta charset="utf-8">','<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'; font-src data:">'),'utf8');
      await printWindow.loadFile(temporary);
      await printWindow.webContents.executeJavaScript('Promise.all([...document.images].map(i=>i.decode())).then(()=>document.fonts.ready).then(()=>true)');
      const pdf = await printWindow.webContents.printToPDF({ pageSize: 'A4', printBackground: true, preferCSSPageSize: true });
      await fs.promises.writeFile(destination, pdf);
    } finally { printWindow.destroy();await fs.promises.unlink(temporary).catch(()=>{}); }
  } else {
    const source=await request('lesson.get',{lessonId:id}),formulaMathml=Object.create(null);
    function visit(node){if(['inlineMath','blockMath'].includes(node.type)){try{formulaMathml[node.attrs.latex]=math.mathml(node.attrs.latex);}catch{}}for(const child of node.content||[])visit(child);}
    for(const block of source.blocks)visit(block.content);
    await request('export.docx', { lessonId: id, destination,formulaMathml });
  }
  return { path: destination };
}

app.whenReady().then(async () => {
  if(!app.isPackaged&&process.env.NOTE_ASSISTANT_TEST_MODE==='1'&&process.argv.includes('--blind-review-pilot')){
    try{
      const {run}=require('../scripts/blind-review-pilot.cjs');
      await run(dataDirectory,readKey,process.argv.includes('--send-blind-review'));
    }catch(error){console.error('独立试验停止',error.message);process.exitCode=1;}
    finally{app.quit();}
    return;
  }
  if(!app.isPackaged&&process.env.NOTE_ASSISTANT_TEST_MODE==='1'&&process.argv.includes('--assist-pilot')){
    try{
      const pilot=require('../scripts/review-assist-live.cjs');
      const fixture=await pilot.prepare(dataDirectory);
      assistPilotDirectory=fixture.directory;
      await pilot.run(fixture,cloud,request);
    }catch(error){console.error('试跑停止',error.message);process.exitCode=1;}
    finally{app.quit();}
    return;
  }
  protocol.handle('study-asset', async (incoming) => {
    try {
      const url = new URL(incoming.url);
      const materialId = url.pathname.slice(1);
      if(url.hostname==='note-image'&&/^[a-f0-9]{32}$/.test(materialId)){
        const asset=await request('note.figure_asset',{imageId:materialId});
        return new Response(await fs.promises.readFile(asset.path),{headers:{'Content-Type':'image/png','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
      }
      if(url.hostname==='pdf-page'&&/^[a-f0-9]{32}$/.test(materialId)){
        const raster=await request('material.pdf_page',{segmentId:materialId});
        return new Response(Buffer.from(raster.dataUrl.split(',')[1],'base64'),{headers:{'Content-Type':'image/jpeg','Cache-Control':'no-store'}});
      }
      if (url.hostname !== 'material' || !/^[a-f0-9]{32}$/.test(materialId)) return new Response('无效资料', { status: 400 });
      const material = await request('material.asset', { materialId });
      if(material.kind==='audio')return audioResponse(material.path,incoming);
      const response = await net.fetch(pathToFileURL(material.path).href, { headers: incoming.headers });
      return new Response(response.body, { status: response.status, headers: { ...Object.fromEntries(response.headers), 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox", 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
    } catch { return new Response('资料副本已清除或不可用', { status: 404 }); }
  });
  mainWindow = new BrowserWindow({ width: 1440, height: 940, show: process.env.NOTE_ASSISTANT_TEST_MODE !== '1', minWidth: 960, minHeight: 650, title: '学习笔记助手', icon: path.join(app.getAppPath(), 'desktop', 'icon.ico'), backgroundColor: '#e0e5ec', autoHideMenuBar: true, webPreferences: { preload: path.join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false } });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event) => event.preventDefault());
  mainWindow.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  let rendererReady = false, closing = false, allowClose = false;
  ipcMain.on('window:renderer-ready', (event) => { trusted(event); rendererReady = true;if(pendingCard){mainWindow.webContents.send('card:open',pendingCard);pendingCard=null;} });
  ipcMain.on('window:close-ready', (event, saved) => {
    trusted(event);
    if (!closing) return;
    closing = false;
    if (saved === true) { allowClose = true; mainWindow.close(); }
    else mainWindow.focus();
  });
  mainWindow.on('close', (event) => {
    if (allowClose || !rendererReady) return;
    event.preventDefault();
    if (!closing) { closing = true; mainWindow.webContents.send('window:prepare-close'); }
  });
  ipcMain.handle('data:request', async (event, method, params) => {
    trusted(event);
    if (!exposedMethods.has(method) || !params || typeof params !== 'object' || Array.isArray(params)) throw new Error('不支持的操作');
    if (method.startsWith('settings.') && !/^map_positions:[a-f0-9]{32}$/.test(params.key || '')) throw new Error('设置类型无效');
    if(method==='note.figure_preview'||method==='note.figure_create'){
      const raw=await request('note.figure_preview',{segmentId:params.segmentId});
      const {rasterizeSlide}=require('./slide-raster.cjs');
      const images=await Promise.all(raw.images.map(async image=>{try{return await rasterizeSlide(image);}catch(error){return {...image,dataUrl:undefined,error:error.message};}}));
      if(method==='note.figure_preview')return {...raw,images};
      const index=params.imageIndex??0;
      if(!Number.isInteger(index)||!images[index]?.dataUrl)throw Error('请选择可读取的资料图片');
      return request('note.figure_create',{lessonId:params.lessonId,segmentId:params.segmentId,region:params.region,imageIndex:index,rasterData:images[index].dataUrl});
    }
    if(method==='cloud.open_source'){
      const job=await request('cloud.job',{id:params.jobId});const item=job.result?.verificationSources?.find(source=>source.url===params.url);
      if(!item)throw new Error('此网址不属于本次联网核验来源');
      const url=new URL(item.url);if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw new Error('核验网址无效');
      await shell.openExternal(url.href);return true;
    }
    if(method==='pipeline.notes_shadow'){if(process.env.NOTE_ASSISTANT_TEST_MODE!=='1')throw Error('P5.1 影子运行仅在测试模式可用');return cloud.shadowNotes({lessonId:params.lessonId,model:params.model});}
    if(method==='pipeline.asr_shadow'){if(process.env.NOTE_ASSISTANT_TEST_MODE!=='1')throw Error('ASR 影子运行仅在测试模式可用');return cloud.shadowTranscript({materialId:params.materialId,model:params.model,vocabulary:params.vocabulary||null});}
    if(method==='pipeline.transcript_cleanup'){if(process.env.NOTE_ASSISTANT_TEST_MODE!=='1')throw Error('转写校对仅在测试模式可用');return cloud.shadowCleanup({text:params.text,model:params.model,glossary:params.glossary||[],style:params.style||'proofread'});}
    if(method==='pipeline.normalize_material'){
      if(process.env.NOTE_ASSISTANT_TEST_MODE!=='1')throw Error('转写整理仅在测试模式可用，正式入口待接入费用记录');
      const data=await request('lesson.get',{lessonId:params.lessonId});
      const material=(data.materials||[]).find(item=>item.id===params.materialId);
      if(!material)throw Error('资料不存在');
      const segments=(material.segments||[]).filter(span=>span.active!==false&&typeof span.text==='string'&&span.text.trim());
      if(!segments.length)throw Error('这份资料没有可整理的转写文字');
      const cleanup=require('./transcript-normalize.cjs');
      const glossary=cleanup.pickGlossary(await glossaryTerms(),segments.map(span=>span.text).join('\n'));
      const result=await cloud.normalizeTranscript({items:segments.map(span=>({id:span.id,text:span.text})),glossary,style:params.style||'normalize',model:params.model});
      const saved=await request('review.normalize_segments',{materialId:material.id,items:result.items.map(item=>({segmentId:item.id,text:item.text})),confirmClean:params.confirmClean===true});
      return {data:await request('lesson.get',{lessonId:params.lessonId}),report:{...result.report,batches:result.batches,cost:result.cost,usage:result.usage,glossaryUsed:result.glossaryUsed,changedSegments:saved.changed,model:result.model}};
    }
    if(method==='pipeline.auto_prep')return autoPrep.run({lessonId:params.lessonId,materialIds:params.materialIds||[]});
    if(method==='notes.request')return notes.request({lessonId:params.lessonId,requireTextbook:true,preview:params.preview===true});
    if(method==='pipeline.notes_generate'){await notes.request({lessonId:params.lessonId,requireTextbook:true,...(params.refineJobId?{refineJobId:params.refineJobId,...(params.verifiedDoubts?{verifiedDoubts:params.verifiedDoubts}:{})}:{})});return request('lesson.get',{lessonId:params.lessonId});}
    if(method==='pipeline.notes_retry'||method==='pipeline.notes_regenerate'){await notes.request({lessonId:params.lessonId,requireTextbook:true});return request('lesson.get',{lessonId:params.lessonId});}
    const result=await request(method, params);
    return result;
  });
  ipcMain.handle('materials:choose', async (event, lessonId, role=null) => {
    trusted(event);
    await request('lesson.get', { lessonId });
    const types={
      textbook:{name:'教材',extensions:['pdf','docx']},
      lecture:{name:'录音',extensions:['m4a','mp3','txt','md','srt','vtt','docx']},
      courseware:{name:'课件',extensions:['pdf','pptx']},
      image:{name:'照片',extensions:['jpg','jpeg','png']},
    };
    const type=types[role]||{name:'课程资料',extensions:['txt','md','srt','vtt','docx','pdf','pptx','m4a','mp3','jpg','jpeg','png']};
    const selected = await dialog.showOpenDialog(mainWindow, { properties: ['openFile', 'multiSelections'], filters: [{ name: type.name, extensions: type.extensions }] });
    if (selected.canceled) return null;
    // 'image' is a picker category, not a material role; let the normal
    // classifier decide whether the photo is lecture, courseware or reference.
    return importMaterials({lessonId,filePaths:selected.filePaths,request,role:role==='image'?null:role});
  });
  ipcMain.handle('prep:preview', (event, lessonId, options={}) => { trusted(event); return previewPrep(lessonId,options); });
  ipcMain.handle('prep:start', (event, lessonId, options={}) => { trusted(event); return startPrep(lessonId,options); });
  ipcMain.handle('prep:cancel', (event, lessonId) => { trusted(event); return autoPrep.cancel(lessonId); });
  ipcMain.handle('billing:read', async (event) => {
    trusted(event);
    const config=(await request('settings.get',{key:'billing_config'}))||{};
    const snapshot=(await request('settings.get',{key:'billing_snapshot'}))||null;
    return {config,hasKey:fs.existsSync(path.join(dataDirectory,'billing-key.enc')),snapshot};
  });
  ipcMain.handle('billing:save', async (event, params={}) => {
    trusted(event);
    const config={apiKeyId:String(params.apiKeyId||'').trim().slice(0,100)};
    if(params.accessKeyId||params.accessKeySecret)await saveBillingKey(params.accessKeyId,params.accessKeySecret);
    await request('settings.save',{key:'billing_config',value:config});
    return {config,hasKey:fs.existsSync(path.join(dataDirectory,'billing-key.enc'))};
  });
  ipcMain.handle('billing:sync', async (event, params={}) => {
    trusted(event);
    const key=await readBillingKey();
    if(!key)throw new Error('请先在设置中填写只读账单 AccessKey');
    const config=(await request('settings.get',{key:'billing_config'}))||{};
    const month=billingMonth(params.month);
    const actual=await billing.sync({...key,month,apiKeyId:config.apiKeyId||null});
    const local=await request('billing.local',{month});
    const localTotal=Number(local.total||0);
    const keyGroups=actual.byKey?.groups||[];
    const canAllocate=Boolean(config.apiKeyId)||keyGroups.length===1;
    const allocation=(local.lessons||[]).map(item=>({...item,actual:canAllocate&&localTotal>0?Number(actual.totalAmount||0)*Number(item.estimate||0)/localTotal:null}));
    const result={...actual,canAllocate,local:{...local,lessons:allocation},allocation,fetchedAt:new Date().toISOString()};
    await request('settings.save',{key:'billing_snapshot',value:result});
    return result;
  });
  ipcMain.handle('export:choose', (event, scope, id, format) => { trusted(event); return exportFile(scope, id, format); });
  ipcMain.handle('system:open-data', async (event) => { trusted(event); await shell.openPath(dataDirectory); });
  ipcMain.handle('settings:read', async (event) => {
    trusted(event);
    const config = await request('settings.get', { key: 'provider_config' });
    const hasKey=fs.existsSync(path.join(dataDirectory,'provider-key.enc'));
    const current=config?.providerName==='阿里云百炼'?config:DEFAULTS;
    return { ...configuration(current), hasKey, cloudAvailable: hasKey, version: app.getVersion(), dataDirectory };
  });
  ipcMain.handle('settings:write', async (event, settings) => {
    trusted(event);
    const config = configuration(settings);
    if (settings.apiKey) {
      if (!safeStorage.isEncryptionAvailable()) throw new Error('本机加密保存尚不可用，密钥没有保存');
      const key=String(settings.apiKey).trim();
      if(key.length<8||key.length>500||/\s/.test(key))throw new Error('API 密钥格式无效，请重新复制');
      if(key.startsWith('sk-sp-'))throw new Error('这是 Token Plan 或 Coding Plan 专用密钥（sk-sp- 开头），不能配合本软件的按量计费接入地址；请在新版百炼控制台创建 sk- 开头的按量付费 API Key');
      const encrypted = safeStorage.encryptString(key);
      const temporary=path.join(dataDirectory,'provider-key.enc.tmp');
      await fs.promises.writeFile(temporary,encrypted);
      await fs.promises.rename(temporary,path.join(dataDirectory,'provider-key.enc'));
    }
    await request('settings.save', { key: 'provider_config', value: config });
    const hasKey=fs.existsSync(path.join(dataDirectory,'provider-key.enc'));
    void notes.recover().catch(()=>{});
    return { ...config, hasKey, cloudAvailable: hasKey, version: app.getVersion(), dataDirectory };
  });
  ipcMain.handle('cloud:prepare', async (event,params) => {trusted(event);if(params.action==='notes'){const result=await notes.request({lessonId:params.lessonId,preview:true,requireTextbook:true});if(!result.quote)throw new Error('本课笔记正在生成，请查看当前进度');return result.quote;}return cloud.prepare(params);});
  ipcMain.handle('cloud:start', (event,id) => {trusted(event);return notes.start(id);});
  ipcMain.handle('cloud:resume', (event,id) => {trusted(event);return cloud.resume(id);});
  ipcMain.handle('updates:info', event=>{trusted(event);return updates.info();});
  ipcMain.handle('updates:prepare', event=>{trusted(event);return updates.prepare(mainWindow);});
  ipcMain.handle('updates:install', (event,id)=>{trusted(event);return updates.install(id);});
  // Recovery is best-effort. A damaged job row must not leave the user with an
  // empty window; the renderer can retry individual actions after loading.
  try {
    await request('cloud.recover');
    await cloud.releaseUnsentHolds().catch(()=>{});
    await notes.recover();
  } catch (error) {
    console.error('startup recovery failed', error);
  }
  await mainWindow.loadFile(path.join(app.getAppPath(), 'dist', 'index.html'));
  if(app.isPackaged&&process.env.NOTE_ASSISTANT_TEST_MODE!=='1')app.setAsDefaultProtocolClient('note-assistant');
});

app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => { if (worker) worker.kill(); });
