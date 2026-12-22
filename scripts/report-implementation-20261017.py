"""Compatibility entry point for the current read-only status publisher."""
import runpy
from pathlib import Path

runpy.run_path(str(Path(__file__).with_name('publish-implementation-status.py')), run_name='__main__')
