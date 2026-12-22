const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('noteAssistant', {
  request: (method, params = {}) => ipcRenderer.invoke('data:request', method, params),
  importFiles: (lessonId, role) => ipcRenderer.invoke('materials:choose', lessonId, role),
  previewPrep: (lessonId, options={}) => ipcRenderer.invoke('prep:preview', lessonId, options),
  startPrep: (lessonId, options={}) => ipcRenderer.invoke('prep:start', lessonId, options),
  cancelPrep: (lessonId) => ipcRenderer.invoke('prep:cancel', lessonId),
  billingRead: () => ipcRenderer.invoke('billing:read'),
  billingSave: (params) => ipcRenderer.invoke('billing:save', params),
  billingSync: (params) => ipcRenderer.invoke('billing:sync', params),
  exportFile: (scope, id, format) => ipcRenderer.invoke('export:choose', scope, id, format),
  getSettings: () => ipcRenderer.invoke('settings:read'),
  saveSettings: (settings) => ipcRenderer.invoke('settings:write', settings),
  openDataDirectory: () => ipcRenderer.invoke('system:open-data'),
  prepareCloud: (params) => ipcRenderer.invoke('cloud:prepare',params),
  startCloud: (id) => ipcRenderer.invoke('cloud:start',id),
  resumeCloud: (id) => ipcRenderer.invoke('cloud:resume',id),
  versionInfo:()=>ipcRenderer.invoke('updates:info'),
  prepareUpgrade:()=>ipcRenderer.invoke('updates:prepare'),
  installUpgrade:id=>ipcRenderer.invoke('updates:install',id),
  onCardOpen:callback=>{const handler=(_event,id)=>{if(typeof id==='string'&&/^[a-f0-9]{32}$/.test(id))callback(id);};ipcRenderer.on('card:open',handler);return()=>ipcRenderer.removeListener('card:open',handler);},
  onDataChanged:callback=>{const handler=(_event,payload)=>{if(payload&&typeof payload.lessonId==='string')callback(payload);};ipcRenderer.on('data:changed',handler);return()=>ipcRenderer.removeListener('data:changed',handler);},
  onCloseRequest: (callback) => {
    const handler = async () => {
      let saved = false;
      try { saved = await callback(); } catch { /* closing remains blocked */ }
      ipcRenderer.send('window:close-ready', Boolean(saved));
    };
    ipcRenderer.on('window:prepare-close', handler);
    ipcRenderer.send('window:renderer-ready');
    return () => ipcRenderer.removeListener('window:prepare-close', handler);
  },
});
