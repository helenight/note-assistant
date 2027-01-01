const {_electron:electron}=require('playwright');
const firstWindow=require('./electron-window.cjs');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=path.resolve(__dirname,'..');
const output=path.join(root,'.test-artifacts','atomic-review-'+Date.now());fs.mkdirSync(output,{recursive:true});
const library=path.join(output,'library');
const env={...process.env,NOTE_ASSISTANT_TEST_MODE:'1',NOTE_ASSISTANT_DATA_DIR:library};delete env.ELECTRON_RUN_AS_NODE;
let app,page,lessonId,courseId;
const errors=[];
async function request(method,params={}){return page.evaluate(({method,params})=>window.noteAssistant.request(method,params),{method,params});}
async function close(){if(app){await app.evaluate(({BrowserWindow,app})=>{for(const w of BrowserWindow.getAllWindows())w.destroy();app.quit();}).catch(()=>{});await app.close().catch(()=>{});app=null;}}
(async()=>{try{
  const executablePath=process.env.NOTE_ASSISTANT_TEST_EXE;
  if(executablePath)delete env.NOTE_ASSISTANT_PYTHON;
  app=await electron.launch(executablePath?{executablePath,args:[],env,timeout:60000}:{args:[root],env,timeout:60000});
  page=await firstWindow(app);page.setDefaultTimeout(20000);page.on('pageerror',e=>errors.push(e.message));
  await page.getByRole('button',{name:'设置',exact:true}).waitFor();
  await page.getByRole('button',{name:'动物生理学',exact:true}).click();
  await page.getByRole('button',{name:'添加课次',exact:true}).click();
  await page.getByLabel('课次标题',{exact:true}).fill('原子复习测试');
  await page.getByLabel('所属章节',{exact:true}).fill('第一章');
  await page.getByRole('button',{name:'创建课次',exact:true}).click();
  await page.getByRole('heading',{name:'原子复习测试',exact:true}).waitFor();
  const overview=await request('overview');courseId=overview.courses[0].id;lessonId=overview.courses[0].lessons[0].id;
  const added=await request('block.add',{lessonId});
  const block=added.blocks.at(-1);
  const content={type:'doc',content:[
    {type:'paragraph',content:[{type:'text',text:'钠钾泵维持细胞膜两侧的钠钾梯度。'}]},
    {type:'heading',attrs:{level:2},content:[{type:'text',text:'工作机制'}]},
    {type:'paragraph',content:[{type:'text',text:'首先钠离子结合，随后 ATP 水解使泵磷酸化，最后构象改变并把钠泵出、钾泵入。'}]},
    {type:'heading',attrs:{level:2},content:[{type:'text',text:'能量来源'}]},
    {type:'paragraph',content:[{type:'text',text:'该过程消耗 ATP，每循环转运 3 个钠离子和 2 个钾离子。'}]}
  ]};
  await request('block.save',{blockId:block.id,title:'钠钾泵的工作机制',kind:'机制',content,sources:[],expectedVersion:block.version});
  await page.getByRole('button',{name:'复习',exact:true}).click();
  await page.getByRole('button',{name:'复习卡片',exact:true}).click();
  await page.getByRole('heading',{name:'复习卡片',exact:true}).waitFor();
  await page.getByText('请用自己的话说明「工作机制」的核心结论或关键机制。',{exact:false}).or(page.getByText('填空：',{exact:false})).first().waitFor();
  await page.getByRole('button',{name:'显示答案',exact:true}).click();
  await page.getByRole('button',{name:'记得',exact:true}).waitFor();
  await page.getByRole('button',{name:'记得',exact:true}).click();
  assert.equal(errors.length,0,errors.join('\n'));
  console.log('PASS 原子复习卡生成、展开答案与评分');
  await page.screenshot({path:path.join(output,'atomic-review.png')});
  await close();
}catch(error){console.error(error);await close();process.exit(1);}})();
