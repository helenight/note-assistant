"""Re-entrant SQLite transactions.

Python's sqlite3 connection context manager commits whenever it exits, even
when it was entered inside another ``with conn`` block. Several worker paths
adopt a job, then update its pipeline state (or save a note edition) inside one
logical unit, so an inner block used to commit the outer work early.

This wrapper keeps a savepoint stack. Only the outermost block releases its
savepoint, which is the point at which SQLite commits; an exception rolls back
just the block that failed. Callers keep using ``with store.db:`` unchanged.
"""
import sqlite3


class Connection:
    def __init__(self, raw: sqlite3.Connection):
        object.__setattr__(self, '_raw', raw)
        object.__setattr__(self, '_savepoints', [])
        object.__setattr__(self, '_serial', 0)

    def __getattr__(self, name):
        return getattr(self._raw, name)

    def __setattr__(self, name, value):
        if name.startswith('_'):
            object.__setattr__(self, name, value)
        else:
            setattr(self._raw, name, value)

    def __enter__(self):
        name = 'worker_sp_' + str(self._serial)
        object.__setattr__(self, '_serial', self._serial + 1)
        self._raw.execute('SAVEPOINT ' + name)
        self._savepoints.append(name)
        return self

    def __exit__(self, exc_type, exc, traceback):
        name = self._savepoints.pop()
        if exc_type is not None:
            self._raw.execute('ROLLBACK TO ' + name)
        self._raw.execute('RELEASE ' + name)
        return False

    def commit(self):
        # An inner block owns no commit. The outermost RELEASE commits.
        if self._savepoints:
            return
        self._raw.commit()

    def rollback(self):
        if self._savepoints:
            return
        self._raw.rollback()

    def close(self):
        self._raw.close()

    def backup(self, target):
        self._raw.backup(target)
