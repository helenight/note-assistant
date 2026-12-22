const path=require('node:path');

function roleForFile(file){
  const extension=path.extname(String(file)).toLowerCase();
  if(['.m4a','.mp3','.srt','.vtt','.txt','.md','.docx'].includes(extension))return '录音';
  if(['.jpg','.jpeg','.png'].includes(extension))return '照片';
  if(extension==='.pptx')return '课件';
  return '教材';
}

async function chooseImport(page,application,files,role){
  await application.evaluate(({dialog},paths)=>{
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:paths});
  },files);
  await page.getByRole('button',{name:'导入资料',exact:true}).first().click();
  const dialog=page.getByRole('dialog',{name:'导入本课资料',exact:true});
  await dialog.waitFor();
  await dialog.getByRole('button',{name:'选择'+(role||roleForFile(files[0])),exact:false}).click();
}

async function closeImport(page){
  const dialog=page.getByRole('dialog',{name:'导入本课资料',exact:true});
  if(await dialog.count())await dialog.getByRole('button',{name:'关闭',exact:true}).last().click();
}

module.exports={chooseImport,closeImport,roleForFile};
