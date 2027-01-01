// Local guard for the shadow route: names and long numbers that do not occur
// anywhere in the card's own classroom evidence are marked for confirmation.
// Nothing is deleted; the card keeps its body and gains a short caution line.
const version = 1;
const MAX_TERMS = 8;

function unique(values) { return [...new Set(values)]; }

function latinTerms(text) {
  // A hyphen joining Latin and Chinese text is a separator, not part of
  // the name. Keep internal hyphens (IL-2, HLA-B27) for evidence checks.
  const found = String(text || '').match(/[A-Za-z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)*/g) || [];
  return unique(found.filter(term =>
    term.length >= 3 && !isEvidenceId(term) &&
    (/\d/.test(term) ||                      // HSP70, IRE1, ATF6, Sar1, Sec19
    (term.length >= 4 && /^[A-Z][A-Z0-9-]*$/.test(term))) // PERK, SNARE, mTOR
  ));
}

function isEvidenceId(token) {
  return /^[0-9a-f]{16,}$/i.test(String(token || ''));
}

// Only long numbers are checked (20000, 120000, 3.5). Short values such as
// "2 nm" are commonly spoken as "两个纳米" and would be false positives.
function longNumbers(text) {
  // LaTeX thousands separators (20\,000) must not turn into a "000" term.
  const normalized = String(text || '').replace(/\\[,;:!]/g, '');
  const found = normalized.match(/\d[\d,.]{2,}/g) || [];
  return unique(found.map(value => value.replace(/,/g, '')).filter(value =>
    value.replace('.', '').length >= 3 && !/^0+$/.test(value)));
}

function stripInlineIds(text) {
  return String(text || '')
    .replace(/\s*\[[0-9a-f]{16,}\]/g, '')
    .replace(/\[[0-9a-f]{16,}\]/g, '')
    .replace(/\b[0-9a-f]{24,}\b/gi, '');
}

function numberSupported(value, haystack) {
  const pattern = new RegExp('(^|[^\\d])' + value.replace(/\./g, '\\.') + '($|[^\\d])');
  return pattern.test(haystack);
}

function unsupported(text, evidenceTexts, glossary = new Set()) {
  const haystack = evidenceTexts.join('\n').toLowerCase().replace(/\\[,;:!]/g, '');
  const known = new Set([...glossary].map(value => String(value || '').toLowerCase()));
  const terms = latinTerms(text).filter(term => !haystack.includes(term.toLowerCase()) && !known.has(term.toLowerCase()));
  const numbers = longNumbers(text).filter(value => !numberSupported(value, haystack));
  return unique([...terms, ...numbers]).slice(0, MAX_TERMS);
}

function cautionLine(terms) {
  return '待确认：课堂转写中未出现「' + terms.join('、') + '」，名称或数值需对照课件核实。';
}

function apply(cards, evidenceById, {glossary = new Set()} = {}) {
  let flagged = 0;
  const report = [];
  for (const card of cards) {
    card.text = stripInlineIds(card.text);
    if (card.expandedDetails) card.expandedDetails = stripInlineIds(card.expandedDetails);
    const ids = Array.isArray(card.sourceIds) ? card.sourceIds : [];
    const evidence = ids.map(id => evidenceById.get ? evidenceById.get(id) : evidenceById[id]).filter(text => typeof text === 'string' && text.trim());
    if (!evidence.length) continue;
    const terms = unsupported([card.text, card.expandedDetails].join('\n'), evidence, glossary);
    if (!terms.length) continue;
    flagged++;
    card.termChecks = { version, unverified: terms };
    card.text += '\n\n' + cautionLine(terms);
    report.push({ key: card.key, terms });
  }
  return { version, flagged, cards: report };
}

module.exports = { version, latinTerms, longNumbers, stripInlineIds, unsupported, cautionLine, apply };
