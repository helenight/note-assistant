"""Collect the saved automatic edition without generating or editing content."""
import json,sys,hashlib
from pathlib import Path
root=Path(__file__).resolve().parents[1];sys.path.insert(0,str(root))
from worker.main import Store
out=root/'output/real-lesson-v0319';audit=root/'verification/real-lesson-v0319';loc=json.loads((out/'run-location.json').read_text(encoding='utf8'))
s=Store(Path(loc['library']));lesson=s.lesson(loc['lessonId']);state=lesson['automaticNotes'];assert state['state']=='ready',state
job=s.cloud_store.job(s,state['job_id']);result=json.loads(job['result']) if isinstance(job['result'],str) else job['result'];snapshot=json.loads(job['snapshot'])
audio=s.db.execute("SELECT result FROM cloud_jobs WHERE target=? AND action='audio' AND status='completed' ORDER BY created DESC LIMIT 1",(loc['lessonId'],)).fetchone();audio=json.loads(audio[0])
def write(name,value,folder=out):(folder/name).write_text(json.dumps(value,ensure_ascii=False,indent=2),encoding='utf8')
write('lesson.json',lesson);write('notes-result.json',result);write('audio-transcription.json',audio);write('generation-snapshot.json',snapshot,audit)
jobs=[dict(r) for r in s.db.execute('SELECT id,action,status,model,cost,reserved,usage,error,adopted FROM cloud_jobs WHERE target=? ORDER BY created',(loc['lessonId'],))]
write('provider-jobs.json',jobs)
manifest=json.loads((audit/'source-manifest.json').read_text(encoding='utf8'));usage=json.loads(job['usage']) if isinstance(job['usage'],str) else job['usage']
report=dict(version=sys.argv[1] if len(sys.argv)>1 else '0.3.22',initialVersion='0.3.19',completedAt=job.get('created'),cards=len(lesson['blocks']),summary=len(result['summary']),manualConfirmations=0,manualDraftAdoptions=0,manualNoteEdits=0,formalLibraryWritten=False,originalFilesUnchanged=all(hashlib.sha256(Path(m['path']).read_bytes()).hexdigest()==m['sha256'] for m in manifest),recordingWitnesses=len(snapshot.get('recordingWitnesses',[])),recordingSegments=len(audio['segments']),quality=result['quality'],providerInvoiceQueried=False,contentAcceptance='awaiting-independent-review',reusedSourceAnalysisReceipts=(usage or {}).get('reusedSourceBatches',0),sourceProcessingReused=True,priorNoteBodyInput=bool(snapshot.get('refinement')),continuationOfAutomaticEdition=bool(snapshot.get('refinement')))
write('generation-report.json',report);write('generation-report.json',report,audit);s.db.close();print(json.dumps({k:report[k] for k in ['version','cards','summary','reusedSourceAnalysisReceipts','originalFilesUnchanged']},ensure_ascii=False))
