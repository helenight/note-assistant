const {chromium}=require('playwright');

module.exports=async function firstWindow(application){
  if(!process.env.NOTE_ASSISTANT_TEST_EXE){try{return await application.firstWindow({timeout:5000});}catch{/* Some Electron builds need the CDP fallback even from source. */}}
  // The packaged Electron build exposes its window over CDP, but its initial
  // window is not reported by Playwright's Electron auto-attach connection.
  const deadline=Date.now()+30000;
  while(!await application.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().some(w=>w.webContents.getURL().startsWith('file:')&&!w.webContents.isLoading()))){
    if(Date.now()>deadline)throw new Error('打包版界面未能加载');
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  // A hidden Electron window can stop painting between Playwright screenshots.
  // Keep packaged test windows rendering without taking keyboard focus.
  if(process.env.NOTE_ASSISTANT_TEST_EXE){
    await application.evaluate(({BrowserWindow})=>{
      const window=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().startsWith('file:'));
      window.webContents.setBackgroundThrottling(false);
      if(!window.isVisible())window.showInactive();
    });
  }
  const port=await application.evaluate(({app})=>process.getBuiltinModule('fs').readFileSync(process.getBuiltinModule('path').join(app.getPath('userData'),'DevToolsActivePort'),'utf8').split('\n')[0]);
  const browser=await chromium.connectOverCDP('http://127.0.0.1:'+port);
  const context=browser.contexts()[0];
  return context.pages()[0]||context.waitForEvent('page',{timeout:30000});
};
