#!/usr/bin/env python3
"""Copy the local library with SQLite's backup API for experiments.

Never edit the user's real library in place when an experiment only needs a
consistent, point-in-time copy.
"""
import argparse
import sqlite3
from pathlib import Path


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--source', required=True)
    parser.add_argument('--target', required=True)
    args = parser.parse_args()
    source = Path(args.source)
    target = Path(args.target)
    target.parent.mkdir(parents=True, exist_ok=True)
    if target.exists():
        raise SystemExit(f'目标已存在，拒绝覆盖：{target}')
    src = sqlite3.connect(f'file:{source.as_posix()}?mode=ro', uri=True)
    dst = sqlite3.connect(target)
    try:
        src.backup(dst)
    finally:
        dst.close()
        src.close()
    print(target)


if __name__ == '__main__':
    main()
