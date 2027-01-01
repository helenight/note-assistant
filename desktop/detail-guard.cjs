// Local guard for study-note details. The body guard (term-guard) only marks
// unsupported names/numbers in the main text; details are optional study aids,
// so an unsupported cue, question, term or example sentence is removed rather
// than shown to the learner as if it were classroom evidence.
const { unsupported } = require('./term-guard.cjs');

const version = 1;

function evidenceList(value) {
  if (Array.isArray(value)) return value.filter(item => typeof item === 'string' && item.trim());
  if (typeof value === 'string' && value.trim()) return [value];
  return [];
}

function sentenceParts(value) {
  const text = String(value || '');
  const parts = [];
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (/[。！？!?；;]/.test(text[index])) {
      parts.push(text.slice(start, index + 1));
      start = index + 1;
    }
  }
  if (start < text.length) parts.push(text.slice(start));
  return parts;
}

function cleanText(value, evidence, glossary) {
  const parts = sentenceParts(value);
  const kept = [];
  const removed = [];
  for (const part of parts) {
    const valueText = part.trim();
    if (!valueText) continue;
    if (unsupported(valueText, evidence, glossary).length) removed.push(valueText);
    else kept.push(part);
  }
  return { text: kept.join('').trim(), removed };
}

function filterCues(cues, evidence, glossary) {
  const kept = [];
  const removed = [];
  for (const cue of Array.isArray(cues) ? cues : []) {
    const text = String(cue || '').trim();
    if (!text) continue;
    if (unsupported(text, evidence, glossary).length) removed.push(text);
    else kept.push(text);
  }
  return { cues: kept, removed };
}

function filterQuestions(questions, evidence, glossary) {
  const kept = [];
  const removed = [];
  for (const question of Array.isArray(questions) ? questions : []) {
    const q = String(question && question.q || '').trim();
    const a = String(question && question.a || '').trim();
    if (!q || !a) continue;
    if (unsupported(q + '\n' + a, evidence, glossary).length) removed.push({ q, a });
    else kept.push({ q, a });
  }
  return { questions: kept, removed };
}

function filterDetails(block, evidenceValue, glossary = new Set()) {
  const evidence = evidenceList(evidenceValue);
  const removed = { terms: [], example: [], confusion: [], cues: [], questions: [], links: [] };
  if (!evidence.length) return { block, removed, skipped: true };

  const terms = [];
  for (const item of Array.isArray(block.terms) ? block.terms : []) {
    const term = String(item && item.term || '').trim();
    const meaning = String(item && item.meaning || '').trim();
    // The compact index has already been checked against the lecture and
    // selected pages. A missing translation is not a missing definition.
    if (block.readingLayout === 2 && term) { terms.push({term, meaning}); continue; }
    if (!term || !meaning) continue;
    if (unsupported(term + '\n' + meaning, evidence, glossary).length) removed.terms.push(term);
    else terms.push({ term, meaning });
  }
  block.terms = terms;

  if (block.example && typeof block.example.text === 'string') {
    const result = cleanText(block.example.text, evidence, glossary);
    block.example = result.text ? { ...block.example, text: result.text } : null;
    removed.example.push(...result.removed);
  }

  if (typeof block.confusion === 'string' && block.confusion.trim()) {
    const result = cleanText(block.confusion, evidence, glossary);
    block.confusion = block.readingLayout === 2 && result.removed.length ? '' : result.text || '';
    removed.confusion.push(...result.removed);
  }

  const cues = filterCues(block.cues, evidence, glossary);
  block.cues = cues.cues;
  removed.cues.push(...cues.removed);

  const questions = filterQuestions(block.questions, evidence, glossary);
  block.questions = questions.questions;
  removed.questions.push(...questions.removed);

  block.links = (Array.isArray(block.links) ? block.links : []).map(link => {
    if (!link || typeof link !== 'object') return link;
    const reason = String(link.reason || '').trim();
    if (!reason || !unsupported(reason, evidence, glossary).length) return link;
    removed.links.push(reason);
    return { ...link, reason: '' };
  });

  return {
    block,
    removed,
    counts: Object.fromEntries(Object.entries(removed).map(([key, value]) => [key, value.length])),
    skipped: false,
  };
}

module.exports = {
  version,
  evidenceList,
  sentenceParts,
  cleanText,
  filterCues,
  filterQuestions,
  filterDetails,
};
