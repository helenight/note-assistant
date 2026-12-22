"""Publish an independent audit; never alter application notes or generation inputs."""
import hashlib
import json
from pathlib import Path

root = Path(__file__).resolve().parents[1]
out = root / 'output/real-lesson-v0337'
audit = root / 'verification/real-lesson-v0346-audit'
notes_path = out / 'notes-result.json'
notes = json.loads(notes_path.read_text(encoding='utf8'))
assert json.loads((out / 'generation-report.json').read_text(encoding='utf8'))['version'] == '0.3.46'
spend = json.loads((root / 'verification/real-lesson-v0337/validation-spend-v0346.json').read_text(encoding='utf8'))
review = dict(
    version='0.3.46', contentAcceptance='issues-found', reviewedAllCards=40, reviewedAllSummaries=40,
    manualNoteEdits=0, paidAiCallsByAuditor=0, generationInputsModified=False,
    improvements=[
        '全自动流程完成并保存40张卡片、40项摘要和126条有效关联；40张卡片均有课堂出处，原文件哈希未改。网络中断后复用215个已完成阶段，没有重新识别四份资料。',
        '此前缺少的AQP7/AQP8与尿素、甘油的例子，以及uniport只运输一种溶质的定义，已进入终稿。',
        'C30/C31同一发动蛋白ATP/GTP问题自动修正了两处；另确认保留一处穿胞运输定义。这是3条记录，不是3个不同专业问题全部解决。',
        '初稿中的额外网格蛋白分子量和BRI1完整实验图注被独立审查删除；C5图示说明不再以“图右侧标注”断句结尾。',
        '40条摘要均与终稿哈希相符，未发现句中截断或残缺表格。C38摘要保留ER至Golgi再至质膜的运输路径，C40摘要没有带入错词校对日志。'
    ],
    issues=[
        dict(title='仍有明确课堂内容被误删', detail='C18的乌本苷/哇巴因抑制作用在初稿中存在，却被stage226审查以“课堂未提及”为由删除。原录音转写2635.8–2710.0秒的“物本干”与课件第44页“乌本苷抑制钠钾泵的运转”对应。未正确综合辨音和课件，造成终稿遗漏。'),
        dict(title='图表细节仍缺失', detail='C20没有保留课件第50页肌质网钙泵模型中的每ATP转运两个Ca²⁺、10个跨膜螺旋和N/P/A位点。C13保留了GLUT曲线坐标及Km标记，却没有完整说明GLUT1趋于饱和、与GLUT2曲线的差别。C33/C34原有的IgG/Fc受体转运图说明也在后续审查中被删至主要剩pH标注。不能称图表问题已解决。'),
        dict(title='17条专业核验记录中仍有14条未解决，且包含误报', detail='自动纠正2处、确认保留1处，剩余14条包含同一Asn问题的重复记录，也包括将“十几个”与19判成冲突等误报。因此14不是14个独立科学错误。Asn电荷、Delta膜结合属性、氰化物因果归属等实质问题仍留在正文中。', source='https://pmc.ncbi.nlm.nih.gov/articles/PMC2234115/'),
        dict(title='融合与破裂的矛盾被识别，但未自动纠正', detail='C38先说囊泡与质膜融合，后说“小泡破了”。原课堂英文录音5589.16–5616.8秒明确描述与质膜融合；程序本轮标出了疑点，但检索到的是Smoothened向纤毛膜侧向运输的论文，不能支持该处纠正。原错误仍保留。'),
        dict(title='图示的适用范围仍被泛化，另有遗漏的科学风险', detail='C24仍将原核ABC统一描述为向内运，C16/C17仍把P型泵亚基数量作宽泛概括；C10仍把简单扩散与被动运输并列并声称后者需要蛋白。C2的钠钾通道均导致内流和C25将离子梯度能量一概归于ATP，也未充分区分适用范围。原核ABC存在外排结构的原始研究，因此相关表格不宜作一般规律背诵。', source='https://hoffman.cm.utexas.edu/courses/dawson_crystal_2006.pdf'),
        dict(title='正文仍夹有校对过程，摘要信息选择仍不理想', detail='C40正文保留“一批去东方/软件大分子”的转写纠错注释，但摘要已排除。C10摘要只有回顾导语，C31摘要主要复述网格蛋白装配而非发动蛋白，C34摘要未呈现穿胞运输机制。多个卡片保留裸露的L/R/W编号；长卡预览中部分公式旁还残留Markdown加粗星号。摘要同步、公式解析和跳转检查通过，不等于复习质量或全部显示细节已经合格。'),
        dict(title='联网检索相关性仍是瓶颈', detail='真实回执中出现与钠钾泵频率无关的显微镜论文、与F型泵分类无关的NADH脱氢酶论文、与V型泵酸化无关的水解酶定位论文。部分模型把“没有反证”误当保留依据，后续支持性检查拒绝这些结论是必要的，不能靠放松证据门槛消除疑点。stage271还记录了一次可选核验调用未返回可用结果。')
    ],
    scopeReview='逐卡阅读并对照独立课堂40主题清单、原转写、录音转写及关键课件原图。主要主题均有对应卡片，但明确细节遗漏仍在；未发现此前已点名的髓鞘、囊性纤维化或具体化疗扩写回流。C35未讲完整实验图注被删除是合理收缩，不计为课堂遗漏。图示范围泛化和未解决专业错误仍使严格内容验收不通过。',
    tokenVerdict='最终流程按精确请求去重重构为2,609,549个已知token，对比旧次2,960,271约低11.85%；有未知用量且内容未通过，不是同等质量的节省率。没有达成40%减量验收。本次授权续跑已回报新增1,266,807个token，估算18.95元，另2次请求费用未知；当前付费任务为0。',
    newlyReportedTokens=spend['promptTokens']+spend['completionTokens'], estimatedNewRmb=spend['estimatedRmb'], unknownNewRequests=spend['unreportedBatches'],
    fullReport='verification/real-lesson-v0346-audit/独立内容审计.md', notesResultSHA256=hashlib.sha256(notes_path.read_bytes()).hexdigest(),
    auditMethod='Read all 40 initial card bodies, inspect complete post-review changes and final summaries, verify original slide images and source time ranges. Audit findings were never fed to the generator.'
)
for p in [audit/'semantic-review.json',root/'verification/real-lesson-v0337/semantic-review.json']:
    p.write_text(json.dumps(review,ensure_ascii=False,indent=2),encoding='utf8')
