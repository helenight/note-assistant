"""Refresh SQLite statistics and report the hot query plans."""
import os
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from worker.main import Store  # noqa: E402
from worker import db_perf  # noqa: E402


def main():
    library = Path(os.environ.get('NOTE_ASSISTANT_REAL_LIBRARY') or
                   Path(os.path.expandvars(r'%APPDATA%\学习笔记助手\library')))
    store = Store(library)
    started = time.time()
    db_perf.analyze(store)
    print('ANALYZE', round(time.time() - started, 2), 's')
    for label, sql in [
        ('segments', "SELECT id FROM segments WHERE material_id=(SELECT id FROM materials LIMIT 1) AND active=1 ORDER BY position"),
        ('blocks', "SELECT id FROM blocks WHERE lesson_id=(SELECT id FROM lessons LIMIT 1) ORDER BY position"),
    ]:
        started = time.time()
        rows = store.db.execute(sql).fetchall()
        print(label, len(rows), round((time.time() - started) * 1000, 2), 'ms')
        for row in store.db.execute('EXPLAIN QUERY PLAN ' + sql):
            print(' ', row[3])
    store.db.close()


if __name__ == '__main__':
    main()
