"""Keep only the taught textbook section in the shared 第十一章 PDF.

Lesson 2 teaches 第二节 免疫应答; lesson 3 teaches 第三节 免疫调节. Keeping the
whole chapter let the section aligner label lesson 3 with 第二节. Inactive pages
remain in the PDF but no longer participate in note alignment.
"""
import json
import sqlite3
from pathlib import Path

DB = Path.home() / "AppData" / "Roaming" / "学习笔记助手" / "library" / "courses.sqlite3"
KEEP = {
    "2 细胞与体液免疫应答": range(1, 13),   # 第 2–13 页: 第二节 免疫应答（含干净节标题）
    "3 免疫平衡与免疫调节": range(13, 19),  # 第 14–19 页: 第三节 免疫调节（含干净节标题）
}


def main():
    db = sqlite3.connect(DB)
    db.row_factory = sqlite3.Row
    report = []
    for title, keep in KEEP.items():
        lesson = db.execute("SELECT id FROM lessons WHERE title=?", (title,)).fetchone()
        if not lesson:
            report.append({"lesson": title, "error": "lesson not found"})
            continue
        material = db.execute("SELECT id FROM materials WHERE lesson_id=? AND name='第十一章免疫生理.pdf'", (lesson["id"],)).fetchone()
        if not material:
            report.append({"lesson": title, "error": "textbook not found"})
            continue
        keep_set = set(keep)
        db.execute("UPDATE segments SET active=1 WHERE material_id=?", (material["id"],))
        rows = db.execute("SELECT id,position FROM segments WHERE material_id=? ORDER BY position", (material["id"],)).fetchall()
        removed = [row["id"] for row in rows if row["position"] not in keep_set]
        for segment_id in removed:
            db.execute("UPDATE segments SET active=0 WHERE id=?", (segment_id,))
        report.append({"lesson": title, "materialId": material["id"], "kept": len(rows) - len(removed), "removed": len(removed)})
    db.commit()
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
