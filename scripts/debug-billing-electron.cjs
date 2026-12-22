const {app,safeStorage}=require('electron');
const fs=require('node:fs'),path=require('node:path');
const library=path.join(process.env.APPDATA,'学习笔记助手','library');
app.setName('学习笔记助手');app.setPath('userData',library);
const billing=require('../desktop/billing.cjs');
app.whenReady().then(async()=>{
  try{
    const key=JSON.parse(safeStorage.decryptString(fs.readFileSync(path.join(library,'billing-key.enc'))));
    for(const groupBy of ['API_KEY_ID','BASE_MODEL']){
      try{const result=await billing.overview({...key,month:'2026-11',groupBy});console.log('OK',groupBy,JSON.stringify(result));}
      catch(error){console.error('ERR',groupBy,error.message);}
    }
    try{const result=await billing.overview({...key,month:'2026-11',groupBy:'BASE_MODEL',apiKeyId:'7691653'});console.log('OK filter',JSON.stringify(result));}
    catch(error){console.error('ERR filter',error.message);}
  }catch(error){console.error('ERR',error.message);}
  app.quit();
});
