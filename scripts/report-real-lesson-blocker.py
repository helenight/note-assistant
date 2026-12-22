"""Record the external blocker without changing any generated note content."""
import hashlib
import json
from datetime import datetime, timezone
from html import escape
from pathlib import Path

root = Path(__file__).resolve().parents[1]
out = root / 'output/real-lesson-v0319'
audit = root / 'verification/real-lesson-v0319'
report = json.loads((out / 'generation-report.json').read_text(encoding='utf8'))
exports = list(out.glob('跨膜运输·应用自动生成原稿.*'))
digests = {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in exports}
issues = [
    '曲线图仍有错误估读参数，缺少完整坐标轴说明；新原图复核尚未成功运行。',
    'ABC卡片混入未在课堂展开的肿瘤治疗机制，BR卡片扩写整张论文图的药物剂量及多面板结果。',
    '转胞吞实例未保留乳鼠的物种限定；钙泵卡片遗漏对应课件的关键功能计量。',
]
status = {
    'checkedAt': datetime.now(timezone.utc).isoformat(),
    'implementationVersion': '0.3.29',
    'savedNoteVersion': report['version'],
    'savedCards': report['cards'],
    'savedSummaryItems': report['summary'],
    'savedNoteAcceptance': 'failed',
    'rerunStatus': 'blocked_by_provider_billing',
    'providerCode': 'Arrearage',
    'providerHttpStatus': 400,
    'firstFailedStage': '独立复核课堂范围与专业表述（1/6组）',
    'newNoteEditionProduced': False,
    'manualSourceConfirmations': 0,
    'manualNoteEdits': 0,
    'knownUnresolvedContentIssues': issues,
    'tests': {'node': 140, 'python': 227, 'packagedMockFlow': 10, 'pdfRecovery': 3},
    'testsAreContentAcceptance': False,
    'originalExportHashes': digests,
    'installerSha256': hashlib.sha256((root / 'release/v0.3.29/NoteAssistant-0.3.29-Setup.exe').read_bytes()).hexdigest(),
    'resumeRunner': 'scripts/continue-real-lesson-v0329.cjs',
}
report.update(contentAcceptance='failed', latestAttempt=status)
for folder in [out, audit]:
    (folder / 'generation-report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf8')
    (folder / 'run-status.json').write_text(json.dumps(status, ensure_ascii=False, indent=2), encoding='utf8')

rows = [
    ('图表细节', '直接对原PDF图像读取坐标、图例和定性趋势；文字层无法核验的标签再对图核验。图形步骤不能自由扩写笔记或估算未标参数。', '本地回归通过；真实图表复核受阻'),
    ('课堂范围', '按卡片检索相关录音及课堂原文，课件与教材分层；教材仅提供已引用摘录，限制整章扩写和种属泛化。', '本地回归通过；真实范围复核受阻'),
    ('摘要截断与同步', '终稿完成后逐卡选取完整原句；保存正文指纹，后续终稿更动时同步，拒绝半句、半公式及不受来源支持的改写。', '本地回归通过；已有稿24项对应24张；新终稿尚未产生'),
    ('错误提示', '识别百炼Arrearage账户状态，明确告知余额或欠费问题；保留已完成结果，不作为临时网络故障自动重试。', '已用真实错误建立回归并通过'),
]
table = ''.join('<tr>' + ''.join('<td>' + escape(v) + '</td>' for v in row) + '</tr>' for row in rows)
document = '''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>本轮修复与重跑状态</title><style>body{margin:0;background:#e8edf2;color:#293746;font:16px/1.8 "Microsoft YaHei",sans-serif}main{max-width:1040px;margin:32px auto;padding:32px;background:white;border:1px solid #cbd3df;border-radius:16px}h1{font-size:27px}h2{font-size:20px;margin-top:30px}p{margin:10px 0}a{color:#604397}.status{padding:20px;background:#fff5e9;border:1px solid #e3c299;border-radius:10px}.scroll{overflow:auto}table{border-collapse:collapse;font-size:14px;width:100%}th,td{border:1px solid #d5dce6;padding:11px;vertical-align:top;text-align:left}th{background:#f2eff7}small{color:#627180}code{font-size:13px;overflow-wrap:anywhere}@media(max-width:700px){main{margin:10px;padding:18px}table{min-width:700px}}</style><body><main>'''
document += '<small>学习笔记助手 0.3.29 · 实际复测状态</small><h1>本地修复已测试，真实复测尚未完成</h1>'
document += '<div class="status"><strong>百炼返回 Arrearage（HTTP 400）。</strong><p>此次自动复核在第一组请求处被云端拒绝，尚未产生替代笔记。依据<a href="https://help.aliyun.com/zh/model-studio/error-code#overdue-payment">百炼官方说明</a>，该错误表示API Key所属账户欠费或服务账户状态异常。请在阿里云核对余额、欠费及所用密钥所属账户，服务恢复后继续。</p><p>没有新增软件用量限制，没有人工确认来源或改写笔记。</p></div>'
document += '<h2>已修改的处理流程</h2><div class="scroll"><table><tr><th>问题</th><th>修改</th><th>验证范围</th></tr>' + table + '</table></div>'
document += '<h2>当前稿件为什么不能算完成</h2><p>目前保存的是0.3.27自动稿：24张卡片、24项摘要。摘要与卡片对应，并不表示正文内容已合格。独立阅读仍发现：</p><ul>' + ''.join('<li>' + escape(v) + '</li>' for v in issues) + '</ul>'
document += '<p><a href="笔记预览.html">查看这份未通过验收的实际原稿</a>。原稿没有因本报告被人工修改；当前稿件不能当作0.3.29修复后的输出。</p>'
document += '<h2>本地验证</h2><p>140项服务与逻辑检查、227项本机处理检查、10项安装版模拟完整流程、3项PDF中断恢复通过。模拟测试不调用百炼，不证明真实课堂内容已准确生成。</p><p>安装包已构建，未安装；正式课程库与四份用户原文件未改动。</p>'
document += '<h2>恢复后的执行方式</h2><p>保留四份资料已完成的识别与录音235段独立转写。恢复后运行新的自动复核、原图验证、局部科学疑点检查及终稿摘要；不人工确认、不手工修改卡片。完成后再逐项对照原课堂与课件图检查，并提供应用原稿。</p>'
document += '<p><a href="../../release/v0.3.29/NoteAssistant-0.3.29-Setup.exe">0.3.29 安装包</a>　·　<a href="run-status.json">可追溯运行记录</a></p><small>安装包SHA256：<code>' + status['installerSha256'] + '</code></small></main></body></html>'
(out / '本轮运行状态.html').write_text(document, encoding='utf8')
assert all(hashlib.sha256((out / name).read_bytes()).hexdigest() == digest for name, digest in digests.items())
print(json.dumps({'version': '0.3.29', 'rerunStatus': status['rerunStatus'], 'exportsUnchanged': True}, ensure_ascii=False))