lines=['# v0.3.46 独立内容审计','', '本轮生成流程完成，完整内容验收未通过。笔记正文未经审计者改写；此次审计没有调用阿里云，也没有提供核验答案。','', '## 已验证改善','']
lines += ['- '+s for s in review['improvements']]
lines += ['', '## 剩余问题','']
for n,item in enumerate(review['issues'],1):
    lines += [f"### {n}. {item['title']}",'',item['detail'] + (f" [核查依据]({item['source']})" if item.get('source') else ''),'']
lines += ['## 范围与检查限制','',review['scopeReview'],'','程序的549条细节锚点中260条逐字匹配，不应据此断言遗漏289个知识点：其中包含重复图例、合理排除内容及等价表述。上面只列独立核实的问题。','', '## 费用与停止状态','',review['tokenVerdict'],'','估算不是阿里云实扣账单，未知请求不能记作零，也未声称总账单已经对清。私有测试进程已关闭，私有库自动处理已关闭，正式用户库未修改。不会再自动启动付费重跑。','', '## 后续优先修复方向（本次未启动新一轮付费验证）','','1. 删除课堂内容前同时检查独立录音、同音术语和已匹配课件，保护可证实的课堂事实。','2. 将图中计量、坐标、趋势与机制路径纳入不可被后续概括丢弃的结构字段，并进行本地存在性复核。','3. 对检索结果先判定对象和属性是否相符；拒绝不相关论文，避免为明显误报和同一问题重复付费。','4. 用这些真实回执做离线回放，先修复失败样本，再评估是否需要极小范围云端验证；不直接再跑整节课。','','原稿SHA256：'+review['notesResultSHA256']]
(audit/'独立内容审计.md').write_text('\n'.join(lines),encoding='utf8')
print(json.dumps(dict(version=review['version'],accepted=False,cards=40,summary=40,issueGroups=len(review['issues']),estimatedNewRmb=spend['estimatedRmb'],unknownNewRequests=spend['unreportedBatches']),ensure_ascii=False))
