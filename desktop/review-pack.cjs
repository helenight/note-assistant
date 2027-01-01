// Local generator/validator/aggregator for the six-type exam review pack.
//
// Prompt prose lives in prompt-contract.cjs (REVIEW_PACK); this module only
// wires that stage and keeps the model output canonical. No network calls.
const promptContract = require('./prompt-contract.cjs');

const policyVersion = 1;

// The generated pack is intentionally compact: the contract caps each array so
// a 17-card lesson does not make the model exhaust its output budget. The
// worker's validator keeps its broader limits; this trim happens first.
const LIMITS = promptContract.REVIEW_PACK.limits;

const KINDS = Object.freeze([
  'priority', 'termsEnZh', 'definitions', 'mcq', 'fill', 'judge', 'short',
  'comparisons', 'cheatSheet',
]);

// Dedupe keys ignore whitespace and punctuation so "A 是什么？" and "A是什么?"
// are the same item.
const IGNORED = /[\s\p{P}]+/gu;

function normalizedKey(value) {
  return String(value == null ? '' : value).replace(IGNORED, '');
}

// The worker rejects the whole pack when one field exceeds its limit. Cap every
// normalized string at the worker's maximum (40k for prose, 200 for labels) so
// a long model field cannot lose an otherwise valid pack.
const MAX_TEXT = 40000;
const MAX_LABEL = 200;
function text(value, max = MAX_TEXT) {
  return Array.from(value == null ? '' : String(value).trim()).slice(0, max).join('');
}

function listOfStrings(value, max, unique) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const entry of value) {
    const item = text(entry);
    if (!item || (unique && out.includes(item))) continue;
    out.push(item);
    if (max && out.length >= max) break;
  }
  return out;
}

// Spec §7.5: only 1/2/3 are legal; every other value (including 0, 4, 9 and
// 2.6) normalizes to 2 instead of being clamped to a neighbouring star.
function starLevel(value) {
  return value === 1 || value === 2 || value === 3 ? value : 2;
}

