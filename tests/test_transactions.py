import sqlite3
import tempfile
import unittest
from pathlib import Path

from worker import transactions


class TransactionTests(unittest.TestCase):
    def setUp(self):
        base = Path(__file__).resolve().parents[1] / '.test-artifacts'
        base.mkdir(exist_ok=True)
        self.temp = tempfile.TemporaryDirectory(dir=base)
        self.path = Path(self.temp.name) / 'nested.sqlite3'
        self.db = transactions.Connection(sqlite3.connect(self.path))
        self.db.execute('CREATE TABLE items(value TEXT)')

    def tearDown(self):
        self.db.close()
        self.temp.cleanup()

    def values(self):
        other = sqlite3.connect(self.path)
        try:
            return [row[0] for row in other.execute('SELECT value FROM items ORDER BY rowid')]
        finally:
            other.close()

    def test_inner_failure_rolls_back_only_inner_block(self):
        with self.db:
            self.db.execute("INSERT INTO items VALUES('outer-before')")
            with self.assertRaises(ValueError):
                with self.db:
                    self.db.execute("INSERT INTO items VALUES('inner')")
                    raise ValueError('stop')
            self.db.execute("INSERT INTO items VALUES('outer-after')")
        self.assertEqual(self.values(), ['outer-before', 'outer-after'])

    def test_inner_commit_does_not_release_outer_transaction(self):
        with self.db:
            self.db.execute("INSERT INTO items VALUES('pending')")
            with self.db:
                self.db.execute("INSERT INTO items VALUES('also-pending')")
                self.db.commit()
            self.assertEqual(self.values(), [])
        self.assertEqual(self.values(), ['pending', 'also-pending'])

    def test_outer_failure_rolls_back_everything(self):
        with self.assertRaises(ValueError):
            with self.db:
                self.db.execute("INSERT INTO items VALUES('first')")
                with self.db:
                    self.db.execute("INSERT INTO items VALUES('second')")
                raise ValueError('stop')
        self.assertEqual(self.values(), [])


if __name__ == '__main__':
    unittest.main()
