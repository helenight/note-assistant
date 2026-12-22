"""Apply point-level textbook labels with the current worker code."""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from worker.main import Store

LIBRARY = Path.home() / "AppData" / "Roaming" / "学习笔记助手" / "library"
OUT = Path(__file__).resolve().parents[1] / "reimport-v1.1.0" / "regroup-report.json"


def main():
    store = Store(LIBRARY)
    report = []
    for lesson in store.rows("SELECT * FROM lessons ORDER BY created"):
        item = {"title": lesson["title"], "materials": []}
        for material in store.rows("SELECT * FROM materials WHERE lesson_id=? AND kind='audio' AND id NOT IN (SELECT id FROM deleted_records WHERE table_name='materials') ORDER BY created", (lesson["id"],)):
            count = store.db.execute("SELECT COUNT(*) FROM segments WHERE material_id=? AND active=1 AND TRIM(COALESCE(text,''))<>''", (material["id"],)).fetchone()[0]
            if not count:
                continue
            try:
                result = store.dispatch("review.group_sections", {"materialId": material["id"]})
                item["materials"].append({"name": material["name"], "units": result.get("units"), "source": result.get("source"), "titles": (result.get("titles") or [])[:6]})
            except Exception as error:
                item["materials"].append({"name": material["name"], "error": str(error)})
        report.append(item)
    store.db.close()
    OUT.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