// A shared sourceIds rule. During normalize it must be a non-empty array of
// strings found in the payload evidence, otherwise the item is dropped (null).
// Aggregation already receives normalized packs, so it only sanitizes the
// field and never re-checks membership or drops the item.
function sourceIdsOf(value, knownIds, checkKnown) {
  if (!checkKnown) {
    if (!Array.isArray(value)) return [];
    const ids = [];
    for (const id of value) {
      if (typeof id === 'string' && !ids.includes(id)) ids.push(id);
    }
    return ids;
  }
  if (!Array.isArray(value) || value.length === 0) return null;
  const ids = [];
  for (const id of value) {
    if (typeof id !== 'string') return null;
    if (!knownIds.has(id)) return null;
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

function blankCount(q) {
  return (q.match(/____/g) || []).length;
}

function buildPriority(raw, ctx) {
  const topic = text(raw.topic);
  if (!topic) return null;
  // The worker requires a non-empty types list; a priority row without one
  // cannot show likely question types, so drop it here instead of letting the
  // whole pack fail validation.
  const types = listOfStrings(raw.types, 6, true);
  if (!types.length) return null;
  const sourceIds = sourceIdsOf(raw.sourceIds, ctx.knownIds, ctx.checkKnown);
  if (!sourceIds) return null;
  return {
    topic,
    lesson: text(raw.lesson, MAX_LABEL),
    chapter: text(raw.chapter, MAX_LABEL),
    stars: starLevel(raw.stars),
    types,
    sourceIds,
  };
}

function buildTerm(raw, ctx) {
  const en = text(raw.en, MAX_LABEL), zh = text(raw.zh, MAX_LABEL);
  if (!en || !zh) return null;
  const sourceIds = sourceIdsOf(raw.sourceIds, ctx.knownIds, ctx.checkKnown);
  if (!sourceIds) return null;
  return {en, zh, stars: starLevel(raw.stars), sourceIds};
}

function buildDefinition(raw, ctx) {
  const term = text(raw.term, MAX_LABEL), definition = text(raw.definition);
  if (!term || !definition) return null;
  const sourceIds = sourceIdsOf(raw.sourceIds, ctx.knownIds, ctx.checkKnown);
  if (!sourceIds) return null;
  return {
    term,
    definition,
    points: listOfStrings(raw.points, 6, false),
    function: text(raw.function),
    stars: starLevel(raw.stars),
    sourceIds,
  };
}

function buildMcq(raw, ctx) {
  const q = text(raw.q);
  if (!q) return null;
  const options = Array.isArray(raw.options) ? raw.options.map(value => text(value)) : [];
  if (options.length !== 4 || options.some(option => !option)) return null;
  if (!Number.isInteger(raw.answer) || raw.answer < 0 || raw.answer > 3) return null;
  const sourceIds = sourceIdsOf(raw.sourceIds, ctx.knownIds, ctx.checkKnown);
  if (!sourceIds) return null;
  return {
    q,
    options,
    answer: raw.answer,
    explanation: typeof raw.explanation === 'string' ? raw.explanation.trim() : '',
    stars: starLevel(raw.stars),
    sourceIds,
  };
}

function buildFill(raw, ctx) {
  const q = text(raw.q);
  if (!q) return null;
  const blanks = blankCount(q);
  if (!blanks) return null;
  const answers = Array.isArray(raw.answers) ? raw.answers.map(value => text(value)) : [];
  if (answers.length !== blanks || answers.some(answer => !answer)) return null;
  const sourceIds = sourceIdsOf(raw.sourceIds, ctx.knownIds, ctx.checkKnown);
  if (!sourceIds) return null;
  return {
    q,
    answers,
    explanation: typeof raw.explanation === 'string' ? raw.explanation.trim() : '',
    stars: starLevel(raw.stars),
    sourceIds,
  };
}

function buildJudge(raw, ctx) {
  const q = text(raw.q), why = text(raw.why);
  if (!q || typeof raw.answer !== 'boolean' || !why) return null;
  const sourceIds = sourceIdsOf(raw.sourceIds, ctx.knownIds, ctx.checkKnown);
  if (!sourceIds) return null;
  return {q, answer: raw.answer, why, stars: starLevel(raw.stars), sourceIds};
}

function buildShort(raw, ctx) {
  const q = text(raw.q), answer = text(raw.answer);
  if (!q || !answer) return null;
  const points = listOfStrings(raw.points, 6, false);
  if (points.length < 1) return null;
  const sourceIds = sourceIdsOf(raw.sourceIds, ctx.knownIds, ctx.checkKnown);
  if (!sourceIds) return null;
  return {q, points, answer, stars: starLevel(raw.stars), sourceIds};
}

function buildComparison(raw, ctx) {
  const title = text(raw.title, MAX_LABEL);
  if (!title) return null;
  const columns = Array.isArray(raw.columns) ? raw.columns.map(value => text(value)) : [];
  if (columns.length < 2 || columns.length > 4 || columns.some(column => !column)) return null;
  if (!Array.isArray(raw.rows) || raw.rows.length < 2 || raw.rows.length > 6) return null;
  const rows = [];
  for (const row of raw.rows) {
    if (!Array.isArray(row) || row.length !== columns.length) return null;
    // `value == null ? '' : String(value)` keeps a numeric 0 as '0'.
    const cells = row.map(value => (value == null ? '' : String(value)).trim());
    if (cells.some(cell => !cell)) return null;
    rows.push(cells);
  }
  const sourceIds = sourceIdsOf(raw.sourceIds, ctx.knownIds, ctx.checkKnown);
  if (!sourceIds) return null;
  return {title, columns, rows, stars: starLevel(raw.stars), sourceIds};
}

function buildCheatSheet(raw, ctx) {
  const label = text(raw.label, MAX_LABEL), value = text(raw.value);
  if (!label || !value) return null;
  const sourceIds = sourceIdsOf(raw.sourceIds, ctx.knownIds, ctx.checkKnown);
  if (!sourceIds) return null;
  return {label, value, stars: starLevel(raw.stars), sourceIds};
}

const BUILDERS = Object.freeze({
  priority: buildPriority,
  termsEnZh: buildTerm,
  definitions: buildDefinition,
  mcq: buildMcq,
  fill: buildFill,
  judge: buildJudge,
  short: buildShort,
  comparisons: buildComparison,
  cheatSheet: buildCheatSheet,
});

function dedupeKey(kind, item) {
  switch (kind) {
    case 'priority': return normalizedKey(item.topic);
    case 'termsEnZh': return normalizedKey(item.en);
    case 'definitions': return normalizedKey(item.term);
    case 'mcq':
    case 'fill':
    case 'judge':
    case 'short': return normalizedKey(item.q);
    case 'comparisons': return normalizedKey(item.title) + '\u0000' + item.columns.map(normalizedKey).join('\u0000');
    case 'cheatSheet': return normalizedKey(item.label);
    default: return '';
  }
}

function canonicalList(kind, value, ctx) {
  if (!Array.isArray(value)) return [];
  const out = [], seen = new Set();
  for (const raw of value) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const item = BUILDERS[kind](raw, ctx);
    if (!item) continue;
    const key = dedupeKey(kind, item);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

// The prompt only reads these fields. The worker snapshot additionally carries
// review metadata (uncertainties, recording markers, usage, role/authority
// descriptors, audio and page evidence) that can multiply the payload several
// times over without giving the model anything it can use.
function minimalBlock(block) {
  return {
    id: block.id,
    title: block.title == null ? '' : String(block.title),
    text: block.text == null ? '' : String(block.text),
    sourceIds: Array.isArray(block.sourceIds) ? block.sourceIds : [],
    chapter: block.chapter == null ? '' : String(block.chapter),
  };
}

function minimalEvidence(entry) {
  // The prompt only needs the evidence id and its text. Location, lesson and
  // chapter are repeated on every row and inflated a full-lesson payload past
  // the 300k input guard; the worker snapshot keeps them for the UI.
  return {
    id: entry.id,
    text: entry.text == null ? '' : String(entry.text),
  };
}

function minimalLesson(lesson) {
  return {
    id: lesson.id,
    title: lesson.title == null ? '' : String(lesson.title),
    chapter: lesson.chapter == null ? '' : String(lesson.chapter),
  };
}

function messages(snap, common) {
  const source = snap && typeof snap === 'object' ? snap : {};
  const blocks = (Array.isArray(source.blocks) ? source.blocks : []).filter(item => item && typeof item === 'object').map(minimalBlock);
  const evidence = (Array.isArray(source.evidence) ? source.evidence : []).filter(item => item && typeof item === 'object').map(minimalEvidence);
  const lessons = (Array.isArray(source.lessons) ? source.lessons : []).filter(item => item && typeof item === 'object').map(minimalLesson);
  return promptContract.stage({
    base: common || '',
    system: promptContract.REVIEW_PACK.system,
    quality: [promptContract.REVIEW_PACK.quality, promptContract.STUDY_NOTE.assessment].join('\n'),
    task: promptContract.REVIEW_PACK.task,
    contract: promptContract.REVIEW_PACK.contract,
    payload: {lessons, blocks, evidence},
  });
}

function normalize(raw, {lessonId, evidence} = {}) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const knownIds = new Set(
    (Array.isArray(evidence) ? evidence : [])
      .map(entry => entry && entry.id)
      .filter(id => id != null)
  );
  const ctx = {knownIds, checkKnown: true};
  const pack = {};
  for (const kind of KINDS) {
    const list = canonicalList(kind, input[kind], ctx);
    const cap = LIMITS[kind];
    pack[kind] = Number.isInteger(cap) && cap >= 0 ? list.slice(0, cap) : list;
  }
  pack.meta = {lessonId};
  return pack;
}

function lessonIdOf(pack) {
  if (pack.meta && pack.meta.lessonId != null) return pack.meta.lessonId;
  if (pack.lessonId != null) return pack.lessonId;
  return undefined;
}

function aggregate(packs, lessons) {
  const order = new Map();
  if (Array.isArray(lessons)) {
    lessons.forEach((lesson, index) => {
      if (lesson && lesson.id != null && !order.has(lesson.id)) order.set(lesson.id, index);
    });
  }
  const ordered = (Array.isArray(packs) ? packs : [])
    .filter(pack => pack && typeof pack === 'object')
    .map((pack, index) => ({pack, index, lessonId: lessonIdOf(pack)}))
    .sort((left, right) => {
      const leftRank = order.has(left.lessonId) ? order.get(left.lessonId) : Infinity;
      const rightRank = order.has(right.lessonId) ? order.get(right.lessonId) : Infinity;
      return leftRank === rightRank ? left.index - right.index : leftRank - rightRank;
    });

  // Aggregate items are already normalized; only re-canonicalize fields, never
  // re-check sourceIds against a lesson's evidence set.
  const ctx = {knownIds: new Set(), checkKnown: false};
  const merged = {};
  for (const kind of KINDS) {
    const byKey = new Map();
    for (const {pack} of ordered) {
      const list = Array.isArray(pack[kind]) ? pack[kind] : [];
      for (const raw of list) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
        const item = BUILDERS[kind](raw, ctx);
        if (!item) continue;
        const key = dedupeKey(kind, item);
        const existing = byKey.get(key);
        // Equal stars keep the earlier lesson's item (first insert wins).
        if (!existing || item.stars > existing.stars) byKey.set(key, item);
      }
    }
    merged[kind] = [...byKey.values()];
  }

  const lessonIds = [];
  for (const {lessonId} of ordered) {
    if (lessonId != null && !lessonIds.includes(lessonId)) lessonIds.push(lessonId);
  }
  merged.meta = {lessonIds, generatedAt: new Date().toISOString()};
  return merged;
}

function isStale(pack, notesJobId, fingerprint) {
  const meta = pack && pack.meta;
  return !(meta && meta.notesJobId === notesJobId && meta.notesFingerprint === fingerprint);
}

module.exports = {policyVersion, messages, normalize, aggregate, isStale};
