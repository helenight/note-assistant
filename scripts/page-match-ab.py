"""Offline A/B: character-bigram page matching vs local BGE embeddings.

Run on one lesson. Gold pages are a small hand-checked set for 循环1; treat the
numbers as a pilot, not a benchmark.
"""
import argparse
import json
import os
import re
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from worker.main import Store  # noqa: E402
from worker import card_context  # noqa: E402

GOLD = {
    '影响心输出量': {'幻灯片 24', '幻灯片 25'},
    '心肌细胞的分类': {'幻灯片 10', '幻灯片 30', '幻灯片 11'},
    '工作细胞的跨膜电位': {'幻灯片 27', '幻灯片 29', '幻灯片 57'},
    '阈电位': {'幻灯片 29', '幻灯片 28', '幻灯片 40'},
    '自律细胞的跨膜电位': {'幻灯片 32', '幻灯片 33', '幻灯片 34', '幻灯片 35'},
    '4期自动去极化': {'幻灯片 32', '幻灯片 33'},
    '心肌兴奋性': {'幻灯片 39', '幻灯片 40', '幻灯片 41'},
    '期前收缩': {'幻灯片 42', '幻灯片 43'},
    '心肌自律性与传导性': {'幻灯片 44', '幻灯片 45', '幻灯片 47', '幻灯片 49'},
    '传导速度': {'幻灯片 60', '幻灯片 37', '幻灯片 61'},
    '心电图': {'幻灯片 53', '幻灯片 54', '幻灯片 55'},
    '血管类型': {'幻灯片 64', '幻灯片 65', '幻灯片 66'},
    '血压': {'幻灯片 71', '幻灯片 73', '幻灯片 76', '幻灯片 77', '幻灯片 80'},
}


def gold_for(title):
    for key, pages in GOLD.items():
        if key in title:
            return pages
    return set()


def cosine(a, b):
    a = np.asarray(a, dtype=float)
    b = np.asarray(b, dtype=float)
    return float(a @ b / (np.linalg.norm(a) * np.linalg.norm(b) + 1e-9))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--lesson', default='516e9a77d4c3480e9c015a829cbe7303')
    args = parser.parse_args()
    library = Path(os.path.expandvars(r'%APPDATA%\学习笔记助手\library'))
    store = Store(library)
    pages = card_context._pages(store, args.lesson)
    blocks = store.lesson(args.lesson)['blocks']
    queries = []
    for block in blocks:
        ids, _ = card_context.unit_segments(store, block)
        text = card_context._unit_text(store, ids)[:3000]
        queries.append((block, block['title'] + '\n' + text))
    from fastembed import TextEmbedding
    model = TextEmbedding('BAAI/bge-small-zh-v1.5')
    page_vectors = list(model.embed([page['text'] for page in pages]))
    query_vectors = list(model.embed([query for _, query in queries]))
    base_hits = sem_hits = 0
    rows = []
    for (block, query), query_vector in zip(queries, query_vectors):
        base = card_context._rank(pages, query, card_context._norm(block['title'].split('/')[-1]), 3)
        base_pages = [item['page'] for item in base]
        scores = sorted(((cosine(query_vector, vector), index) for index, vector in enumerate(page_vectors)), reverse=True)[:3]
        sem_pages = [pages[index]['page'] for _, index in scores]
        gold = gold_for(block['title'])
        base_ok = bool(gold & set(base_pages))
        sem_ok = bool(gold & set(sem_pages))
        base_hits += base_ok
        sem_hits += sem_ok
        rows.append((block['title'], base_pages, sem_pages, sorted(gold), base_ok, sem_ok))
    print('cards', len(rows), 'baseline top3 hit', base_hits, 'semantic top3 hit', sem_hits)
    for title, base, sem, gold, base_ok, sem_ok in rows:
        print('\n', title)
        print('  baseline', base, 'OK' if base_ok else 'MISS')
        print('  semantic', sem, 'OK' if sem_ok else 'MISS')
        print('  gold    ', gold)
    store.db.close()


if __name__ == '__main__':
    main()
