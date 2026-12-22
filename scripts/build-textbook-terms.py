#!/usr/bin/env python3
"""Extract a terminology table from textbook/chapter PDFs (text layer only).

No OCR and no model calls: pages without a text layer are skipped. The table
records the first page where each term occurs so a card can cite the textbook
as a naming reference rather than as a taught-content source.
"""
import argparse
import json
import re
from pathlib import Path

from pypdf import PdfReader

TERM = re.compile(r'[A-Za-z][A-Za-z0-9-]{2,}')


def is_term(value):
    return bool(re.search(r'\d', value)) or (len(value) >= 4 and value.isupper())


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--out', required=True)
    parser.add_argument('--course', default='')
    parser.add_argument('pdf', nargs='+')
    args = parser.parse_args()
    terms = {}
    documents = []
    for filename in args.pdf:
        path = Path(filename)
        reader = PdfReader(str(path))
        pages_with_text = 0
        for number, page in enumerate(reader.pages, start=1):
            try:
                text = page.extract_text() or ''
            except Exception:
                continue
            if len(text.strip()) > 40:
                pages_with_text += 1
            for raw in TERM.findall(text):
                value = raw.rstrip('-.')
                if not is_term(value):
                    continue
                key = value.lower()
                if key not in terms:
                    terms[key] = {'term': value, 'source': path.name, 'page': number}
        documents.append({'file': path.name, 'pages': len(reader.pages), 'pagesWithText': pages_with_text})
    result = {'version': 1, 'course': args.course, 'documents': documents,
              'terms': sorted(terms.values(), key=lambda item: item['term'].lower())}
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf8')
    print(f"{out} ({len(terms)} terms)")
    for document in documents:
        print(f"  {document['file']}: {document['pages']} pages, {document['pagesWithText']} with text")


if __name__ == '__main__':
    main()
