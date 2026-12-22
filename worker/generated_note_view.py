"""Separate fresh generated process notes from classroom knowledge, locally."""
import re


def separate_generated_notes(snapshot, result, card_hash):
    quality = result.get('quality', {})
    if not snapshot.get('automaticNotes') or snapshot.get('generatedViewVersion', 0) < 1 or quality.get('workflow') != 'grounded_cards_v3':
        return
    previous = quality.get('generatedView', {})
    moved = list(previous.get('movedProcessingNotes', []))
    duplicates = list(previous.get('removedDuplicateSections', []))
    changes = list(previous.get('changes', []))
    science = quality.get('scientificDoubts', {})
    risks = science.get('risks', [])
    excluded = []
    excluded_resolutions = list(previous.get('excludedProcessResolutions', []))
    newly_excluded_resolutions = []
    verification = result.get('professionalVerification') or quality.get('professionalVerification') or {}
    verified_items = verification.get('items', [])
    duplicate_count = previous.get('duplicateSections', 0)

    def remember(rows, row):
        if not any(old['cardKey'] == row['cardKey'] and old['text'] == row['text'] for old in rows):
            rows.append(row)

    def process_paragraph(text):
        if not re.match(r'^(?:【资料疑点】|资料疑点[:：])', text):
            return False
        return ('候选笔记' in text and any(word in text for word in ('已删除', '无课堂支持', '未讲授'))) or ('未讲授' in text and '仅作为课件图事实记录' in text)

    for card in result.get('blocks', []):
        before = card['text']
        paragraphs = re.split(r'\n\s*\n', before)
        removed = [part for part in paragraphs if process_paragraph(part.strip())]
        # A fact checker can turn an unspoken process note into a factual
        # sentence. Its explicit process provenance still cannot authorize a
        # new classroom assertion, regardless of whether the fact is true.
        resolved_process = [item for item in verified_items if item.get('cardKey') == card['key'] and process_paragraph(item.get('before', '').strip()) and item.get('after') and paragraphs.count(item['after']) == 1]
        removed += [item['after'] for item in resolved_process if item['after'] not in removed]
        text = '\n\n'.join(part for part in paragraphs if part not in removed)
        # Exclude only risks about the removed process prose. A real assertion
        # repeated elsewhere in the card must retain its scientific risk.
        bare = text
        for risk in risks:
            if risk.get('cardKey') == card['key']:
                bare = bare.replace('> **资料疑点（暂不作为确定结论）**：' + risk.get('concern', ''), '')
        local_excluded = [risk for risk in risks if risk.get('cardKey') == card['key'] and len(risk.get('quote', '')) >= 8 and any(risk['quote'] in part for part in removed) and risk['quote'] not in bare]
        for risk in local_excluded:
            text = text.replace('> **资料疑点（暂不作为确定结论）**：' + risk.get('concern', ''), '')
        parts = re.split(r'(?m)(?=^#{1,6}\s+)', text)
        kept, repeated = [], []
        for part in parts:
            if part.lstrip().startswith('#') and kept and part.strip() == kept[-1].strip():
                repeated.append(part.strip())
            else:
                kept.append(part)
        text = ''.join(kept)
        if not removed and not repeated:
            continue
        if removed or repeated:
            text = re.sub(r'\n{3,}', '\n\n', text).strip()
        if not text.strip():
            continue  # Never silently replace an entire card with an empty one.
        if text != before:
            old_hash = card_hash(card)
            card['text'] = text
            card['summaryExcludedQuotes'] = [quote for quote in card.get('summaryExcludedQuotes', []) if not any(quote == risk.get('quote') for risk in local_excluded)]
            changes.append(dict(cardKey=card['key'], beforeCardHash=old_hash, afterCardHash=card_hash(card)))
            for part in removed:
                remember(moved, dict(cardKey=card['key'], text=part, sourceIds=card.get('sourceIds', [])))
            for part in repeated:
                remember(duplicates, dict(cardKey=card['key'], text=part))
            duplicate_count += len(repeated)
            excluded.extend(local_excluded)
            newly_excluded_resolutions.extend(resolved_process)
            for item in resolved_process:
                if item not in excluded_resolutions:
                    excluded_resolutions.append(item)

    if excluded or newly_excluded_resolutions:
        science['risks'] = [risk for risk in risks if risk not in excluded]
        science.setdefault('excludedMetaRisks', []).extend(excluded)
        seen = set()
        for verification in (result.get('professionalVerification'), quality.get('professionalVerification')):
            if isinstance(verification, dict) and id(verification) not in seen:
                seen.add(id(verification))
                items = verification.get('items', [])
                removed_items = [item for item in items if item in newly_excluded_resolutions]
                verification['items'] = [item for item in items if item not in removed_items]
                verification['resolved'] = max(0, verification.get('resolved', 0) - len(removed_items))
                for field, decision in (('corrected', 'correct'), ('retained', 'retain')):
                    if field in verification:
                        verification[field] = max(0, verification[field] - sum(item.get('decision') == decision for item in removed_items))
                verification['excludedMetaRisks'] = verification.get('excludedMetaRisks', 0) + len(excluded) + len(removed_items)
                verification['remaining'] = len(science['risks'])
    quality['generatedView'] = dict(version=1, movedProcessingNotes=moved, removedDuplicateSections=duplicates, duplicateSections=duplicate_count, excludedProcessResolutions=excluded_resolutions, changes=changes, noCloudCharge=True, scientificResolutionClaimed=False)
