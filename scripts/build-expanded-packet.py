"""Sample two card editions of the same lessons into one blind packet.

Both editions are stripped of origin and shuffled together, so the reviewer
cannot tell which pipeline wrote a card. The mapping stays in key.json.
"""
import argparse, json, random
from datetime import datetime
from pathlib import Path


def sample(cards, count, random_seed):
    if len(cards) <= count: return list(cards)
    order = list(range(len(cards)))
    random.Random(random_seed).shuffle(order)
    return [cards[index] for index in sorted(order[:count])]


p = argparse.ArgumentParser()
p.add_argument('--before', required=True)
p.add_argument('--after', required=True)
p.add_argument('--out', required=True)
p.add_argument('--lessons', type=int, default=5, help='最多取几课')
p.add_argument('--per-lesson', type=int, default=8, help='每课每版取几张卡')
p.add_argument('--seed', type=int, default=20261026)
a = p.parse_args()
before = json.loads(Path(a.before).read_text(encoding='utf8'))
after = json.loads(Path(a.after).read_text(encoding='utf8'))
shared = [key for key in before['lessons'] if key in after['lessons'] and before['lessons'][key]['cards'] and after['lessons'][key]['cards']]
shared = shared[:a.lessons]
items, key, lectures = [], [], {}
for lesson_id in shared:
    old, new = before['lessons'][lesson_id], after['lessons'][lesson_id]
    # Every card of a lesson is judged against the same lecture: the cleaned
    # transcript is shown first, the pre-cleanup wording stays collapsible.
    lectures[old['title']] = {'name': new['lectureName'] or old['lectureName'], 'text': new['lecture'] or old['lecture'],
                              'raw': old['lecture'] if old['lecture'] != new['lecture'] else ''}
    for origin, source in (('旧版', old), ('新版', new)):
        chosen = sample(source['cards'], a.per_lesson, a.seed + len(items) + (0 if origin == '旧版' else 1000))
        for card in chosen:
            items.append({'lesson': old['title'], 'origin': origin, 'title': card['title'], 'kind': card.get('kind', ''), 'text': card['text'], 'index': source['cards'].index(card)})
random.Random(a.seed).shuffle(items)
packet, mapping = [], []
for position, item in enumerate(items, 1):
    card_id = 'C' + str(position).zfill(3)
    mapping.append({'id': card_id, 'lesson': item['lesson'], 'origin': item['origin'], 'index': item['index']})
    packet.append({'id': card_id, 'lesson': item['lesson'], 'title': item['title'], 'kind': item['kind'], 'text': item['text']})
stamp = datetime.now().isoformat(timespec='seconds')
out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
(out / 'packet.json').write_text(json.dumps({'stamp': stamp, 'lectures': lectures, 'items': packet}, ensure_ascii=False, indent=1), encoding='utf8')
(out / 'key.json').write_text(json.dumps({'stamp': stamp, 'lessons': shared, 'key': mapping}, ensure_ascii=False, indent=1), encoding='utf8')
print(json.dumps({'lessons': len(shared), 'cards': len(packet), 'old': sum(1 for row in mapping if row['origin'] == '旧版'), 'new': sum(1 for row in mapping if row['origin'] == '新版')}, ensure_ascii=False))
