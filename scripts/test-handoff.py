"""Run the project's unit suites on Windows without requiring a private library."""
import os
from pathlib import Path
import subprocess
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
TESTS = ROOT / "tests"
ARTIFACTS = ROOT / ".test-artifacts"
REPLAYS = {
    "test_full_lesson_save.py": "v101-full-live-20261020",
    "test_large_diagnostic_archive.py": "v102-full-continue-20261020",
}


def main():
    os.chdir(ROOT)
    # notes-workflow.test.cjs starts this exact executable.
    python = ROOT / ".venv" / "Scripts" / "python.exe"
    if not python.is_file() or not python.samefile(sys.executable):
        raise SystemExit(r"Run with .\.venv\Scripts\python.exe scripts\test-handoff.py")
    ARTIFACTS.mkdir(exist_ok=True)
    os.environ.update(HF_HUB_OFFLINE="1", PYTHONUTF8="1")
    sys.path.insert(0, str(ROOT))

    from worker import card_context

    if not card_context._bundled_model_path():
        raise SystemExit("Missing worker/assets/models/bge-small-zh-v1.5")
    model = card_context._embedding_model()
    if model is None or len(next(iter(model.embed(["本地检索测试"])))) != 512:
        raise SystemExit("Local BGE inference failed")
    print("Local BGE inference passed (512 dimensions).", flush=True)

    files = sorted(str(p.relative_to(ROOT)) for p in TESTS.glob("*.test.cjs"))
    if not files:
        raise SystemExit("No Node tests found")
    subprocess.run(["node", "--test", *files], check=True)

    sys.path.insert(0, str(TESTS))
    names = []
    for path in sorted(TESTS.glob("test_*.py")):
        replay = REPLAYS.get(path.name)
        if replay and not (ARTIFACTS / replay).exists():
            print(f"Private replay data unavailable, excluding {path.name}", flush=True)
            continue
        names.append(path.stem)
    suite = unittest.defaultTestLoader.loadTestsFromNames(names)
    if not suite.countTestCases():
        raise SystemExit("No Python tests found")
    return 0 if unittest.TextTestRunner().run(suite).wasSuccessful() else 1


if __name__ == "__main__":
    sys.exit(main())
