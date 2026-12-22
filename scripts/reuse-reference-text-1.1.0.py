"""Reuse already-recognized textbook/courseware page text in the clean library.

The audio transcript is recreated from the recordings. Reference pages are
different: they are the same files, and re-running OCR on every page would cost
time and money without changing the source. Empty pages in the new library are
filled from the old recognized copy; native text already extracted is kept.
"""
import json
import sqlite3
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OLD = Path((ROOT / "backups" / "last-backup-path.txt").read_text(encoding="utf-8-sig").strip()) / "courses.sqlite3"
NEW = Path.home() / "AppData" / "Roaming" / "学习笔记助手" / "library" / "courses.sqlite3"


def rows(db, sql, params=()):
    db.row_factory = sqlite3.Row
    return db.execute(sql, params).fetchall()


def main():
    old = sqlite3.connect(OLD)
    new = sqlite3.connect(NEW)
    old_lessons = {row["id"]: row["title"] for row in rows(old, "SELECT id,title FROM lessons")}
    old_materials = {}
    for material in rows(old, "SELECT id,lesson_id,name,kind FROM materials WHERE id NOT IN (SELECT id FROM deleted_records WHERE table_name='materials')"):
        old_materials[(old_lessons.get(material["lesson_id"]), material["name"], material["kind"])] = material["id"]
    new_lessons = {row["id"]: row["title"] for row in rows(new, "SELECT id,title FROM lessons")}
    report = {"filledMaterials": 0, "filledPages": 0, "keptNative": 0, "missing": []}
    for material in rows(new, "SELECT id,lesson_id,name,kind FROM materials WHERE kind IN ('pdf','slides') AND id NOT IN (SELECT id FROM deleted_records WHERE table_name='materials')"):
        old_id = old_materials.get((new_lessons.get(material["lesson_id"]), material["name"], material["kind"]))
        if not old_id:
            # The same textbook PDF can be shared by two lessons; its recognized
            # pages are still the same file.
            old_id = next((mid for (title, name, kind), mid in old_materials.items() if name == material["name"] and kind == material["kind"]), None)
        if not old_id:
            report["missing"].append({"lesson": new_lessons.get(material["lesson_id"]), "name": material["name"]})
            continue
        old_spans = rows(old, "SELECT position,original,text FROM segments WHERE material_id=? AND active=1 ORDER BY position,id", (old_id,))
        new_spans = rows(new, "SELECT id,position,text FROM segments WHERE material_id=? AND active=1 ORDER BY position,id", (material["id"],))
        by_position = {row["position"]: row for row in old_spans}
        filled = 0
        for span in new_spans:
            if str(span["text"] or "").strip():
                report["keptNative"] += 1
                continue
            source = by_position.get(span["position"])
            if not source or not str(source["text"] or "").strip():
                continue
            new.execute("UPDATE segments SET original=?,text=? WHERE id=?", (source["original"] or source["text"], source["text"], span["id"]))
            filled += 1
        if filled:
            report["filledMaterials"] += 1
            report["filledPages"] += filled
    new.commit()
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
