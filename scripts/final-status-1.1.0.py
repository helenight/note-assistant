"""Summarize the clean 1.1.0 library after automatic preprocessing."""
import json
import sqlite3
from pathlib import Path

DB = Path.home() / "AppData" / "Roaming" / "学习笔记助手" / "library" / "courses.sqlite3"
OUT = Path(__file__).resolve().parents[1] / "reimport-v1.1.0" / "final-status.json"


def main():
    db = sqlite3.connect(DB)
    db.row_factory = sqlite3.Row
    result = {"lessons": [], "blocks": 0, "materials": 0, "jobs": {}, "pendingSuggestions": 0, "unreviewed": 0}
    result["blocks"] = db.execute("SELECT COUNT(*) FROM blocks").fetchone()[0]
    result["materials"] = db.execute("SELECT COUNT(*) FROM materials WHERE id NOT IN (SELECT id FROM deleted_records WHERE table_name='materials')").fetchone()[0]
    for lesson in db.execute("SELECT * FROM lessons ORDER BY created"):
        course = db.execute("SELECT name FROM courses WHERE id=?", (lesson["course_id"],)).fetchone()
        item = {"course": course["name"] if course else "", "title": lesson["title"], "materials": [], "unreviewed": 0, "pendingSuggestions": 0}
        for material in db.execute("SELECT * FROM materials WHERE lesson_id=? AND id NOT IN (SELECT id FROM deleted_records WHERE table_name='materials') ORDER BY created", (lesson["id"],)):
            spans = db.execute("SELECT COUNT(*) c FROM segments WHERE material_id=? AND active=1 AND TRIM(COALESCE(text,''))<>''", (material["id"],)).fetchone()["c"]
            reviewed = db.execute("SELECT COUNT(*) c FROM segments WHERE material_id=? AND active=1 AND reviewed=1 AND TRIM(COALESCE(text,''))<>''", (material["id"],)).fetchone()["c"]
            pending = db.execute('''SELECT COUNT(*) c FROM proofread_edits e
                JOIN proofread_reviews r ON r.job_id=e.job_id AND r.segment_id=e.segment_id
                JOIN segments g ON g.id=e.segment_id
                WHERE g.material_id=? AND e.state='pending' AND r.version=g.version''', (material["id"],)).fetchone()["c"]
            pipeline = db.execute("SELECT state,error FROM material_pipeline WHERE material_id=?", (material["id"],)).fetchone()
            role = db.execute("SELECT choice FROM material_roles WHERE material_id=?", (material["id"],)).fetchone()
            item["materials"].append({"name": material["name"], "kind": material["kind"], "role": role["choice"] if role else "auto",
                                      "segments": spans, "reviewed": reviewed, "pendingSuggestions": pending,
                                      "pipeline": pipeline["state"] if pipeline else None, "error": (pipeline["error"] if pipeline else None) or material["error"]})
            if material["kind"] == "audio":
                item["unreviewed"] += max(0, spans - reviewed)
                item["pendingSuggestions"] += pending
        result["lessons"].append(item)
        result["unreviewed"] += item["unreviewed"]
        result["pendingSuggestions"] += item["pendingSuggestions"]
    for row in db.execute("SELECT status,COUNT(*) c,COALESCE(SUM(cost),0) cost FROM cloud_jobs GROUP BY status"):
        result["jobs"][row["status"]] = {"count": row["c"], "cost": row["cost"]}
    result["jobs"]["totalCost"] = db.execute("SELECT COALESCE(SUM(cost),0) FROM cloud_jobs").fetchone()[0]
    OUT.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
