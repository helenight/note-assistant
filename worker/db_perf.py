"""Small, local database performance layer.

The library is a single SQLite file. These indexes cover the hot read paths
(lesson materials, ordered segments, segment times, cards, jobs and proofread
edits). They are safe to create repeatedly. `PRAGMA optimize` lets SQLite keep
its own statistics current on startup without a long ANALYZE every launch.
"""
import sqlite3

INDEXES = [
    'CREATE INDEX IF NOT EXISTS idx_segments_material_active_position ON segments(material_id, active, position)',
    'CREATE INDEX IF NOT EXISTS idx_segment_times_segment ON segment_times(segment_id)',
    'CREATE INDEX IF NOT EXISTS idx_materials_lesson ON materials(lesson_id)',
    'CREATE INDEX IF NOT EXISTS idx_blocks_lesson_position ON blocks(lesson_id, position)',
    'CREATE INDEX IF NOT EXISTS idx_generated_units_block ON generated_units(block_id)',
    'CREATE INDEX IF NOT EXISTS idx_revisions_block_created ON revisions(block_id, created)',
    'CREATE INDEX IF NOT EXISTS idx_card_context_lesson ON card_context(lesson_id)',
    'CREATE INDEX IF NOT EXISTS idx_segment_sections_segment ON segment_sections(segment_id)',
    'CREATE INDEX IF NOT EXISTS idx_cloud_jobs_target_action ON cloud_jobs(target, action, created)',
    # Status polling must not read snapshot/result overflow pages.
    'CREATE INDEX IF NOT EXISTS idx_cloud_jobs_light ON cloud_jobs(status, created DESC, id, action, target, month, reserved, cost, model, error, adopted, material_id, notes_task_id)',
    'CREATE INDEX IF NOT EXISTS idx_proofread_edits_job_state ON proofread_edits(job_id, state)',
    'CREATE INDEX IF NOT EXISTS idx_page_feedback_block ON page_feedback(block_id)',
]


def initialize(s):
    with s.db:
        for statement in INDEXES:
            try:
                s.db.execute(statement)
            except sqlite3.OperationalError:
                # A very old library may not have one of the optional tables yet.
                continue
    try:
        s.db.execute('PRAGMA optimize')
    except sqlite3.OperationalError:
        pass


def analyze(s):
    s.db.execute('ANALYZE')
    s.db.commit()
    return dict(done=True)
