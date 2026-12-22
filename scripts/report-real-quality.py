"""Render independent QA, never rewrite the application's generated notes."""
import html, json
from pathlib import Path

root = Path(__file__).resolve().parents[1]
out = root / 'output/real-lesson-v0337'
audit_dir = root / 'verification/real-lesson-v0337'
read = lambda p, default=None: json.loads(p.read_text(encoding='utf8')) if p.exists() else default
generation = read(out / 'generation-report.json')
checks = read(audit_dir / 'independent-checks.json')
semantic = read(audit_dir / 'semantic-review.json', {})
if semantic.get('version') != generation['version']:
    raise SystemExit('Independent semantic review does not match the current generation version.')
notes = read(out / 'notes-result.json')
usage = read(root / 'verification/implementation-20261017/token-comparison.json')
verification = notes.get('professionalVerification', {})
risks = notes.get('quality', {}).get('scientificDoubts', {}).get('risks', [])
by_key = {b['key']: b for b in notes['blocks']}
e = html.escape
pending = ''.join('<li><b>'+e(by_key.get(r['cardKey'], {}).get('title', r['cardKey']))+'</b>：'+e(r.get('concern') or r.get('quote') or r.get('issueType', '待核验'))+'</li>' for r in risks)
issues = ''.join('<li><b>'+e(item['title'])+'</b>：'+e(item['detail'])+(' <a href="'+e(item['source'])+'">核查依据</a>' if item.get('source') else '')+'</li>' for item in semantic.get('issues', []))
fixed = ''.join('<li>'+e(text)+'</li>' for text in semantic.get('improvements', []))
workflow = usage.get('reconstructedFinalWorkflow', {})
result = semantic.get('contentAcceptance', 'awaiting-independent-review')
spend = read(audit_dir / 'validation-spend-v0346.json', {})
spend_text = (f"此次授权续跑的新增费用按已返回用量估算约 {spend['estimatedRmb']:.2f} 元；未回报阶段 {spend.get('unreportedBatches', 0)} 个。该数不包含先前测试，也不是阿里云实扣账单。" if spend else '本次新增费用请查看实施报告。')
label = '本轮仍未通过完整内容验收' if result != 'passed' else '本轮内容检查通过（仅限本课）'
page = f'''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{generation['version']} 本轮内容核查</title><style>*{{box-sizing:border-box}}body{{margin:0;background:#e5e9ee;color:#263443;font:16px/1.85 "Microsoft YaHei",sans-serif}}main{{max-width:1100px;margin:36px auto;padding:0 24px 65px}}section{{background:#f8fafc;border:1px solid #cdd5df;border-radius:15px;padding:24px 30px;margin:22px 0}}h1{{font-size:29px}}h2{{font-size:20px;color:#604798}}li{{margin:10px 0}}a{{color:#604798}}.status{{border-left:6px solid #ad7a29;background:#fff9ed}}small{{color:#637185}}.numbers{{font-weight:bold}}</style><main><h1>{generation['version']} 原课自动笔记核查</h1><section class="status"><h2>{label}</h2><p>程序自动完成了 {generation['cards']} 张卡片、{generation['summary']} 项摘要和 {checks['links']} 条关联。0 次资料人工确认，0 次预写核验答案，0 次手工改写笔记。生成成功与内容验收分别记录。</p><p><a href="笔记预览.html">查看应用生成原稿</a> · <a href="跨膜运输·应用自动生成原稿.docx">Word</a> · <a href="跨膜运输·应用自动生成原稿.pdf">PDF</a> · <a href="课程导图·跳转本次卡片.mm">FreeMind</a></p></section><section><h2>已经核实的改善</h2><ul>{fixed}</ul></section><section><h2>独立核查仍发现的问题</h2><ul>{issues}</ul><p>这些是独立审查结果，没有作为答案传给本轮生成器，也没有直接改写笔记。</p></section><section><h2>专业核验的实际结果</h2><p>本轮程序标记 {verification.get('requested', 0)} 项，自动完成 {verification.get('resolved', 0)} 项，仍有 {verification.get('remaining', len(risks))} 项。另有 {verification.get('excludedMetaRisks', 0)} 项过程说明移入本地记录，没有算作专业疑点已解决。疑点数包含重复表述与可能误报，不能简单等同于不同专业错误的数量。未解决内容不应作为确定结论。</p><details><summary>逐项查看仍未解决的记录</summary><ul>{pending}</ul></details></section><section><h2>来源、摘要与关联</h2><p>{checks['classroomCards']}/{checks['cards']} 张卡片具备课堂出处；无效来源 {len(checks['invalidSources'])} 项，失效关联 {len(checks['missingLinkTargets'])} 项。课堂来源正文 {checks['classroomCharacters']} 字符，混入旧AI日志 {checks['inlineAILogs']} 处。四份原始文件哈希未改，正式用户资料库未写入。</p><p>摘要按终稿内容哈希检查同步；是否简洁、是否误选引导语和是否排除存疑结论另行核对。机器“细节覆盖”统计依赖逐字锚点，包含重复图例、已排除的范围和等价表述，不能用它直接宣称遗漏了多少个知识点。</p></section><section><h2>实际用量与比较口径</h2><p class="numbers">本轮开发及真实试验累计已回报：{usage['currentKnownTokens']:,} token。</p><p>旧次已知用量为2,960,271。累计包括已失败、放弃的开发候选，不隐藏试验消耗；另有{len(usage['unknown'])}个任务包含未回报用量/费用，不能记作零。语音按秒另计；未查询云账单。</p><p>仅按当前最终任务的精确请求指纹去重，连同本批资料处理已知用量重构：{workflow.get('knownTokens', 0):,} token。这不是另做一次全新冷启动测试，也不是此次续跑新增实扣。供应商缓存token仍在输入中，本地复用不再提交请求。<b>没有以暖缓存的零新增调用冒充首次处理节省率。</b></p><p>{e(semantic.get('tokenVerdict', '40%减量目标尚未验收。'))}</p></section><section><h2>复查记录</h2><p><a href="../../verification/real-lesson-v0337/semantic-review.json">独立内容记录</a> · <a href="../../verification/real-lesson-v0337/independent-checks.json">结构检查</a> · <a href="../../verification/implementation-20261017/token-comparison.json">逐任务用量</a> · <a href="../implementation-20261017/实施结果与用量报告.html">实施说明与安装包</a></p><small>完成时间：{e(generation['completedAt'])}（UTC；北京时间加8小时）。本课结果不能代替第二节新课的留出验证。</small></section></main></html>'''
page = page.replace('<h2>实际用量与比较口径</h2>', '<h2>实际用量与比较口径</h2><p>'+e(spend_text)+'</p>')
(out / '本轮内容核查报告.html').write_text(page, encoding='utf8')
generation['contentAcceptance'] = result
generation['independentAudit'] = str(audit_dir / 'semantic-review.json')
(out / 'generation-report.json').write_text(json.dumps(generation, ensure_ascii=False, indent=2), encoding='utf8')
print(json.dumps(dict(version=generation['version'], result=result, cards=generation['cards'], remaining=verification.get('remaining'), cumulativeKnownTokens=usage['currentKnownTokens'], reconstructedWorkflowKnownTokens=workflow.get('knownTokens')), ensure_ascii=False))
