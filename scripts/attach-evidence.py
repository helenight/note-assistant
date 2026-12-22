#!/usr/bin/env python3
"""Attach the best-matching classroom passage to each card.

Matching is local and deterministic: Chinese character bigrams plus Latin words
from the card are scored against sliding windows of the lesson transcript, and
the best window is expanded to sentence boundaries. No model call, no network.
"""
import argparse
import json
import re
from pathlib import Path

CJK = re.compile(r'[一-鿿]+')
LATIN = re.compile(r'[A-Za-z][A-Za-z0-9-]{1,}')
WINDOW = 500
STRIDE = 250
MAX_MATCH = 1000


def terms(text):
    found = set()
    for run in CJK.findall(text):
        for index in range(len(run) - 1):
            found.add(run[index:index + 2])
    for word in LATIN.findall(text):
        found.add(word.lower())
    return found


def expand(text, start, end):
    left = text.rfind('。', max(0, start - 300), start)
    left = 0 if left < 0 else left + 1
    right = text.find('。', end, min(len(text), end + 300))
    right = len(text) if right < 0 else right + 1
    if right - left > MAX_MATCH:
        right = left + MAX_MATCH
    return text[left:right].strip()


def best_window(card_terms, text):
    if not card_terms:
        return ''
    best_score, best = 0.0, (0, 0)
    for start in range(0, max(1, len(text) - WINDOW + 1), STRIDE):
        window = terms(text[start:start + WINDOW])
        score = len(card_terms & window) / len(card_terms)
        if score > best_score:
            best_score, best = score, (start, start + WINDOW)
    if best_score <= 0:
        return ''
    return expand(text, best[0], best[1])


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--packet', required=True)
    parser.add_argument('--out', required=True)
    args = parser.parse_args()
    packet = json.loads(Path(args.packet).read_text(encoding='utf8'))
    lectures = packet.get('lectures') or {}
    matched = 0
    for item in packet['items']:
        lecture = (lectures.get(item['lesson']) or {}).get('text') or ''
        text = ' '.join(lecture.split())
        passage = best_window(terms(item.get('text') or ''), text)
        if passage:
            item['match'] = passage
            matched += 1
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(packet, ensure_ascii=False, indent=1), encoding='utf8')
    print(f'{out} ({matched}/{len(packet["items"])} cards matched)')


if __name__ == '__main__':
    main()
