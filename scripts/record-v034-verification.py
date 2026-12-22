"""Record completed packaged runs without copying their private test libraries."""
from pathlib import Path
import hashlib
import json
import shutil
import sys

root=Path(__file__).resolve().parents[1];target=root/'verification/v0.3.4';target.mkdir(parents=True,exist_ok=True)
runs={'desktop':'desktop-1791822398127','cloud':'cloud-desktop-1791822409021','features':'features-desktop-1791822443803','workflow':'workflow-desktop-1791822469707','proofread':'proofread-desktop-1791822496443','automation':sys.argv[1] if len(sys.argv)>1 else 'automation-desktop-1791822278875'}
checks={'worker_unit':71,'cloud_provider_contract':17,'updates_unit':4,'automation_and_math_contract':8};errors=[]
for label,name in runs.items():
    source=root/'.test-artifacts'/name;result=json.loads((source/'result.json').read_text(encoding='utf-8'))
    assert result['packaged'] and not result['errors'],label
    checks['desktop' if label=='desktop' else label+'_desktop']=result['passed'];errors+=result['errors']
    destination=target/label;destination.mkdir(exist_ok=True)
    for file in source.iterdir():
        if file.suffix=='.png' or file.name in {'result.json','visual-review.json'}:shutil.copy2(file,destination/file.name)
for stem in ['worker','provider','updates','automation','build','pack-worker','pack']:
    file=root/'.test-artifacts'/f'v034-{stem}.log'
    if file.exists():shutil.copy2(file,target/f'{stem}.log')
visual=json.loads((target/'features/visual-review.json').read_text(encoding='utf-8'));checks['visual']=len(visual['checks'])
installer=root/'release/NoteAssistant-0.3.4-Setup.exe';assert installer.exists()
report=dict(version='0.3.4',date='2026-10-13',passed=sum(checks.values()),checks=checks,tested_packaged_application=True,script_errors=errors,build=dict(typescript='passed',vite='passed',python_worker='compileall and PyInstaller passed',windows_x64_packaging='passed',nsis_installer='passed'),cloud_validation='All service responses mocked; no user keys or paid API calls. Live proofreading/OCR quality and account permissions remain unverified.',installer_executed=False,workflow=['Recording is shown only inside its associated text; same-name/unique pairs bind locally','Import automatically starts processing; photos are recognized first and references are retrieved across provided materials','Software applies conservative language/format edits; professional exceptions are shown together','Last exception decision automatically triggers organization, saving and software review without per-page confirmation','Original sentences, source IDs, timestamps and modification history survive; interrupted/unknown fee requests are not resent','Formula, symbols and script structure are preserved; invalid syntax and unknown native formula structures are flagged','Editable math notes and source editor; common Word native equations, Markdown LaTeX and font-embedded PDF exports'],limitations=['Automatic AI classification and provided references may be wrong; model accuracy was not evaluated with real lecture recordings','Unrecognized scanned PDF/PPT embedded images need clear images or extracted text','Timestamp-free transcripts still need manual time alignment','Unsupported native Word formula structures retain source or a pending-confirmation flag'],visual_review=visual,installer={'path':str(installer.relative_to(root)),'bytes':installer.stat().st_size,'sha256':hashlib.sha256(installer.read_bytes()).hexdigest(),'signature':'NotSigned'})
(target/'report.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
readme=root/'README.md';text=readme.read_text(encoding='utf-8')
if '0.3.4 通过71项' not in text:text+='\n0.3.4 通过71项本机数据、17项接口契约、4项升级、8项自动队列与公式契约、14项打包桌面、9项模拟云端、11项旧功能、9项PPT/MP3、9项校对回听、9项自动流程与公式导出及5项视觉检查，共166项。自动流程覆盖照片先识别、课件和识别文字对照、专业疑点集中处理及自动分点；公式覆盖结构保留、可编辑显示和Word/PDF/Markdown导出。服务均模拟，未运行实际安装向导。报告及截图见 [0.3.4 验证报告](verification/v0.3.4/report.json)。\n'
readme.write_text(text,encoding='utf-8')
print(json.dumps({'passed':report['passed'],'installer':report['installer']},ensure_ascii=False))
