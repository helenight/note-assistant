"""Copy the original source files into a clean re-import staging folder.

Only real teaching lessons are staged. Imported transcript docx files are
deliberately omitted so 1.1.0 exercises the audio-only ASR path.
"""
import os
import json
import shutil
import sqlite3
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OLD = (Path(os.environ.get('APPDATA', str(Path.home() / 'AppData' / 'Roaming'))) / '学习笔记助手' / 'library')
DB = OLD / "courses.sqlite3"
STAGE = ROOT / "reimport-v1.1.0"
SOURCES = STAGE / "sources"
MANIFEST = STAGE / "manifest.json"

COURSES = [
    {
        "name": "动物生理学",
        "lessons": [
            {"title": "2 细胞与体液免疫应答", "chapter": "免疫生理", "files": [
                "免疫学相关知识讲解.m4a", "免疫细胞作用机制讲解.m4a",
                "免疫生理2-细胞与体液免疫应答.pdf", "第十一章免疫生理.pdf"]},
            {"title": "3 免疫平衡与免疫调节", "chapter": "免疫生理", "files": [
                "免疫学相关知识讲解(1).m4a", "免疫生理3-免疫平衡与免疫调节-Kang.pdf", "第十一章免疫生理.pdf"]},
            {"title": "肌细胞的收缩", "chapter": "肌肉收缩", "files": [
                "生理学课程骨骼肌收缩讲解.m4a", "2026-强基-高级动物生理学-肌细胞的收缩_641a45faee54c3c29bf8.pptx", "第一章机体的生命活动.pdf"]},
            {"title": "循环1", "chapter": "循环生理", "files": [
                "动物生理学课上学思习讲解.m4a", "2026-强基-高级动物生理学-循环_72dd08270a332ccf18cd.pptx", "第三章循环生理.pdf"]},
        ],
    },
    {
        "name": "细胞生物学",
        "lessons": [
            {"title": "物质的跨膜运输", "chapter": "第四章", "files": [
                "生物膜转运蛋白相关教学内容.m4a", "第四章PPT.pdf", "教材物质的跨膜运输.pdf"]},
            {"title": "细胞内部结构", "chapter": "第五章", "files": [
                "细胞内部结构相关教学内容.m4a", "第五章（五版）.pdf"]},
            {"title": "细胞内膜系统", "chapter": "第五章", "files": [
                "细胞内膜系统课程讲解.m4a", "第五章（五版）.pdf"]},
            {"title": "细胞内蛋白分选", "chapter": "第六章", "files": [
                "细胞内蛋白分选相关讲解.m4a", "第六章（五版）.pdf"]},
        ],
    },
]


def main():
    db = sqlite3.connect(DB)
    db.row_factory = sqlite3.Row
    rows = db.execute("SELECT id,lesson_id,name,kind,path FROM materials WHERE id NOT IN (SELECT id FROM deleted_records WHERE table_name='materials')").fetchall()
    by_name = {}
    for row in rows:
        by_name.setdefault(row["name"], []).append(row)
    if STAGE.exists():
        shutil.rmtree(STAGE)
    SOURCES.mkdir(parents=True)
    manifest = {"courses": [], "missing": []}
    for course in COURSES:
        item = {"name": course["name"], "lessons": []}
        for lesson in course["lessons"]:
            folder = SOURCES / course["name"] / lesson["title"]
            folder.mkdir(parents=True, exist_ok=True)
            files = []
            for name in lesson["files"]:
                candidates = by_name.get(name, [])
                source = candidates[0] if candidates else None
                if not source or not source["path"] or not Path(source["path"]).exists():
                    manifest["missing"].append({"course": course["name"], "lesson": lesson["title"], "file": name})
                    continue
                target = folder / name
                shutil.copy2(source["path"], target)
                files.append({"name": name, "kind": source["kind"], "path": str(target), "size": target.stat().st_size})
            item["lessons"].append({"title": lesson["title"], "chapter": lesson["chapter"], "folder": str(folder), "files": files})
        manifest["courses"].append(item)
    MANIFEST.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"stage": str(STAGE), "courses": len(manifest["courses"]),
                      "lessons": sum(len(c["lessons"]) for c in manifest["courses"]),
                      "files": sum(len(l["files"]) for c in manifest["courses"] for l in c["lessons"]),
                      "missing": manifest["missing"]}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
