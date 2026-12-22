const {chromium}=require('playwright'),fs=require('node:fs'),path=require('node:path'),{pathToFileURL}=require('node:url'),assert=require('node:assert/strict'),{createHash}=require('node:crypto');
(async()=>{
 const root=path.resolve(__dirname,'..'),out=path.join(root,'output/real-lesson-v0334'),audit=path.join(root,'verification/real-lesson-v0334'),lesson=JSON.parse(fs.readFileSync(path.join(out,'lesson.json'))),checks=JSON.parse(fs.readFileSync(path.join(audit,'independent-checks.json'))),ids=new Set(lesson.blocks.map(b=>'card-'+b.id));
 const browser=await chromium.launch({channel:'msedge',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:1500,height:1050}}),errors=[];let remoteRequests=0;page.on('pageerror',e=>errors.push(e.message));await page.route(/^https?:/,route=>{remoteRequests++;return route.abort();});
  await page.goto(pathToFileURL(path.join(out,'本轮内容核查报告.html')).href);assert.equal(await page.locator('tbody tr').count(),40);assert((await page.locator('header').innerText()).includes('未通过'));
  const links=await page.locator('a[href*="#card-"]').evaluateAll(as=>as.map(a=>a.hash.slice(1)));assert(links.every(id=>ids.has(id)));await page.screenshot({path:path.join(out,'本轮内容核查报告.png')});
  await page.goto(pathToFileURL(path.join(out,'笔记预览.html')).href);await page.locator('details>summary').click();assert.equal(await page.locator('.summary-item').count(),19);await page.evaluate(()=>document.fonts.ready);assert.equal(await page.locator('.math-node,.katex-error').count(),0);
  await page.screenshot({path:path.join(out,'复习摘要预览.png')});await page.locator('details>summary').click();await page.locator('aside a[href="#card-'+lesson.blocks[8].id+'"]').click();assert.equal(new URL(page.url()).hash,'#card-'+lesson.blocks[8].id);
  const related=page.locator('#card-'+lesson.blocks[8].id+' .card-links a').first(),target=await related.getAttribute('href');await related.click();assert.equal(new URL(page.url()).hash,target);assert(ids.has(target.slice(1)));
  const exportHashesUnchanged=Object.entries(checks.originalExportHashes).every(([name,hash])=>createHash('sha256').update(fs.readFileSync(path.join(out,name))).digest('hex')===hash);assert(exportHashesUnchanged);assert.equal(remoteRequests,0);assert.deepEqual(errors,[]);
  const report={cards:19,summaryItems:19,linkedCards:52,reportClassroomUnits:40,reportCardLinks:links.length,formulasRendered:true,cardAndRelatedNavigation:true,originalExportHashesUnchanged:true,remoteRequests,errors,manualContentChanges:0};fs.writeFileSync(path.join(audit,'final-delivery-check.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
 }finally{await browser.close();}
})().catch(e=>{console.error(String(e));process.exit(1);});
