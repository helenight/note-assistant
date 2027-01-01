// Desktop end-to-end check for the 考前复习 page.
// Real Electron + real Python worker; review pack and notes jobs are seeded
// directly in SQLite, so no provider calls are needed.
const {_electron:electron}=require('playwright');
const firstWindow=require('./electron-window.cjs');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..');
const output=path.join(root,'.test-artifacts','review-pack-desktop-'+Date.now());fs.mkdirSync(output,{recursive:true});
const library=path.join(output,'library');
const pending=path.join(output,'pending-pack.json');
const lectures={
  first:path.join(output,'课堂转写.txt'),
  second:path.join(output,'第二课转写.txt'),
  third:path.join(output,'第三课转写.txt'),
};
fs.writeFileSync(lectures.first,[
  '外膜受体TOM20第1段：TOM20识别线粒体前体蛋白的N端导肽，TOM40形成外膜通道。',
  '内膜通道TIM第2段：TIM复合体形成内膜通道，前体蛋白必须保持非折叠状态。',
  '基质导肽切除第3段：蛋白进入基质后导肽被基质蛋白酶切除，这一过程需要ATP。',
].join('\n\n'),'utf8');
fs.writeFileSync(lectures.second,[
  'ATP合酶第1段：质子经ATP合酶回流驱动ATP合成，属于化学渗透过程。',
  '糖酵解第2段：糖酵解每分子葡萄糖净产生两分子ATP。',
].join('\n\n'),'utf8');
fs.writeFileSync(lectures.third,[
  'CDK第1段：周期蛋白与CDK结合后推动细胞周期转换。',
  '检查点第2段：细胞周期检查点阻止受损DNA进入下一阶段。',
].join('\n\n'),'utf8');
const python=path.join(root,'.venv','Scripts','python.exe');
const seeded=JSON.parse(execFileSync(python,['-c',`
import json,sys
from datetime import datetime
from pathlib import Path
sys.stdout.reconfigure(encoding='utf-8')
sys.path.insert(0,sys.argv[1])
from worker.main import Store
from worker import cloud_store
store=Store(Path(sys.argv[2]))
month=datetime.now().strftime('%Y-%m')
created='2026-11-09T10:00:00+00:00'
columns='id,action,target,status,month,reserved,cost,model,snapshot,result,adopted,created,usage,responses'
course=store.create_course('细胞生物学')

def setup_lesson(title,chapter,lecture,topics):
    lesson=store.create_lesson(course['id'],title,chapter)
    material=store.import_material(lesson['id'],lecture)['materials'][0]
    segments=[segment['id'] for segment in material['segments']]
    for segment in material['segments']:
        store.confirm_segment(segment['id'],1)
    evidence=[{'id':segment['id'],'version':1,'location':'第%d段'%(index+1),'chapter':chapter,'lesson':lesson['title'],'lessonId':lesson['id']}
              for index,segment in enumerate(material['segments'])]
    fingerprint=store.pipeline_store.notes_fingerprint(store,lesson['id'])
    return {'lesson':lesson,'segments':segments,'evidence':evidence,'fingerprint':fingerprint,'topics':topics}

def exam(question,answer):
    return {'summary':[{'title':'考试型自测','text':'1. '+question+'\\n参考答案：'+answer+'\\n得分点：'+answer}]}

def pack(entry,notes_id):
    lesson,ids,topics=entry['lesson'],entry['segments'],entry['topics']
    first,second=topics
    return {
        'lessonId':lesson['id'],
        'priority':[
            {'topic':first,'lesson':lesson['title'],'chapter':lesson['chapter'],'stars':3,'types':['名词解释','简答题'],'sourceIds':[ids[0]]},
            {'topic':second,'lesson':lesson['title'],'chapter':lesson['chapter'],'stars':2,'types':['选择题','判断题'],'sourceIds':[ids[min(1,len(ids)-1)]]},
        ],
        'termsEnZh':[{'en':'TERM-'+first[:4],'zh':first,'stars':3,'sourceIds':[ids[0]]}],
        'definitions':[{'term':first,'definition':first+'的定义。','points':['关键词'],'function':'功能与意义','stars':3,'sourceIds':[ids[0]]}],
        'mcq':[{'q':first+'的功能是什么？','options':['甲','乙','丙','丁'],'answer':1,'explanation':first+'的解析。','stars':3,'sourceIds':[ids[0]]}],
        'fill':[{'q':first+'属于____。','answers':['课堂内容'],'explanation':'来自课堂。','stars':3,'sourceIds':[ids[0]]}],
        'judge':[{'q':first+'是课堂内容。','answer':True,'why':'来自课堂证据。','stars':3,'sourceIds':[ids[0]]}],
        'short':[{'q':'简述'+first+'。','points':['要点'],'answer':first+'的答案。','stars':3,'sourceIds':[ids[0]]}],
        'comparisons':[{'title':first+'与'+second+'对比','columns':['维度',first,second],
                        'rows':[['位置','A','B'],['功能','C','D']],'stars':3,'sourceIds':[ids[0],ids[min(1,len(ids)-1)]]}],
        'cheatSheet':[{'label':first,'value':first+'速览','stars':3,'sourceIds':[ids[0]]}],
        'meta':{'lessonId':lesson['id'],'lessonIds':[lesson['id']],'notesJobId':notes_id,
                'notesFingerprint':entry['fingerprint'],'generatedAt':created},
    }

def notes_snapshot(entry):
    return {'action':'notes','target':entry['lesson']['id'],'automaticNotes':True,'directNotes':True,
            'notesFingerprint':entry['fingerprint'],'evidence':entry['evidence'],'blocks':[]}

def term_pack(entry,term):
    kinds=('priority','termsEnZh','definitions','mcq','fill','judge','short','comparisons','cheatSheet')
    result={kind:[] for kind in kinds}
    result['termsEnZh']=[{'en':term,'zh':term+'中文','stars':3,'sourceIds':[entry['segments'][0]]}]
    result['meta']={'lessonId':entry['lesson']['id'],'lessonIds':[entry['lesson']['id']],
                    'notesJobId':'','notesFingerprint':entry['fingerprint']}
    return result

def term_snapshot(entry):
    return {'action':'review_pack','target':entry['lesson']['id'],'lessonId':entry['lesson']['id'],
            'evidence':entry['evidence'],'blocks':[],
            'cardFingerprint':cloud_store.review_pack_card_fingerprint(store,[entry['lesson']['id']]),
            'lessons':[{'id':entry['lesson']['id'],'title':entry['lesson']['title'],'chapter':entry['lesson']['chapter']}],
            'notesEvidence':[{'lessonId':entry['lesson']['id'],'jobId':'','fingerprint':entry['fingerprint']}]}

def pack_snapshot(entry,notes_id):
    return {'action':'review_pack','target':entry['lesson']['id'],'lessonId':entry['lesson']['id'],
            'evidence':entry['evidence'],'blocks':[],
            'cardFingerprint':cloud_store.review_pack_card_fingerprint(store,[entry['lesson']['id']]),
            'lessons':[{'id':entry['lesson']['id'],'title':entry['lesson']['title'],'chapter':entry['lesson']['chapter']}],
            'notesEvidence':[{'lessonId':entry['lesson']['id'],'jobId':notes_id,'fingerprint':entry['fingerprint']}]}

entries=[
    setup_lesson('细胞内蛋白分选','第一章',sys.argv[3],['TOM20识别导肽','TM通道条件']),
    setup_lesson('细胞能量代谢','第二章',sys.argv[4],['ATP合酶质子驱动','糖酵解净ATP']),
    setup_lesson('细胞周期调控','第三章',sys.argv[5],['CDK周期转换','细胞周期检查点']),
]
# A lesson with a running pack but no completed one: the page must show it as
# generating and must not offer a second paid launch.
running_lesson=store.create_lesson(course['id'],'细胞分化','第四章')
# A completed pack whose nine arrays are all empty is legal (spec §7.5); the
# page must show an explicit no-usable-content warning rather than silently
# rendering empty sections.
empty_lesson=store.create_lesson(course['id'],'细胞信号','第五章')
empty_fingerprint=store.pipeline_store.notes_fingerprint(store,empty_lesson['id'])
# Two lessons with the same title prove that filtered non-priority items use
# the worker's lessonId, not an ambiguous title lookup.
same_a=setup_lesson('同名课','第六章',sys.argv[5],['同名主题A'])
same_b=setup_lesson('同名课','第七章',sys.argv[5],['同名主题B'])
jobs=[]
for index,entry in enumerate(entries,1):
    notes_id='review-notes-fixture-%d'%index
    pack_id='review-pack-fixture-%d'%index
    result=pack(entry,notes_id)
    entry['notesId']=notes_id
    entry['packId']=pack_id
    jobs.append((notes_id,'notes',entry['lesson']['id'],'completed',json.dumps(notes_snapshot(entry),ensure_ascii=False),json.dumps(exam(entry['topics'][0]+'是什么？',entry['topics'][0]+'的答案。'),ensure_ascii=False),1))
    if index<3:
        jobs.append((pack_id,'review_pack',entry['lesson']['id'],'completed',json.dumps(pack_snapshot(entry,notes_id),ensure_ascii=False),json.dumps(result,ensure_ascii=False),0))
with store.db:
    for job_id,action,target,status,snapshot,result,adopted in jobs:
        store.db.execute('INSERT INTO cloud_jobs('+columns+') VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',(
            job_id,action,target,status,month,0,0,'fixture',snapshot,result,adopted,created,'{}','{}'))
    store.db.execute('INSERT INTO cloud_jobs('+columns+') VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',(
        'review-pack-running-only','review_pack',running_lesson['id'],'running',month,0,None,'fixture',
        json.dumps({'action':'review_pack','target':running_lesson['id'],'evidence':[],'blocks':[],
                    'lessons':[{'id':running_lesson['id'],'title':running_lesson['title'],'chapter':running_lesson['chapter']}]},ensure_ascii=False),
        None,0,created,'{}','{}'))
    empty_kinds=('priority','termsEnZh','definitions','mcq','fill','judge','short','comparisons','cheatSheet')
    empty_result={kind:[] for kind in empty_kinds}
    empty_result['meta']={'lessonId':empty_lesson['id'],'lessonIds':[empty_lesson['id']],
                          'notesJobId':'','notesFingerprint':empty_fingerprint}
    empty_snapshot={'action':'review_pack','target':empty_lesson['id'],'lessonId':empty_lesson['id'],
                    'evidence':[],'blocks':[],
                    'cardFingerprint':cloud_store.review_pack_card_fingerprint(store,[empty_lesson['id']]),
                    'lessons':[{'id':empty_lesson['id'],'title':empty_lesson['title'],'chapter':empty_lesson['chapter']}]}
    store.db.execute('INSERT INTO cloud_jobs('+columns+') VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',(
        'review-pack-empty','review_pack',empty_lesson['id'],'completed',month,0,0,'fixture',
        json.dumps(empty_snapshot,ensure_ascii=False),json.dumps(empty_result,ensure_ascii=False),0,created,'{}','{}'))
    for job_id,entry,term in (('review-pack-same-a',same_a,'DUP-TERM-A'),('review-pack-same-b',same_b,'DUP-TERM-B')):
        store.db.execute('INSERT INTO cloud_jobs('+columns+') VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',(
            job_id,'review_pack',entry['lesson']['id'],'completed',month,0,0,'fixture',
            json.dumps(term_snapshot(entry),ensure_ascii=False),json.dumps(term_pack(entry,term),ensure_ascii=False),0,created,'{}','{}'))
Path(sys.argv[6]).write_text(json.dumps({'runningPackId':'review-pack-fixture-3','target':entries[2]['lesson']['id'],'snapshot':pack_snapshot(entries[2],entries[2]['notesId']),'result':pack(entries[2],entries[2]['notesId'])},ensure_ascii=False),encoding='utf-8')
seeded_lessons=[{'id':entry['lesson']['id'],'title':entry['lesson']['title'],'topics':entry['topics'],'notesId':entry['notesId'],'packId':entry['packId']}
    for entry in entries]
seeded_lessons.append({'id':running_lesson['id'],'title':running_lesson['title'],'topics':[],'running':True})
seeded_lessons.append({'id':empty_lesson['id'],'title':empty_lesson['title'],'topics':[],'emptyPack':True})
seeded_lessons.append({'id':same_a['lesson']['id'],'title':same_a['lesson']['title'],'topics':[],'sameTitleTerm':'DUP-TERM-A'})
seeded_lessons.append({'id':same_b['lesson']['id'],'title':same_b['lesson']['title'],'topics':[],'sameTitleTerm':'DUP-TERM-B'})
print(json.dumps({'courseId':course['id'],'lessons':seeded_lessons},ensure_ascii=False))
store.db.close()
`,root,library,lectures.first,lectures.second,lectures.third,pending],{encoding:'utf8'}));
const env={...process.env,NOTE_ASSISTANT_TEST_MODE:'1',NOTE_ASSISTANT_DATA_DIR:library};delete env.ELECTRON_RUN_AS_NODE;
const checks=[],errors=[];let app,page;
const check=name=>{checks.push(name);console.log('PASS '+name);};
async function request(method,params={}){return page.evaluate(({method,params})=>window.noteAssistant.request(method,params),{method,params});}
(async()=>{
 try{
  app=await electron.launch(process.env.NOTE_ASSISTANT_TEST_EXE?{executablePath:process.env.NOTE_ASSISTANT_TEST_EXE,args:[],env,timeout:60000}:{args:[root],env,timeout:60000});
  page=await firstWindow(app);page.setDefaultTimeout(30000);page.on('pageerror',value=>errors.push(value.message));
  await page.getByRole('button',{name:'设置',exact:true}).waitFor();
  await page.evaluate(()=>window.noteAssistant.saveSettings({onlineVerification:false,automaticText:false,apiKey:'fake-key-for-review-pack-e2e'}));
  // Startup recovery marks stale running jobs unknown. Restore the fixture
  // after launch so the page's first fetch sees a live running pack.
  execFileSync(python,['-c',`
import sys
from pathlib import Path
sys.path.insert(0,sys.argv[1])
from worker.main import Store
store=Store(Path(sys.argv[2]))
with store.db:
    store.db.execute("UPDATE cloud_jobs SET status='running' WHERE id='review-pack-running-only'")
store.db.close()
print('running')
`,root,library],{encoding:'utf8'});
  await page.getByRole('button',{name:'复习',exact:true}).click();
  await page.getByRole('button',{name:'考前复习',exact:true}).click();
  const headings=['考前优先级','分章速记','名词英译汉','名词解释','选择题','填空题','判断题','简答题','易混对比表','考试型自测','考前 30 分钟'];
  for(const heading of headings)await page.getByRole('heading',{name:heading,exact:true}).waitFor();
  assert.equal(await page.locator('#review-priority').count(),1,'priority section id');
  assert.equal(await page.locator('#review-cheat').count(),1,'cheat sheet section id');
  assert.equal(await page.locator('.review-option.correct').count()>0,true,'correct option is marked');
  assert.equal(await page.locator('.review-exam-fold:not([open])').count()>0,true,'exam answers start folded');
  check('考前复习页渲染十一个固定章节，考试型自测默认折叠');

  await page.getByRole('button',{name:'隐藏答案自测',exact:true}).click();
  assert.equal(await page.locator('.review-answer:visible').count(),0,'all answers hidden');
  const optionColors=await page.evaluate(()=>{
    const correct=document.querySelector('.review-option.correct');
    const plain=document.querySelector('.review-option:not(.correct)');
    if(!correct||!plain)return null;
    const left=getComputedStyle(correct),right=getComputedStyle(plain);
    return {background:[left.backgroundColor,right.backgroundColor],border:[left.borderColor,right.borderColor]};
  });
  assert(optionColors,'mcq options exist');
  assert.equal(optionColors.background[0],optionColors.background[1],'hidden correct option has plain background');
  assert.equal(optionColors.border[0],optionColors.border[1],'hidden correct option has plain border');
  check('隐藏答案自测隐藏全部 .review-answer，正确选项恢复普通样式');

  await page.getByRole('button',{name:'只看 ★★★',exact:true}).click();
  assert.equal(await page.locator('[data-priority="2"]:visible').count(),0,'two-star items hidden');
  await page.getByText('已隐藏',{exact:false}).first().waitFor();
  assert.equal((await page.locator('.review-hidden-count').innerText()).includes('已隐藏'),true,'hidden count text');
  await page.getByRole('button',{name:'显示全部',exact:true}).click();
  assert.equal(await page.locator('[data-priority="2"]:visible').count()>0,true,'two-star items visible again');
  check('只看三星过滤并恢复全部条目');

  const [firstLesson,secondLesson,thirdLesson]=seeded.lessons;
  await page.getByLabel('复习范围').selectOption('course');
  await page.locator('#review-priority').getByText(firstLesson.topics[0],{exact:true}).first().waitFor();
  await page.locator('#review-priority').getByText(secondLesson.topics[0],{exact:true}).first().waitFor();
  assert.equal(await page.getByText('细胞能量代谢',{exact:true}).count()>0,true,'second lesson title visible in course scope');
  check('整门课程范围聚合两课优先级与分章内容');

  const runningLesson=seeded.lessons[3];
  const runningRow=page.locator('.review-lesson-state',{hasText:runningLesson.title});
  await runningRow.waitFor();
  assert.equal(await runningRow.getByText('复习包正在生成',{exact:false}).count(),1,'running pack is shown as generating');
  const generating= runningRow.getByRole('button',{name:'生成中',exact:true});
  assert.equal(await generating.isDisabled(),true,'generate button is disabled while running');
  assert.equal(await runningRow.getByRole('button',{name:'生成本课复习包',exact:true}).count(),0,'running lesson offers no second launch');
  await generating.dispatchEvent('click');
  await page.waitForTimeout(400);
  assert.equal(await page.getByRole('dialog').count(),0,'a running pack does not launch another job');
  check('运行中的复习包标记为生成中且不会启动第二个任务');
  execFileSync(python,['-c',`
import json,sys
from pathlib import Path
sys.path.insert(0,sys.argv[1])
from worker.main import Store
store=Store(Path(sys.argv[2]))
kinds=('priority','termsEnZh','definitions','mcq','fill','judge','short','comparisons','cheatSheet')
result={kind:[] for kind in kinds}
with store.db:
    store.db.execute("UPDATE cloud_jobs SET status='completed', result=? WHERE id='review-pack-running-only'",
                     (json.dumps(result,ensure_ascii=False),))
store.db.close()
print('completed')
`,root,library],{encoding:'utf8'});

  await page.getByLabel('按课次筛选').selectOption(secondLesson.id);
  await page.locator('#review-priority').getByText(secondLesson.topics[0],{exact:true}).first().waitFor();
  assert.equal(await page.locator('#review-priority').getByText(firstLesson.topics[0],{exact:true}).count(),0,'first lesson topic filtered out');
  assert.equal(await page.getByText(firstLesson.topics[0],{exact:true}).filter({visible:true}).count(),0,'first lesson topic nowhere visible');
  // Evidence `lesson` is the lesson title; a non-priority item must resolve it
  // back to the selected lesson id instead of being filtered out.
  await page.locator('#review-terms').getByText('TERM-ATP合',{exact:false}).first().waitFor();
  assert.equal(await page.locator('#review-terms').getByText('TERM-ATP合',{exact:false}).count()>0,true,'non-priority term survives the lesson filter');
  check('课程级课次筛选隐藏其他课次条目并保留本课非优先级条目');
  const emptyLesson=seeded.lessons[4];
  await page.getByLabel('按课次筛选').selectOption(emptyLesson.id);
  await page.getByText('本次复习包没有生成可用内容，请重新生成或检查笔记。',{exact:true}).waitFor();
  check('空复习包显示无可用内容提示');
  const sameA=seeded.lessons[5],sameB=seeded.lessons[6];
  await page.getByLabel('按课次筛选').selectOption(sameA.id);
  await page.locator('#review-terms').getByText(sameA.sameTitleTerm,{exact:false}).first().waitFor();
  assert.equal(await page.locator('#review-terms').getByText(sameB.sameTitleTerm,{exact:false}).count(),0,'same-title item from the other lesson is hidden');
  await page.getByLabel('按课次筛选').selectOption(sameB.id);
  await page.locator('#review-terms').getByText(sameB.sameTitleTerm,{exact:false}).first().waitFor();
  assert.equal(await page.locator('#review-terms').getByText(sameA.sameTitleTerm,{exact:false}).count(),0,'the first same-title lesson is hidden');
  check('同名课次按 worker lessonId 归属，标题查找只作旧数据回退');
  await page.getByLabel('按课次筛选').selectOption('all');

  await page.getByText('未生成复习包',{exact:false}).first().waitFor();
  const generate=page.getByRole('button',{name:'生成本课复习包',exact:true});
  assert.equal(await generate.count(),1,'one missing lesson offers generation');
  await generate.click();
  await page.getByRole('dialog').waitFor();
  await page.getByRole('button',{name:'关闭云端窗口'}).click();
  await page.getByRole('dialog').waitFor({state:'detached'});
  execFileSync(python,['-c',`
import json,sys
from datetime import datetime
from pathlib import Path
sys.path.insert(0,sys.argv[1])
from worker.main import Store
payload=json.loads(Path(sys.argv[3]).read_text('utf-8'))
store=Store(Path(sys.argv[2]))
columns='id,action,target,status,month,reserved,cost,model,snapshot,result,adopted,created,usage,responses'
with store.db:
    store.db.execute('INSERT OR REPLACE INTO cloud_jobs('+columns+') VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',(
        payload['runningPackId'],'review_pack',payload['target'],'running',datetime.now().strftime('%Y-%m'),
        0,0,'fixture',json.dumps(payload['snapshot'],ensure_ascii=False),None,0,
        '2026-11-09T10:00:00+00:00','{}','{}'))
store.db.close()
print('inserted')
`,root,library,pending],{encoding:'utf8'});
  await new Promise(resolve=>setTimeout(resolve,3500));
  assert.equal((await request('cloud.list',{running:true,light:true})).length,1,'background pack job is running');
  const beforeRevision=Number(await page.locator('.review-pack-page').getAttribute('data-revision'));
  execFileSync(python,['-c',`
import json,sys
from pathlib import Path
sys.path.insert(0,sys.argv[1])
from worker.main import Store
payload=json.loads(Path(sys.argv[3]).read_text('utf-8'))
store=Store(Path(sys.argv[2]))
with store.db:
    store.db.execute("UPDATE cloud_jobs SET status='completed', result=?, cost=0 WHERE id=?",(json.dumps(payload['result'],ensure_ascii=False),payload['runningPackId']))
store.db.close()
print('completed')
`,root,library,pending],{encoding:'utf8'});
  await page.waitForFunction(previous=>Number(document.querySelector('.review-pack-page')?.getAttribute('data-revision'))>previous,beforeRevision,{timeout:15000});
  await page.locator('#review-priority').getByText(thirdLesson.topics[0],{exact:true}).first().waitFor({timeout:25000});
  await page.waitForFunction(()=>!Array.from(document.querySelectorAll('.review-lesson-state')).some(node=>node.textContent.includes('未生成')),undefined,{timeout:20000});
  check('生成按钮触发后台任务，任务完成后页面自动重新获取复习包');

  await page.setViewportSize({width:390,height:844});
  const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-window.innerWidth);
  assert(overflow<=1,'mobile has no horizontal overflow: '+overflow);
  check('390x844 视口无横向溢出');

  await page.emulateMedia({media:'print'});
  await page.waitForFunction(()=>!!document.querySelector('.review-exam-fold[open]'),undefined,{timeout:5000});
  assert.equal(await page.locator('.review-toolbar').isVisible(),false,'toolbar hidden when printing');
  assert.equal(await page.locator('.review-answer:visible').count()>0,true,'answers expanded when printing');
  check('打印媒体展开答案与自测详情并隐藏工具栏');
  await page.emulateMedia({media:'screen'});
  await page.screenshot({path:path.join(output,'review-pack.png'),fullPage:true});

  assert.deepEqual(errors,[]);check('考前复习桌面流程无脚本错误');
  fs.writeFileSync(path.join(output,'result.json'),JSON.stringify({checks,passed:checks.length,errors,seeded},null,2));
  console.log('ARTIFACTS '+output);
 }catch(error){
  console.error(error.stack);if(page&&!page.isClosed())await page.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});
  fs.writeFileSync(path.join(output,'failure.json'),JSON.stringify({checks,errors,error:String(error)},null,2));process.exitCode=1;
 }finally{if(app){await app.evaluate(({BrowserWindow,app})=>{for(const window of BrowserWindow.getAllWindows())window.destroy();app.quit();}).catch(()=>{});await app.close().catch(()=>{});}}
})();
