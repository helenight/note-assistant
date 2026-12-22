"""Immutable note creation/generation timestamps, independent of edits and restore."""
import json

def initialize(s):
    s.db.execute('CREATE TABLE IF NOT EXISTS block_timestamps(block_id TEXT PRIMARY KEY,created_at TEXT,generated_at TEXT,origin TEXT,job_id TEXT)')
    missing=s.rows('SELECT id,updated FROM blocks WHERE id NOT IN (SELECT block_id FROM block_timestamps)')
    with s.db:
        for block in missing:
            dates=[block['updated']]
            for row in s.rows('SELECT snapshot FROM revisions WHERE block_id=?',(block['id'],)):
                try:dates.append(json.loads(row['snapshot']).get('updated') or block['updated'])
                except (ValueError,TypeError):pass
            s.db.execute('INSERT INTO block_timestamps VALUES(?,?,NULL,?,NULL)',(block['id'],min(dates),'legacy'))
        if missing:
            for job in s.rows("SELECT * FROM cloud_jobs WHERE action='notes' AND adopted=1 ORDER BY created"):
                for block in json.loads(job['snapshot']).get('blocks',[]):
                    if set(block)=={'id','version'}:generated(s,block['id'],job)
        s.db.execute("CREATE TRIGGER IF NOT EXISTS block_created_time AFTER INSERT ON blocks BEGIN INSERT OR IGNORE INTO block_timestamps VALUES(NEW.id,NEW.updated,NULL,'manual',NULL); END")

def generated(s,block_id,job):
    progress=s.db.execute('SELECT state FROM cloud_progress WHERE job_id=?',(job['id'],)).fetchone()
    finished=json.loads(progress['state']).get('updatedAt') if progress else None
    s.db.execute("UPDATE block_timestamps SET generated_at=?,origin=?,job_id=? WHERE block_id=?",(finished,'ai' if finished else 'legacy',job['id'],block_id))

def decorate(s,block):
    row=s.db.execute('SELECT * FROM block_timestamps WHERE block_id=?',(block['id'],)).fetchone()
    if row:block.update(createdAt=row['created_at'],generatedAt=row['generated_at'],timeOrigin=row['origin'])
