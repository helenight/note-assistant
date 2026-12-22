import json,sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from worker.main import Store
s=Store(Path.home()/"AppData"/"Roaming"/"学习笔记助手"/"library")
keep_title='2 细胞与体液免疫应答'
report=[]
with s.db:
    # Remove notes that were generated for lessons the person did not proofread.
    for l in s.rows("select id,title from lessons order by created"):
        if l['title']==keep_title: continue
        blocks=s.rows("select id from blocks where lesson_id=? and id not in (select id from deleted_records where table_name='blocks')",(l['id'],))
        removed=[]
        for b in blocks:
            target=s.features_store.target(s,{'kind':'block','blockId':b['id']})
            s.features_store.delete(s,{**target,'kind':'block','blockId':b['id']},commit=False)
            s.db.execute('DELETE FROM generated_blocks WHERE block_id=?',(b['id'],))
            s.db.execute('DELETE FROM generated_flags WHERE block_id=?',(b['id'],))
            removed.append(b['id'])
        s.db.execute("UPDATE notes_tasks SET state='failed',error=? WHERE lesson_id=? AND state NOT IN ('failed')",('未人工校对：生成结果已删除',l['id']))
        report.append({'lesson':l['title'],'removedBlocks':len(removed)})
    # Restore the proofreading gates that the cleanup script had bypassed.
    s.db.execute("UPDATE proofread_edits SET state='pending' WHERE state='flagged'")
    for l in s.rows("select id,title from lessons order by created"):
        if l['title']==keep_title: continue
        pending=s.rows("""SELECT DISTINCT e.segment_id FROM proofread_edits e
            JOIN proofread_reviews r ON r.job_id=e.job_id AND r.segment_id=e.segment_id
            JOIN segments g ON g.id=e.segment_id JOIN materials m ON m.id=g.material_id
            WHERE m.lesson_id=? AND e.state='pending' AND r.version=g.version""",(l['id'],))
        for row in pending:
            s.db.execute('UPDATE segments SET reviewed=0 WHERE id=?',(row['segment_id'],))
        s.db.execute("UPDATE material_pipeline SET state='awaiting_review',error=NULL WHERE material_id IN (SELECT id FROM materials WHERE lesson_id=? AND kind='audio')",(l['id'],))
        s.db.execute("UPDATE materials SET status='review' WHERE lesson_id=? AND kind='audio'",(l['id'],))
    for l in s.rows("select id,title from lessons order by created"):
        t,w=s.notes_store.unreviewed_lecture(s,l['id'])
        report.append({'lesson':l['title'],'waiting':w,'total':t})
print(json.dumps(report,ensure_ascii=False,indent=2))
s.db.close()
