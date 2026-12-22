"""Archive the completed 0.3.3 packaged runs, without their keys or libraries."""
from pathlib import Path
import hashlib
import json
import shutil

root=Path(__file__).resolve().parents[1]
target=root/'verification/v0.3.3';target.mkdir(parents=True,exist_ok=True)
runs=dict(desktop='desktop-1791735651347',cloud='cloud-desktop-1791735660331',features='features-desktop-1791735685159',workflow='workflow-desktop-1791735707550',proofread='proofread-desktop-1791735608557')
counts={};script_errors=[]
for label,name in runs.items():
    source=root/'.test-artifacts'/name
    result=json.loads((source/'result.json').read_text(encoding='utf-8'))
    assert result['packaged'] and not result['errors'],(label,result)
    counts[label]=result['passed'];script_errors+=result['errors']
    output=target/label;output.mkdir(exist_ok=True)
    for file in source.iterdir():
        if file.suffix=='.png' or file.name in {'result.json','visual-review.json'}:shutil.copy2(file,output/file.name)
for stem in ['worker','provider','updates']:
    shutil.copy2(root/'.test-artifacts'/f'v033-{stem}.log',target/f'{stem}.log')
visual=json.loads((target/'features/visual-review.json').read_text(encoding='utf-8'))
installer=root/'release/NoteAssistant-0.3.3-Setup.exe'
assert installer.exists()
checks=dict(worker_unit=54,cloud_provider_contract=17,updates_unit=4,desktop=counts['desktop'],mock_cloud_desktop=counts['cloud'],features_desktop=counts['features'],workflow_desktop=counts['workflow'],proofread_desktop=counts['proofread'],visual=len(visual['checks']))
report=dict(version='0.3.3',date='2026-10-12',passed=sum(checks.values()),checks=checks,build=dict(typescript='passed',vite='passed',python_worker='rebuilt with PyInstaller',windows_x64_packaging='passed',nsis_installer='passed'),tested_packaged_application=True,script_errors=script_errors,cloud_validation='All provider responses mocked. No real user keys or paid service requests. Live recognition/proofreading accuracy and account permissions not verified.',installer_executed=False,workflow=['All AI actions have persisted stages and elapsed time; batch tasks report actual completed batches, including after closing the dialog','AI proofreading anchors preserve repeated words and Unicode positions; draft never silently overwrites source text','Per-item and bulk acceptance/ignore, unresolved flags, version conflicts and confirmed-only note generation','SRT/VTT retain decimal and hour timestamps, explicitly bind to this lesson recording, seek and pause at each segment end','Manual transcript times, audio/text bulk review, source/time preservation after AI organization and restart','Original PPT/MP3, source references, exports, homework, highlight and version workflows remain available'],limitations=['Timestamp-free TXT/Word requires manual alignment; automatic forced alignment is not implemented','Model confidence is a suggestion, and professional content requires human review','The installer was built but not executed during tests'],visual_review=visual,installer=dict(path=str(installer.relative_to(root)),bytes=installer.stat().st_size,sha256=hashlib.sha256(installer.read_bytes()).hexdigest(),signature='NotSigned'))
(target/'report.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
path=root/'README.md';text=path.read_text(encoding='utf-8').replace('录音需为可读取时长的标准M4A','录音需为可读取时长的标准M4A或MP3')
if '0.3.3 通过54项' not in text:text+='\n0.3.3 通过54项本机数据测试、17项接口契约测试、4项升级测试、14项打包桌面、9项模拟云端、11项旧功能、9项PPT/MP3工作流、9项逐段回听与预校对流程和5项视觉检查，共132项。覆盖所有AI阶段和真实批次计数、重复词定位及Unicode偏移、建议接受/忽略与待确认、冲突原子性、SRT/VTT精确时间、绑定录音回听与段末暂停、手动时间、分点后对应关系和重启保存。云端仍为模拟响应，安装向导未在测试中执行。记录和截图见 [0.3.3 验证报告](verification/v0.3.3/report.json)。\n'
path.write_text(text,encoding='utf-8')
print(json.dumps({'version':report['version'],'passed':report['passed'],'installer':report['installer']},ensure_ascii=False))
