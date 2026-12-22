#!/usr/bin/env python3
"""Split a textbook PDF into chapter files by its chapter headings.

The text layer is only used to locate chapter openings, never to publish
content. Pages that repeat their predecessor verbatim (common in exported
two-up spreads) are dropped so the split output is not doubled.
"""
import argparse
import re
from pathlib import Path

from pypdf import PdfReader, PdfWriter

CHAPTER = re.compile(r'^第([一二三四五六七八九十]+)章')


def page_lines(page):
    try:
        text = page.extract_text() or ''
    except Exception:
        return []
    return [line.strip() for line in text.split('\n') if line.strip()]


def chapter_openings(lines_by_page, start):
    """First page per chapter number, in reading order, from `start` on."""
    seen, order = set(), []
    for number in range(start, len(lines_by_page) + 1):
        for line in lines_by_page[number - 1][:4]:
            match = CHAPTER.match(line)
            if match and match.group(1) not in seen:
                seen.add(match.group(1))
                order.append((number, line))
                break
    return order


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('pdf')
    parser.add_argument('--out', required=True)
    parser.add_argument('--start', type=int, default=1, help='first body page to scan')
    parser.add_argument('--appendix', default='', help='heading that starts the appendix')
    parser.add_argument('--prefix', default='第')
    args = parser.parse_args()

    reader = PdfReader(args.pdf)
    lines_by_page = [page_lines(page) for page in reader.pages]
    openings = chapter_openings(lines_by_page, args.start)
    if not openings:
        raise SystemExit('no chapter heading found')
    total = len(reader.pages)
    appendix_start = None
    if args.appendix:
        for number in range(args.start, total + 1):
            if any(args.appendix in line for line in lines_by_page[number - 1][:4]):
                appendix_start = number
                break

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    bounds = list(openings)
    spans = []
    for index, (number, title) in enumerate(bounds):
        end = bounds[index + 1][0] - 1 if index + 1 < len(bounds) else total
        spans.append((number, end, title))
    if appendix_start:
        spans.append((appendix_start, total, '附录'))

    written, dropped = [], 0
    keep, previous = [], None
    for number in range(1, total + 1):
        text = '\n'.join(lines_by_page[number - 1])
        if text and text == previous:
            dropped += 1
            continue
        previous = text
        keep.append(number)

    for number, end, title in spans:
        pages = [n for n in keep if number <= n <= end]
        if not pages:
            continue
        writer = PdfWriter()
        for n in pages:
            writer.add_page(reader.pages[n - 1])
        name = f'{title}.pdf'.replace('　', ' ').replace('  ', ' ')
        target = out / name
        with target.open('wb') as handle:
            writer.write(handle)
        written.append((name, len(pages), target.stat().st_size))

    print(f'{len(written)} files, dropped {dropped} duplicate pages')
    for name, pages, size in written:
        print(f'  {name}: {pages} pages, {size / 1048576:.1f} MB')


if __name__ == '__main__':
    main()
