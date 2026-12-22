"""Read-only run reporting; note content is never an input to this publisher."""
import hashlib, html, json, sqlite3
from datetime import datetime, timezone, timedelta
from pathlib import Path

root = Path(__file__).resolve().parents[1]
verification = root / 'verification/implementation-20261017'
delivery = root / 'output/real-lesson-v0337'
read = lambda p, default=None: json.loads(p.read_text(encoding='utf8')) if p.exists() else default
location = read(delivery / 'run-location.json')
release = read(verification / 'release.json')
usage = read(verification / 'token-comparison.json')
manifest = read(root / 'verification/real-lesson-v0337/source-manifest.json')
unchanged = all(hashlib.sha256(Path(v['path']).read_bytes()).hexdigest() == v['sha256'] for v in manifest)
db = sqlite3.connect(Path(location['library'], 'courses.sqlite3').as_uri() + '?mode=ro', uri=True)
running = db.execute("SELECT COUNT(*) FROM cloud_jobs WHERE status='running'").fetchone()[0]
task_id, state, error = db.execute('SELECT id,state,error FROM notes_tasks WHERE lesson_id=? ORDER BY created DESC,rowid DESC LIMIT 1', (location['lessonId'],)).fetchone()
db.close()
generation = read(delivery / 'generation-report.json', {})
audit = read(root / 'verification/real-lesson-v0337/semantic-review.json', {})
stop = read(verification / 'paid-validation-stopped.json', {})
stopped = stop.get('version') == release['version'] and stop.get('taskId') == task_id and running == 0 and state == 'interrupted'
finished = state == 'ready' and generation.get('version') == release['version'] and bool(generation.get('cards'))
accepted = finished and audit.get('version') == generation.get('version') and audit.get('contentAcceptance') == 'passed'
blocked = state in {'failed', 'blocked', 'interrupted'}
run_state = 'completed' if finished else 'stopped' if stopped else 'blocked' if blocked else 'running'
status = dict(version=release['version'], at=datetime.now(timezone.utc).isoformat(), realRun=run_state, sourceFilesUnchanged=unchanged, sourceConfirmations=0, prewrittenVerificationAnswers=0, manualNoteEdits=0, finalNotesProduced=finished, fullQualityAcceptance=accepted, activePaidJobs=running, knownTokens=usage['currentKnownTokens'], unknownJobs=len(usage['unknown']), providerInvoiceQueried=False, cards=generation.get('cards') if finished else None, error=error if blocked else None)
(verification / 'status.json').write_text(json.dumps(status, ensure_ascii=False, indent=2), encoding='utf8')
headline = f"已自动生成{generation['cards']}张卡片和{generation['summary']}项摘要" if finished else '真实测试中断，已有结果已保留' if blocked else '百炼服务已恢复，正在继续全自动生成'
detail = ('独立内容验收通过。' if accepted else '独立核查仍发现问题，详见内容核查报告。' if audit else '正在进行独立内容核查。') if finished else (error or '查看任务记录中的具体原因。') if blocked else '四份资料已完成识别、独立录音转写和自动校对；目前正在补查相关原图、核验图示并逐组生成和检查卡片。'
if stopped:
    headline = '已停止付费测试，新版安装包已就绪'
    detail = '根据你的费用反馈，已关闭本次私有测试进程和私有库自动处理，当前新增付费任务为0。128个已返回阶段结果保留，最后一个未返回请求的费用仍记为未知。0.3.46未完成整课生成，不将旧版笔记当作新版结果；不再继续付费试跑。'
