"""Tune page ranking on the small hand-checked set.

Manual page choices (manual=1) are the tuning set. The seven cards whose
automatic pages were accepted are a validation set, so the weights are not
chosen only on the six corrections.
"""
import argparse
import hashlib
import itertools
import os
import sys
from array import array
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from worker.main import Store  # noqa: E402
from worker import card_context, syllabus  # noqa: E402


def vector_for(store, segment_id, text):
    digest = hashlib.sha1((text or '').encode('utf-8')).hexdigest()[:16]
    row = store.db.execute('SELECT vector FROM page_vectors WHERE segment_id=? AND digest=?', (segment_id, digest)).fetchone()
    return list(array('f', row[0])) if row else None


def cosine(a, b):
    dot = sum(x * y for x, y in zip(a, b))
    norm = (sum(x * x for x in a) ** .5) * (sum(y * y for y in b) ** .5)
    return dot / (norm or 1)


def metrics(ranked, gold):
    top1 = ranked[0] in gold if ranked else False
    top3 = bool(set(ranked[:3]) & gold)
    rank = next((index + 1 for index, page in enumerate(ranked) if page in gold), 99)
    return top1, top3, 1 / rank


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--lesson', default='516e9a77d4c3480e9c015a829cbe7303')
    args = parser.parse_args()
    library = Path(os.path.expandvars(r'%APPDATA%\学习笔记助手\library'))
    store = Store(library)
    pages = card_context._pages(store, args.lesson)
    contexts = card_context.get(store, args.lesson)
    blocks = store.lesson(args.lesson)['blocks']
    from fastembed import TextEmbedding
    model = TextEmbedding('BAAI/bge-small-zh-v1.5')
    cards = []
    for block in blocks:
        context = contexts.get(block['id'], {})
        ids, _ = card_context.unit_segments(store, block)
        query = block['title'] + '\n' + card_context._unit_text(store, ids)[:3000]
        query_vector = list(next(model.embed([query])))
        sim_rows = syllabus.rank(query, pages)
        best_sim = max((score for score, _ in sim_rows), default=1) or 1
        subject = card_context._norm(block['title'].split('/')[-1])
        features = []
        for similarity, index in sim_rows:
            page = pages[index]
            vector = vector_for(store, page['segmentId'], page['text'])
            if vector is None:
                continue
            strength, _ = card_context._strength(subject, page)
            if page.get('overview') and strength < 1.2:
                continue
            features.append((page['page'], cosine(query_vector, vector), similarity / best_sim, strength))
        cards.append(dict(title=block['title'], key=block['id'], manual=bool(context.get('manual')),
                          gold={item['page'] for item in context.get('pages', [])}, features=features))
    tuning = [card for card in cards if card['manual']]
    validation = [card for card in cards if not card['manual']]
    best = None
    for wc, wb, wt in itertools.product([round(x * .1, 1) for x in range(3, 9)],
                                        [round(x * .1, 1) for x in range(0, 5)],
                                        [round(x * .1, 1) for x in range(0, 5)]):
        if not 0.9 <= wc + wb + wt <= 1.3:
            continue
        rows = []
        for card in tuning:
            ranked = [item[0] for item in sorted(
                ((page, wc * cos + wb * sim + wt * strength) for page, cos, sim, strength in card['features']),
                key=lambda item: -item[1])]
            rows.append(metrics(ranked, card['gold']))
        score = (sum(row[2] for row in rows) / max(1, len(rows)), sum(row[1] for row in rows))
        if best is None or score > best[0]:
            best = (score, (wc, wb, wt))
    print('best weights cosine/baseline/title', best[1], 'tuning MRR/top3', best[0])
    for label, group in [('tuning', tuning), ('validation', validation)]:
        rows = []
        for card in group:
            ranked = [item[0] for item in sorted(
                ((page, best[1][0] * cos + best[1][1] * sim + best[1][2] * strength) for page, cos, sim, strength in card['features']),
                key=lambda item: -item[1])]
            metrics_row = metrics(ranked, card['gold'])
            rows.append(metrics_row)
            print(label, card['title'][:40], ranked[:3], card['gold'], metrics_row)
        print(label, 'top1', sum(row[0] for row in rows), 'top3', sum(row[1] for row in rows), 'mrr', round(sum(row[2] for row in rows) / max(1, len(rows)), 3))
    store.db.close()


if __name__ == '__main__':
    main()
