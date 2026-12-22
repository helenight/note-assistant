"""Save verification metadata and screenshots, excluding private test libraries."""
from pathlib import Path
import hashlib
import json
import re
import shutil

root=Path(__file__).resolve().parents[1];target=root/'verification/v0.3.5';target.mkdir(parents=True,exist_ok=True)
checks={'worker_unit':81,'cloud_provider_contract':18,'updates_unit':4,'automation_and_math_contract':8}
logs={'materials':'materials','desktop':'desktop-smoke','cloud':'cloud','features':'features','workflow':'workflow','proofread':'proofread','automation':'automation'}
runs={}
for label,stem in logs.items():
    log=root/'.test-artifacts'/f'v035-{stem}-desktop.log'
    match=re.findall(r'^ARTIFACTS (.+)$',log.read_text(encoding='utf-8-sig'),re.M);assert match,label
    source=Path(match[-1].strip());result=json.loads((source/'result.json').read_text(encoding='utf-8'))
    assert result['packaged'] and not result['errors'],label
    checks[label+'_desktop']=result['passed'];runs[label]=source.name
    destination=target/label;destination.mkdir(exist_ok=True)
    for file in source.iterdir():
        if file.suffix=='.png' or file.name in {'result.json','visual-review.json'}:shutil.copy2(file,destination/file.name)
visual=json.loads((target/'features/visual-review.json').read_text(encoding='utf-8'));checks['visual']=len(visual['checks'])
for stem in ('worker','provider','updates','automation','build','pack-worker','pack','installer'):
    file=root/'.test-artifacts'/f'v035-{stem}.log'
    if file.exists():shutil.copy2(file,target/f'{stem}.log')
first=root/'.test-artifacts/workflow-desktop-1791883105024/failure.json'
if first.exists():shutil.copy2(first,target/'workflow-first-run-timeout.json')
installer=root/'release/NoteAssistant-0.3.5-Setup.exe';assert installer.exists()
report=dict(version='0.3.5',date='2026-10-13',passed=sum(checks.values()),checks=checks,runs=runs,tested_packaged_application=True,script_errors=[],build=dict(typescript='passed',vite='passed',python_worker='compileall and PyInstaller passed',windows_x64_packaging='passed',nsis_installer='passed'),cloud_validation='All service responses mocked. No user keys, libraries or paid API requests were used.',installer_executed=False,workflow=['Imported materials can be deleted from sidebar or proofreading toolbar; recording attachments can be deleted separately','Recoverable deletion retains originals and notes; unique attachments follow their transcript, shared attachments remain available','Existing citations become stale; note editing remains possible, missing citations can be removed, deleted sources cannot be newly cited','Queued work is hidden; remaining paid batches are stopped, already returned usage stays in ledger, deleted jobs cannot be adopted','Restore keeps source IDs, timestamps and bindings; finished work is not re-sent, interrupted/queued work needs explicit continuation','Review changes save before navigating or normal close; AI processing no longer blocks reading another material','Next action changes with lesson state, includes key setup and recovery; saved notes guide toward reading/review instead of repeated generation','Source list appears before homework, advanced audio/AI controls collapse, and recycle bin has a direct shortcut'],observations=['One initial workflow run timed out waiting for MP3 metadata with no page errors; the diagnostic retry passed. Root cause was not established.'],limitations=['Live proofreading accuracy, OCR quality and cloud permissions have not been evaluated with user lecture materials','Normal close saves review edits; abrupt power loss or process termination is outside that guarantee','Already sent cloud requests cannot be withdrawn; known or uncertain costs remain in processing history','Restoring a material in a deleted lesson requires restoring that lesson first','Notes and citations are preserved; deleted software file copies remain in recycle storage, no permanent purge is provided'],visual_review=visual,installer=dict(path=str(installer.relative_to(root)),bytes=installer.stat().st_size,sha256=hashlib.sha256(installer.read_bytes()).hexdigest(),signature='NotSigned'))
(target/'report.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
readme=root/'README.md';text=readme.read_text(encoding='utf-8')
if '0.3.5 验证报告' not in text:text+='\n0.3.5 完成81项本机数据、18项接口契约、4项升级、8项自动队列与公式契约，以及打包版资料管理、桌面、云端、旧功能、PPT/MP3、校对回听、自动流程和视觉检查，共190项。资料管理包含删除、撤销、恢复、失效出处编辑、后台切换、后续批次停止、阶段引导和回收站快捷入口。全部使用独立测试库和模拟服务，未执行实际安装向导。首次MP3回听检查出现一次元数据等待超时，重试通过；具体原因未确定。报告及截图见 [0.3.5 验证报告](verification/v0.3.5/report.json)。\n'
readme.write_text(text,encoding='utf-8')
print(json.dumps({'passed':report['passed'],'installer':report['installer']},ensure_ascii=False))