changes = '无歧义引文字段兼容与少量错误分类定向修复；审查重复正文精简；公共证据与原生搜索结果按当日、提取策略和请求复用；具体属性缺证据时有限换源；处理说明在专业核验前移入历史；同时间戳连续版本正确替换；正文与校对记录分离；长短资料统一按课堂单元处理；独立录音旁证；局部参考检索；结构化原图观察及独立核图；已核验图中坐标、计量及pH标注保留；补缺只发送当前卡片的缺口；普通来源审查保留独立模型、关闭长思考，已返回截断回复最多补取一次；独立科学风险扫描及联网核验保留；同卡同一错误的关联修正须全部独立检查通过才采用；摘要从终稿提取；相同输入阶段复用和中断用量恢复。应用不设月用量限额。'
tests = f"{release['nodeTests']}项Node＋{release['pythonTests']}项Python回归通过。打包程序的自动导入至卡片、未变更输入复用、批注保留、关联删除、导出及重启检查通过。成品流程检查使用离线模型替身，真实专业内容尚未通过完整验收。"
sources = f"原录音95分35秒，235段转写覆盖到末尾；Word20段、教材17页、课件84页。原文件哈希未变：{unchanged}。正式资料库未写入；没有来源人工确认、预写核验答案或人工改写笔记。"
accounting = f"累计已回报{usage['currentKnownTokens']:,}个token，包含失败或放弃的开发候选。另有{len(usage['unknown'])}个任务含未知用量/费用（包括运行中任务），不能记为免费。语音回报计费5360秒，与实际时长分开记录。缓存token包含在输入中；复用结果原调用仍计在原任务。未查询云账单。"
workflow = usage.get('reconstructedFinalWorkflow', {})
comparison = f"当前最终流程按精确请求去重重构为{workflow['knownTokens']:,}个已知token；这不是另做一次冷启动，也不是此次续跑新增实扣。是否达到减量目标与内容验收见本轮核查报告。" if workflow.get('comparisonEligible') else '最终流程未完成，不宣称完整token节省率。'
note = '离线字符对照：课堂正文31629字符和235段录音覆盖未减少，后续课堂附加信息128525降至7065字符。这是字符数，不是token节省率。约40%减量目标尚未达成验收；新增参考页仅更新受影响单元、独立逐断言覆盖检查及第二节新课留出测试也尚未完成。'
text = f"# {release['version']} 实施与验证状态\n\n{headline}。{detail}\n\n{changes}\n\n{tests}\n\n{sources}\n\n{accounting}\n\n{comparison}\n\n{note}\n\n安装包：{release['installer']}\nSHA256：{release['sha256']}\n"
(verification / '实施结果与真实验证状态.md').write_text(text, encoding='utf8')
e = html.escape
sections = [('应用修改', changes), ('工程检查', tests), ('四份原始资料', sources), ('当前用量，含开发试验', accounting + comparison), ('比较限制', note)]
spend = read(root / 'verification/real-lesson-v0337/validation-spend-v0346.json', {})
if spend:
    started_local = datetime.fromisoformat(spend['invocationStarted'].replace('Z', '+00:00')).astimezone(timezone(timedelta(hours=8))).strftime('%Y-%m-%d %H:%M')
    inflight = '在途请求尚未计入。' if running else '当前没有运行中的付费任务。'
    sections.insert(0, ('本次授权续跑的新增费用', f"本次从北京时间 {started_local} 开始，已返回用量按应用标价估算约 {spend['estimatedRmb']:.2f} 元；尚有 {spend.get('unreportedBatches', 0)} 个已记录未上报用量的阶段。{inflight}它不是阿里云实扣账单，也不包含此前的开发试跑。仅本次测试在新增估算接近28元时停止，应用没有新增用量限制。"))
links = '<p><a href="../real-lesson-v0337/笔记预览.html">查看自动生成笔记</a> · <a href="../real-lesson-v0337/本轮内容核查报告.html">查看内容核查</a></p>' if finished else ''
page = f'''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{release['version']} 实施与验证</title><style>*{{box-sizing:border-box}}body{{margin:0;background:#e5e9ee;color:#263443;font:16px/1.85 "Microsoft YaHei",sans-serif}}main{{max-width:1080px;margin:36px auto;padding:0 24px 60px}}section{{background:#f8fafc;border:1px solid #cdd5df;border-radius:16px;padding:24px 30px;margin:22px 0;box-shadow:5px 7px 20px #cbd2dc}}h1{{font-size:30px}}h2{{font-size:20px;color:#604798}}a{{color:#604798}}small{{display:block;overflow-wrap:anywhere;color:#637185}}.button{{display:inline-block;background:#604798;color:white;border-radius:9px;padding:10px 20px;text-decoration:none}}.status{{border-left:6px solid #a37c24;background:#fffbef}}</style><main><h1>{release['version']} 质量修复与用量减量</h1><section class="status"><h2>{e(headline)}</h2><p>{e(detail)}</p>{links}</section>''' + ''.join(f'<section><h2>{e(title)}</h2><p>{e(body)}</p></section>' for title, body in sections) + f'''<section><h2>安装包和记录</h2><a class="button" href="../../release/v{release['version']}/NoteAssistant-{release['version']}-Setup.exe">下载{release['version']}安装包</a><small>SHA256：{release['sha256']}</small><p><a href="../../verification/implementation-20261017/实施结果与真实验证状态.md">实施记录</a> · <a href="../../verification/implementation-20261017/token-comparison.json">逐任务用量</a></p></section></main></html>'''
out = root / 'output/implementation-20261017'
out.mkdir(parents=True, exist_ok=True)
(out / '实施结果与用量报告.html').write_text(page, encoding='utf8')
print(json.dumps(status, ensure_ascii=False))
