// study_notes_v1: atomic, exam-ready notes with coverage audit and recall aids.
//
// This route deliberately replaces the textbook-section writer. A textbook
// section is still kept as the invisible map/coverage key, but every confirmed
// classroom segment (including "课堂补充（未对应教材节）") must be covered by a
// note or omitted with a reason. All prompt rules live in prompt-contract.cjs;
// this module only assembles payloads and performs local, deterministic work.
const promptContract = require('./prompt-contract.cjs');
const coverage = require('./study-note-coverage.cjs');
const detailGuard = require('./detail-guard.cjs');
const titleQuality = require('./title-quality.cjs');
const termGuard = require('./term-guard.cjs');
const doubtResolver = require('./doubt-resolver.cjs');
const cardLength = require('./card-length.cjs');
const cardStructure = require('./card-structure.cjs');
const noteSummary = require('./note-summary.cjs');
const { shortTitle } = require('./topic-title.cjs');

const STUDY = promptContract.STUDY_NOTE;
const policyVersion = 3;
const routeVersion = 1;
const VALID_KINDS = new Set(['概念', '结构', '功能', '机制', '比较', '实验', '推导', '例题', '待确认']);
const SECTION_KINDS = new Set(STUDY.sectionKinds);
// comparisons is [min, max] in the v2 contract. The review pack may legitimately
// contain zero tables, so this is only an upper bound.
const COMPARISON_MAX = Array.isArray(STUDY.limits.comparisons)
  ? Number(STUDY.limits.comparisons[1]) || 0
  : Number(STUDY.limits.comparisons) || 0;
// The numeric synthesis/confusions/examQuestions limits are fill targets. The
// prose ranges in the contract are the completeness minima (0–5, 3–8, 5–10).
const EXTRAS_MINIMUMS = Object.freeze({
  synthesis: 1,
  confusions: 3,
  examQuestions: 5,
  reviewStages: STUDY.limits.reviewStages,
});
const { DEFAULT_FLASH: USER_MODEL } = require('./model-protocol.cjs');

function textOf(source) {
  return String(source && (source.cleanText || source.text) || '').trim();
}

// Preserve falsy cell values such as numeric 0; only null/undefined are empty.
function stringOf(value) {
  return value == null ? '' : String(value);
}

function sourcesOf(snap) {
  return (snap && Array.isArray(snap.evidence) ? snap.evidence : [])
    .filter(source => source && source.role === 'lecture' && textOf(source))
    .map(source => ({
      ...source,
      text: textOf(source),
      originalText: String(source.text || ''),
      sectionTitle: String(source.sectionTitle || '').trim(),
    }));
}

function visibleChars(value) {
  return Array.from(String(value || '').replace(/\s+/g, '')).length;
}

function clamp(value, max) {
  const text = String(value || '').trim();
  return Array.from(text).length > max ? Array.from(text).slice(0, max).join('').replace(/[，,、；;：:\s]+$/, '') : text;
}

function baseCommon(common) {
  return promptContract.scopedCommon(String(common || promptContract.common()));
}

function plan(snap) {
  const lecture = sourcesOf(snap);
  const lectureChars = lecture.reduce((sum, source) => sum + source.text.length, 0);
  return {
    workflow: 'study_notes_v1',
    routeVersion,
    policyVersion,
    titlePolicy: 'short',
    stageCount: 7,
    maxStages: 21,
    lectureChars,
    sectionLimit: 18,
    stageBudgets: [
      { role: 'outline', input: Math.max(1, lectureChars), output: 8192, thinking: 0, calls: 1 },
      { role: 'framework', input: Math.max(1, Math.min(lectureChars, 12000)), output: 4096, thinking: 0, calls: 1 },
      { role: 'writer', input: Math.max(1, Math.min(lectureChars, 6000)), output: 16384, thinking: 0, calls: STUDY.limits.maxWriterCalls },
      { role: 'critic', input: Math.max(1, Math.min(lectureChars, 16000)), output: 8192, thinking: 0, calls: 1 },
      { role: 'extras', input: Math.max(1, Math.min(lectureChars, 16000)), output: 16384, thinking: 0, calls: 3 },
      { role: 'coverage', input: Math.max(1, Math.min(lectureChars, 16000)), output: 8192, thinking: 0, calls: 1 },
      { role: 'title', input: 4096, output: 4096, thinking: 0, calls: 1 },
    ],
  };
}

function outlineMessages(snap, common, units) {
  return promptContract.stage({
    base: baseCommon(common),
    system: STUDY.outlineSystem,
    quality: STUDY.atomic,
    task: STUDY.outlineTask,
    contract: STUDY.outlineContract,
    payload: {
      lesson: {
        course: String(snap && snap.course || ''),
        title: String(snap && (snap.name || snap.lesson) || ''),
        lectureChars: units.reduce((sum, unit) => sum + unit.text.length, 0),
      },
      units: units.map(unit => ({
        id: unit.id,
        label: unit.label,
        textbook: !!unit.textbook,
        text: unit.text,
      })),
    },
  });
}

function frameworkMessages(quote, outline, common) {
  const snap = quote.snap || {};
  const units = quote.units || [];
  const byId = new Map(units.flatMap(unit => unit.ids.map(id => [id, unit])));
  const notes = outline.notes.map(note => ({
    key: note.key,
    title: note.title,
    objective: note.objective,
    kind: note.kind,
    textbookSection: note.textbookSection,
    excerpt: note.sourceIds.map(id => byId.get(id)?.text || '').join('').slice(0, 600),
  }));
  return promptContract.stage({
    base: baseCommon(common),
    system: STUDY.frameworkSystem,
    quality: STUDY.link,
    task: STUDY.frameworkTask,
    contract: STUDY.frameworkContract,
    payload: {
      notes,
      textbookOutline: String(quote.outlineText || '').slice(0, 3000),
    },
  });
}

function writerMessages(quote, cluster, common, keyPoints = {}) {
  const snap = quote.snap || {};
  const byId = new Map(sourcesOf(snap).map(source => [source.id, source]));
  const allowed = [...new Set(cluster.flatMap(note => note.sourceIds))];
  const glossary = String(quote.glossaryText || '').trim();
  return promptContract.stage({
    base: baseCommon(common),
    system: STUDY.writerSystem,
    quality: [STUDY.writerQuality, STUDY.body, glossary].filter(Boolean).join('\n'),
    task: STUDY.writerTask,
    contract: STUDY.writerContract,
    payload: {
      notes: cluster.map(note => ({
        key: note.key,
        title: note.title,
        objective: note.objective,
        kind: note.kind,
        allowedSourceIds: note.sourceIds,
        keyPoints: Array.isArray(keyPoints[note.key]) ? keyPoints[note.key].slice(0, 5) : [],
      })),
      evidence: allowed.map(id => ({ id, text: byId.get(id)?.text || '' })).filter(item => item.text),
    },
  });
}

function criticMessages(quote, blocks, outline, common) {
  const snap = quote.snap || {};
  const byId = new Map(sourcesOf(snap).map(source => [source.id, source]));
  const ids = [...new Set(blocks.flatMap(block => block.sourceIds || []))];
  return promptContract.stage({
    base: baseCommon(common),
    system: STUDY.criticSystem,
    quality: STUDY.coverage,
    task: STUDY.criticTask,
    contract: STUDY.criticContract,
    payload: {
      cards: blocks.map(block => ({
        key: block.key,
        title: block.title,
        text: block.text,
        sourceIds: block.sourceIds,
        core: block.core || '',
      })),
      units: (quote.units || []).map(unit => ({ id: unit.id, label: unit.label, textbook: !!unit.textbook, ids: unit.ids })),
      omissions: outline.omissions,
      unassigned: outline.unassigned,
      evidence: ids.map(id => ({ id, text: byId.get(id)?.text || '' })).filter(item => item.text),
    },
  });
}

function extrasMessages(quote, blocks, framework, common) {
  return promptContract.stage({
    base: baseCommon(common),
    system: STUDY.extrasSystem,
    quality: [STUDY.comparison, STUDY.synthesis, STUDY.confusion, STUDY.exam, STUDY.review].join('\n'),
    task: STUDY.extrasTask,
    contract: STUDY.extrasContract,
    payload: {
      cards: blocks.map(block => ({
        key: block.key,
        title: block.title,
        core: block.core || '',
        text: block.text,
        sourceIds: block.sourceIds,
        confusion: block.confusion || '',
        questions: block.questions || [],
      })),
      framework: {
        nodes: Array.isArray(framework.nodes) ? framework.nodes.map(node => ({ key: node.key, points: node.points || [], relations: node.relations || [] })) : [],
        comparisons: Array.isArray(framework.comparisons) ? framework.comparisons.slice(0, COMPARISON_MAX) : [],
      },
    },
  });
}

function coverageRepairMessages(quote, units, common, { maxBlocks = 1 } = {}) {
  return promptContract.stage({
    base: baseCommon(common),
    system: STUDY.coverageRepairSystem,
    quality: STUDY.coverage,
    task: STUDY.coverageRepairTask,
    contract: STUDY.coverageRepairContract,
    payload: {
      maxBlocks: Math.max(1, Number(maxBlocks) || 1),
      units: units.map(unit => ({ id: unit.id, label: unit.label, textbook: !!unit.textbook, sourceIds: unit.ids, text: unit.text })),
    },
  });
}

function coverageMergeMessages(quote, units, blocks, common, { maxUpdates = 2 } = {}) {
  return promptContract.stage({
    base: baseCommon(common),
    system: STUDY.coverageMergeSystem,
    quality: STUDY.coverage,
    task: STUDY.coverageMergeTask,
    contract: STUDY.coverageMergeContract,
    payload: {
      maxUpdates: Math.max(1, Number(maxUpdates) || 1),
      units: units.map(unit => ({ id: unit.id, label: unit.label, textbook: !!unit.textbook, sourceIds: unit.ids, text: unit.text })),
      cards: blocks.map(block => ({ key: block.key, title: block.title, core: block.core || '', headings: (block.sections || []).map(section => section.heading) })),
    },
  });
}

// Flow nodes are stored without arrows: the writer may split a mechanism across
// several items, each with its own arrow, and the renderer adds the arrows back.
function flowNodes(items) {
  const values = Array.isArray(items) ? items.flat(Infinity) : typeof items === 'string' ? [items] : [];
  const nodes = [];
  for (const value of values) {
    for (const node of stringOf(value).split(/\s*(?:—>|->|→|⇒)\s*/)) {
      const text = node.trim();
      if (!text) continue;
      if (nodes[nodes.length - 1] !== text) nodes.push(text);
    }
  }
  return nodes;
}

function normalizeSections(raw) {
  const sections = [];
  for (const item of Array.isArray(raw && raw.sections) ? raw.sections : []) {
    if (sections.length >= STUDY.limits.maxSections) break;
    const heading = String(item && item.heading || '').trim();
    const kind = SECTION_KINDS.has(item && item.kind) ? item.kind : 'bullets';
    if (!heading) continue;
    if (kind === 'table') {
      const columns = (Array.isArray(item.columns) ? item.columns : []).map(value => stringOf(value).trim());
      if (columns.length < 2 || columns.length > STUDY.limits.maxTableColumns || columns.some(column => !column)) continue;
      const rows = (Array.isArray(item.rows) ? item.rows : [])
        .filter(row => Array.isArray(row) && row.length === columns.length && row.every(cell => stringOf(cell).trim()))
        .map(row => row.map(cell => stringOf(cell).trim()))
        .slice(0, STUDY.limits.maxTableRows);
      if (rows.length < 2) continue;
      sections.push({ heading, kind, items: [], columns, rows });
      continue;
    }
    if (kind === 'flow') {
      const nodes = flowNodes(item.items);
      if (nodes.length < STUDY.limits.minFlowNodes || nodes.length > STUDY.limits.maxFlowNodes) continue;
      sections.push({ heading, kind, items: nodes });
      continue;
    }
    const values = Array.isArray(item && item.items) ? item.items : typeof item?.items === 'string' ? [item.items] : [];
    const items = values.map(value => stringOf(value).trim()).filter(Boolean);
    if (!items.length) continue;
    // Keep a single-item legacy section; the structural check reports density.
    const max = kind === 'paragraph' ? 3 : STUDY.limits.maxSectionItems;
    sections.push({ heading, kind, items: items.slice(0, max) });
  }
  return sections;
}

function stripItemNumber(value) {
  return String(value || '').replace(/^\s*(?:\d+[.、)]|[（(]\d+[）)])\s*/, '').trim();
}

function serializeSections(sections) {
  const lines = [];
  for (const section of Array.isArray(sections) ? sections : []) {
    const heading = String(section && section.heading || '').trim();
    if (!heading) continue;
    const kind = SECTION_KINDS.has(section.kind) ? section.kind : 'bullets';
    let body = '';
    if (kind === 'table') {
      body = markdownTable(section.columns, section.rows);
    } else if (kind === 'flow') {
      body = flowNodes(section.items).join(' → ');
    } else {
      const items = (Array.isArray(section.items) ? section.items : []).map(stripItemNumber).filter(Boolean);
      if (kind === 'paragraph') {
        body = items.join('\n\n');
      } else {
        const steps = kind === 'steps' || /步骤|过程|机制|途径|通路/.test(heading);
        body = items.map((item, index) => steps ? `${index + 1}. ${item}` : `（${index + 1}）${item}`).join('\n');
      }
    }
    if (!body) continue;
    lines.push('## ' + heading, body);
  }
  return lines.join('\n\n').trim();
}

function serializeNote(block) {
  const core = coreOf({core: block.core || block.title});
  const sections = Array.isArray(block.sections) ? block.sections : normalizeSections(block);
  return [core, serializeSections(sections)].filter(Boolean).join('\n\n').trim();
}

function normalizeLinks(raw, note, byKey) {
  const links = [];
  for (const item of Array.isArray(raw && raw.links) ? raw.links : []) {
    const to = String(item && item.to || '').trim();
    if (!to || to === note.key || !byKey.has(to) || links.some(link => link.to === to)) continue;
    const type = ['先修', '对比', '因果', '并列'].includes(item.type) ? item.type : '对比';
    const reason = String(item.reason || '').trim().slice(0, 240);
    const title = String(byKey.get(to) || '').trim().slice(0, 200);
    links.push(title ? { to, type, reason, title } : { to, type, reason });
    if (links.length >= STUDY.limits.maxLinksPerNote) break;
  }
  return links;
}

function emphasisFor(block, evidenceText) {
  const cue = /(重点|掌握|记住|考试|考点|必考)/.test(String(evidenceText || ''));
  return cue ? '重点' : '一般';
}

function coreOf(block) {
  return clamp(block && block.core, STUDY.limits.maxCoreChars);
}

function normalizeBlock(raw, note, quote) {
  const byId = new Map(sourcesOf(quote.snap || {}).map(source => [source.id, source]));
  const byKey = quote.byKey instanceof Map ? quote.byKey : new Map();
  const kind = STUDY.kinds[String(raw && raw.kind || note.kind || '概念')] || note.kind || '概念';
  const source = coverage.normalizeSourceIds(raw, {
    allowedSourceIds: new Set(note.sourceIds),
    unitIds: quote.unitIds,
    lectureIds: quote.lectureIds,
    fallbackIds: note.sourceIds,
  });
  const evidenceText = source.sourceIds.map(id => byId.get(id)?.text || '').join('\n');
  const priority = [1, 2, 3].includes(Number(raw && raw.priority)) ? Number(raw.priority) : 2;
  const cues = (Array.isArray(raw && raw.cues) ? raw.cues : []).map(value => String(value || '').trim()).filter(Boolean).slice(0, STUDY.limits.maxCues);
  const questions = (Array.isArray(raw && raw.questions) ? raw.questions : []).filter(item => item && typeof item.q === 'string' && typeof item.a === 'string' && item.q.trim() && item.a.trim()).map(item => ({ q: String(item.q).trim().slice(0, 500), a: String(item.a).trim().slice(0, 1200) })).slice(0, STUDY.limits.maxQuestions);
  const block = {
    key: note.key,
    title: shortTitle(String(raw && raw.title || note.title || ''), { max: 24 }) || note.title,
    titleAnchor: String(raw && raw.titleAnchor || note.objective || note.title || '').trim().slice(0, 80),
    kind: VALID_KINDS.has(kind) ? kind : '概念',
    priority,
    // Keep the normalized core itself within the contract, not only the
    // serialized body. applyCritic and doubtResolver compare against this
    // value; an unclamped core would be compared against a clamped body.
    core: coreOf({core: String(raw && raw.core || '').trim() || note.objective || note.title}),
    sections: normalizeSections(raw),
    terms: Array.isArray(raw && raw.terms) ? raw.terms.filter(item => item && typeof item.term === 'string' && item.term.trim()).map(item => ({ term: String(item.term).trim().slice(0, 80), meaning: String(item.meaning || '').trim().slice(0, 240) })).slice(0, STUDY.limits.maxTerms) : [],
    example: raw && raw.example && typeof raw.example === 'object' && raw.example.text ? { kind: String(raw.example.kind || '例子').slice(0, 20), text: String(raw.example.text).trim().slice(0, 1200) } : null,
    confusion: String(raw && raw.confusion || '').trim().slice(0, 800),
    cues,
    questions,
    links: normalizeLinks(raw, note, byKey),
    sourceIds: source.sourceIds,
    doubts: Array.isArray(raw && raw.doubts) ? raw.doubts.filter(item => item && typeof item.quote === 'string' && item.quote.trim()).slice(0, 20) : [],
    textbookSection: note.textbookSection || '',
    section: '课堂知识',
    emphasis: emphasisFor(raw, evidenceText),
  };
  block.text = serializeNote(block);
  if (!block.questions.length) {
    const cue = block.cues[0] || `请用自己的话解释“${block.title}”的核心内容。`;
    block.questions.push({ q: /[？?]$/.test(cue) ? cue : cue.replace(/[。！!；;，,]+$/, '') + '？', a: block.core });
  }
  return block;
}

function normalizeFramework(raw, notes) {
  const keys = new Set(notes.map(note => note.key));
  const nodes = [];
  for (const item of Array.isArray(raw && raw.nodes) ? raw.nodes : []) {
    if (!item || !keys.has(item.key)) continue;
    const relations = [];
    for (const rel of Array.isArray(item.relations) ? item.relations : []) {
      if (!rel || !keys.has(rel.to) || rel.to === item.key) continue;
      const type = ['先修', '对比', '因果', '并列'].includes(rel.type) ? rel.type : '并列';
      relations.push({ to: rel.to, type, reason: String(rel.reason || '').trim().slice(0, 240) });
      if (relations.length >= STUDY.limits.maxLinksPerNote) break;
    }
    nodes.push({ key: item.key, points: (Array.isArray(item.points) ? item.points : []).map(value => String(value || '').trim()).filter(Boolean).slice(0, 5), relations });
  }
  const comparisons = (Array.isArray(raw && raw.comparisons) ? raw.comparisons : [])
    .filter(item => item && keys.has(item.left) && keys.has(item.right) && item.left !== item.right)
    .map(item => ({ topic: String(item.topic || '').trim().slice(0, 80), left: item.left, right: item.right, dimensions: (Array.isArray(item.dimensions) ? item.dimensions : []).map(value => String(value || '').trim()).filter(Boolean).slice(0, 6) }))
    .slice(0, COMPARISON_MAX);
  return { nodes, comparisons };
}

function fallbackFramework(notes) {
  return {
    nodes: notes.map(note => ({ key: note.key, points: [note.objective || note.title], relations: [] })),
    comparisons: [],
    fallback: true,
  };
}

function applyCritic(blocks, raw) {
  let applied = 0, rejected = 0;
  for (const edit of Array.isArray(raw && raw.edits) ? raw.edits : []) {
    const block = blocks.find(item => item.key === edit?.key);
    if (!block || typeof edit.before !== 'string' || !edit.before || typeof edit.after !== 'string' || edit.after.length > 12000) { rejected++; continue; }
    if (!edit.after.trim() || /^[。；，、！？：;,.!?:]+$/.test(edit.after.trim())) { rejected++; continue; }
    if (block.text.indexOf(edit.before) < 0 || block.text.indexOf(edit.before) !== block.text.lastIndexOf(edit.before)) { rejected++; continue; }
    const next = block.text.replace(edit.before, edit.after);
    // A critic may correct body wording, but it must not delete the one-sentence
    // conclusion the card is built around. Reject instead of silently saving a
    // card that starts at its first section heading. Compare the same clamped
    // core that serializeNote wrote, never the raw model value.
    const core = coreOf(block);
    if (core && !next.includes(core)) { rejected++; continue; }
    block.text = next;
    applied++;
  }
  for (const block of blocks) {
    const core = coreOf(block);
    if (core && !String(block.text || '').trimStart().startsWith(core)) block.text = [core, String(block.text || '').trim()].filter(Boolean).join('\n\n');
    if (core) block.core = core;
    block.text = String(block.text || '').replace(/\n{2,}[。；，、]\s*$/, '').trim();
  }
  const drops = [];
  for (const item of Array.isArray(raw && raw.drops) ? raw.drops : []) {
    const block = blocks.find(value => value.key === item?.key);
    if (!block || drops.some(value => value.key === block.key)) continue;
    drops.push({ key: block.key, title: block.title, sourceIds: block.sourceIds || [] });
  }
  const dropKeys = new Set(drops.map(item => item.key));
  return {
    blocks: blocks.filter(block => !dropKeys.has(block.key)),
    drops,
    linkFixes: (Array.isArray(raw && raw.linkFixes) ? raw.linkFixes : []).filter(item => item && typeof item.key === 'string' && typeof item.to === 'string'),
    issues: Array.isArray(raw && raw.issues) ? raw.issues.slice(0, 100) : [],
    applied, rejected,
  };
}

function linkTargets(blocks) {
  return new Map(blocks.map(block => [block.key, block.title]));
}

function mergeLinks(block, framework, criticFixes, byKey) {
  const links = [];
  const add = (to, type, reason) => {
    if (!to || to === block.key || !byKey.has(to) || links.some(item => item.to === to)) return;
    const title = String(byKey.get(to) || '').trim().slice(0, 200);
    links.push({ to, type: ['先修', '对比', '因果', '并列'].includes(type) ? type : '对比', reason: String(reason || '').trim().slice(0, 240), ...(title ? { title } : {}) });
  };
  const node = (framework.nodes || []).find(item => item.key === block.key);
  for (const rel of node && Array.isArray(node.relations) ? node.relations : []) add(rel.to, rel.type, rel.reason);
  for (const link of Array.isArray(block.links) ? block.links : []) add(link.to, link.type, link.reason);
  for (const fix of criticFixes) if (fix.key === block.key) add(fix.to, fix.type, fix.reason);
  block.links = links.slice(0, STUDY.limits.maxLinksPerNote);
  block.relatedKeys = block.links.map(link => link.to);
}

function sentenceCandidates(text) {
  return String(text || '').split(/(?<=[。！？；!?;])/).map(value => value.trim()).filter(Boolean);
}

// Lecture segments are often one long run-on sentence or a very short fragment,
// so neither end of the 12–160 character window is guaranteed to exist. Pick a
// window around a title/term instead; slicing keeps it a verbatim substring.
function quoteWindows(text, needles) {
  const source = String(text || '');
  if (Array.from(source).length < 12) return [];
  const windows = [];
  for (const needle of needles) {
    const value = String(needle || '').trim();
    if (!value) continue;
    const at = source.indexOf(value);
    if (at < 0) continue;
    windows.push(source.slice(Math.max(0, at - 20), Math.max(0, at - 20) + 140));
  }
  windows.push(source.slice(0, 160));
  return windows
    .map(value => value.trim())
    .filter(value => {
      const length = Array.from(value).length;
      return length >= 12 && length <= 160;
    });
}

function pickEvidenceQuotes(blocks, snap) {
  const lecture = sourcesOf(snap);
  const byId = new Map(lecture.map(source => [source.id, source]));
  const report = [];
  for (const block of blocks) {
    const quotes = [];
    const needles = [block.title, ...(block.terms || []).map(term => term.term)].filter(Boolean);
    for (const id of block.sourceIds || []) {
      const source = byId.get(id);
      if (!source) continue;
      // Quotes must be verbatim substrings of the confirmed raw transcript.
      // source.text is the cleaned copy used for writing; source.originalText
      // is the raw segment the worker re-checks during adoption.
      const raw = String(source.originalText || source.text || '');
      for (const sentence of sentenceCandidates(raw)) {
        const length = Array.from(sentence).length;
        if (length < 12 || length > 160) continue;
        const score = needles.reduce((sum, needle) => sum + (sentence.includes(needle) ? 1 : 0), 0);
        if (score === 0 && quotes.length) continue;
        quotes.push({ quote: sentence, sourceId: id, location: String(source.location || ''), score });
      }
      if (!quotes.some(item => item.sourceId === id)) {
        const window = quoteWindows(raw, needles)[0];
        if (window) quotes.push({ quote: window, sourceId: id, location: String(source.location || ''), score: 1 });
      }
    }
    quotes.sort((a, b) => b.score - a.score);
    const unique = [];
    for (const item of quotes) {
      if (unique.some(value => value.quote === item.quote)) continue;
      unique.push(item);
      if (unique.length >= 3) break;
    }
    block.evidenceQuotes = unique.map(({ quote, sourceId, location }) => ({ quote, sourceId, location: location || '' }));
    block.evidenceStatus = block.evidenceQuotes.length ? 'verbatim' : 'source_location';
    report.push({ key: block.key, quotes: block.evidenceQuotes.length });
  }
  return report;
}

function escapeCell(value) {
  return stringOf(value).replace(/\|/g, '／').replace(/\n+/g, ' ').trim();
}

function markdownTable(columns, rows) {
  const width = Array.isArray(columns) ? columns.length : 0;
  if (width < 2 || !Array.isArray(rows) || !rows.length) return '';
  const cleanRows = rows.filter(row => Array.isArray(row) && row.length === width);
  if (!cleanRows.length) return '';
  return [
    '| ' + columns.map(escapeCell).join(' | ') + ' |',
    '| ' + columns.map(() => '---').join(' | ') + ' |',
    ...cleanRows.map(row => '| ' + row.map(escapeCell).join(' | ') + ' |'),
  ].join('\n');
}

// expandedDetails is only for material that does not belong in the card body:
// source-check notes, verbatim classroom quotes and links. Terms, examples,
// confusion, cues and questions stay direct fields on the card.
function detailsFor(block, { quotes = [], byKey } = {}) {
  const parts = [];
  const add = (title, body) => { if (body) parts.push('## ' + title + '\n' + body); };
  if (block.termWarnings && block.termWarnings.length) add('名称核对', block.termWarnings.map(term => `- ${term}：课堂转写中未逐字出现，已保留，建议对照课件核对。`).join('\n'));
  if (quotes.length) add('课堂原句', quotes.map(item => `- ${item.location ? item.location + '：' : ''}“${item.quote}”`).join('\n'));
  if (block.links && block.links.length && byKey) add('知识联系', block.links.map(link => `- ${link.type}：${byKey.get(link.to) || link.to}${link.reason ? ' — ' + link.reason : ''}`).join('\n'));
  return parts.join('\n\n').trim();
}

function normalizeTextItem(value, max = 1200) {
  if (typeof value === 'string') return value.trim().slice(0, max);
  if (value && typeof value.text === 'string') return value.text.trim().slice(0, max);
  return '';
}

function normalizeExtras(raw, blocks, framework, fallbackIds = []) {
  const allowedIds = fallbackIds instanceof Set ? fallbackIds : new Set(Array.isArray(fallbackIds) ? fallbackIds : []);
  const byKey = new Map(blocks.map(block => [block.key, block]));
  const byTitle = new Map(blocks.map(block => [String(block.title || '').replace(/\s+/g, '').toLowerCase(), block.key]));
  const keyOf = value => {
    const text = String(value || '').trim();
    if (!text) return '';
    if (byKey.has(text)) return text;
    return byTitle.get(text.replace(/\s+/g, '').toLowerCase()) || '';
  };
  const rowCells = (row, columns) => {
    const width = columns.length;
    if (Array.isArray(row)) {
      if (row.length === width) return row.map(value => stringOf(value));
      // Models often prepend a row number when columns already start with the dimension.
      if (row.length === width + 1 && /^\s*\d+\s*[.、)]?\s*$/.test(stringOf(row[0]))) {
        return row.slice(1).map(value => stringOf(value));
      }
      return null;
    }
    if (row && typeof row === 'object') {
      return columns.map((column, index) => stringOf(row[column] ?? row[String(index)] ?? ''));
    }
    return null;
  };
  const synthesis = [];
  for (const item of Array.isArray(raw && raw.synthesis) ? raw.synthesis : []) {
    const text = normalizeTextItem(item, 1200);
    if (text && !synthesis.includes(text)) synthesis.push(text);
    if (synthesis.length >= STUDY.limits.synthesis) break;
  }
  if (synthesis.length < STUDY.limits.synthesis) {
    for (const node of framework.nodes || []) {
      for (const point of node.points || []) {
        if (point && !synthesis.includes(point)) synthesis.push(point);
        if (synthesis.length >= STUDY.limits.synthesis) break;
      }
      if (synthesis.length >= STUDY.limits.synthesis) break;
    }
  }
  const comparisons = [];
  let comparisonsRejected = 0;
  for (const item of Array.isArray(raw && raw.comparisons) ? raw.comparisons : []) {
    if (!item || !Array.isArray(item.columns) || !Array.isArray(item.rows)) { comparisonsRejected++; continue; }
    const columns = item.columns.map(value => stringOf(value).trim());
    const target = keyOf(item.target) || keyOf(item.left) || keyOf(item.right);
    const left = keyOf(item.left) || target;
    const right = keyOf(item.right) || target;
    const rows = item.rows.map(row => rowCells(row, columns)).filter(Boolean);
    const table = markdownTable(columns, rows);
    if (!target || columns.length < 2 || !table) { comparisonsRejected++; continue; }
    // A comparison without usable model sourceIds still belongs to the cards
    // it compares. Fall back to their union; drop only when no card has a
    // source, because the worker rejects a summary row without sourceIds.
    let sourceIds = Array.isArray(item.sourceIds) ? item.sourceIds.filter(id => allowedIds.has(id)) : [];
    if (!sourceIds.length) {
      sourceIds = [...new Set([target, left, right].flatMap(key => (byKey.get(key)?.sourceIds || [])))];
    }
    if (!sourceIds.length) { comparisonsRejected++; continue; }
    comparisons.push({
      title: String(item.title || '').trim().slice(0, 80) || '横向对比',
      target,
      left,
      right,
      columns,
      rows,
      sourceIds,
    });
    if (comparisons.length >= COMPARISON_MAX) break;
  }
  const confusions = [];
  for (const item of Array.isArray(raw && raw.confusions) ? raw.confusions : []) {
    if (!item) continue;
    const wrong = String(item.wrong || '').trim();
    const right = String(item.right || '').trim();
    const why = String(item.why || '').trim();
    if (!wrong || !right) continue;
    confusions.push({ wrong, right, why });
    if (confusions.length >= STUDY.limits.confusions) break;
  }
  if (confusions.length < STUDY.limits.confusions) {
    for (const block of blocks) {
      if (!block.confusion) continue;
      // Cards may carry either bare parts or already-labelled parts; normalize
      // both so buildSummary adds exactly one set of labels.
      const value = block.confusion.split('→').map(part => part.trim().replace(/^(?:错误理解|正确理解|为什么)[：:]\s*/, ''));
      if (value.length >= 2) confusions.push({ wrong: value[0], right: value[1], why: value[2] || '' });
      if (confusions.length >= STUDY.limits.confusions) break;
    }
  }
  const examQuestions = [];
  for (const item of Array.isArray(raw && raw.examQuestions) ? raw.examQuestions : []) {
    if (!item) continue;
    const question = String(item.question || '').trim();
    const answer = String(item.answer || '').trim();
    const sourceIds = Array.isArray(item.sourceIds) ? item.sourceIds.filter(id => allowedIds.has(id)) : [];
    if (!question || !answer || !sourceIds.length) continue;
    examQuestions.push({ type: String(item.type || '机制').slice(0, 20), question, answer, points: (Array.isArray(item.points) ? item.points : []).map(value => String(value || '').trim()).filter(Boolean).slice(0, 4), sourceIds });
    if (examQuestions.length >= STUDY.limits.examQuestions) break;
  }
  if (examQuestions.length < STUDY.limits.examQuestions) {
    for (const block of blocks) {
      for (const item of block.questions || []) {
        if (examQuestions.some(value => value.question === item.q)) continue;
        examQuestions.push({ type: '机制', question: item.q, answer: item.a, points: [item.a], sourceIds: block.sourceIds.slice(0, 4) });
        if (examQuestions.length >= STUDY.limits.examQuestions) break;
      }
      if (examQuestions.length >= STUDY.limits.examQuestions) break;
    }
  }
  const reviewPlan = [];
  for (const item of Array.isArray(raw && raw.reviewPlan) ? raw.reviewPlan : []) {
    if (!item) continue;
    const stage = String(item.stage || '').trim();
    const minutes = Number(item.minutes);
    const task = String(item.task || '').trim();
    if (!stage || !Number.isFinite(minutes) || minutes <= 0 || !task) continue;
    reviewPlan.push({ stage: stage.slice(0, 20), minutes, task: task.slice(0, 400) });
    if (reviewPlan.length >= STUDY.limits.reviewStages) break;
  }
  const fallbackReview = [
    ['当天', 10, '遮住正文，用回忆提示复述本课全部笔记。'],
    ['24小时内', 20, '做本课自测题，错题回到对应卡片。'],
    ['第3天', 15, '只看标题重画知识框架，补全遗漏的关系。'],
    ['第7天', 15, '混合自测，重新解释易混概念。'],
    ['第21天', 10, '用 5 句话讲清本课主线，并回听不熟的片段。'],
  ];
  for (const [stage, minutes, task] of fallbackReview) {
    if (reviewPlan.length >= STUDY.limits.reviewStages) break;
    if (!reviewPlan.some(item => item.stage === stage)) reviewPlan.push({ stage, minutes, task });
  }
  return { synthesis: synthesis.slice(0, STUDY.limits.synthesis), comparisons, comparisonsRejected, confusions: confusions.slice(0, STUDY.limits.confusions), examQuestions: examQuestions.slice(0, STUDY.limits.examQuestions), reviewPlan: reviewPlan.slice(0, STUDY.limits.reviewStages) };
}

function summarySourceIds(blocks, fallbackIds) {
  const ids = [...new Set(blocks.flatMap(block => block.sourceIds || []))];
  return (ids.length ? ids : [...fallbackIds]).slice(0, 8);
}

function buildSummary(blocks, extras, audit, outline, fallbackIds) {
  const cards = noteSummary.extractiveSummary(blocks);
  const ids = summarySourceIds(blocks, fallbackIds);
  const extrasRows = [];
  const navigation = [outline.throughLine, outline.bigQuestion ? '核心问题：' + outline.bigQuestion : '', ...(outline.questionChain || []).map((question, index) => `${index + 1}. ${question}`)].filter(Boolean).join('\n');
  if (navigation) extrasRows.push({ title: '本课导航', text: navigation, sourceIds: ids });
  if (extras.synthesis.length) extrasRows.push({ title: '本课总结', text: extras.synthesis.map((text, index) => `${index + 1}. ${text}`).join('\n'), sourceIds: ids });
  if (extras.comparisons.length) extrasRows.push({
    title: '横向对比',
    text: extras.comparisons.map(item => [item.title, markdownTable(item.columns, item.rows)].filter(Boolean).join('\n')).join('\n\n'),
    sourceIds: [...new Set(extras.comparisons.flatMap(item => item.sourceIds || []))].slice(0, 8),
  });
  if (extras.confusions.length) extrasRows.push({
    title: '常见混淆',
    // The summary page parses this exact structured form. Keep the labels in
    // the producer so the reader never falls back to a raw "A → B（C）" line.
    text: extras.confusions.map((item, index) => {
      const parts = [`错误理解：${item.wrong}`, `正确理解：${item.right}`];
      if (item.why) parts.push(`为什么：${item.why}`);
      return `${index + 1}. ${parts.join(' → ')}`;
    }).join('\n'),
    sourceIds: ids,
  });
  if (extras.examQuestions.length) extrasRows.push({ title: '考试型自测', text: extras.examQuestions.map((item, index) => `${index + 1}. ${item.question}\n参考答案：${item.answer}${item.points.length ? '\n得分点：' + item.points.join('；') : ''}`).join('\n\n'), sourceIds: extras.examQuestions.flatMap(item => item.sourceIds).slice(0, 8) });
  if (extras.reviewPlan.length) extrasRows.push({ title: '复习计划', text: extras.reviewPlan.map(item => `${item.stage}（${item.minutes} 分钟）：${item.task}`).join('\n'), sourceIds: ids });
  const omitted = (audit.omissions || []).map(item => item.reason).filter(Boolean);
  const coverageText = [
    `覆盖：${audit.coveredSegments}/${audit.totalSegments} 段（${(audit.rate * 100).toFixed(1)}%）。`,
    omitted.length ? `明确省略：${omitted.join('、')}。` : '',
    audit.unassigned.length ? `未归属：${audit.unassigned.length} 段，建议重新生成或检查对应时间段。` : '未归属：无。',
  ].filter(Boolean).join('\n');
  extrasRows.push({ title: '覆盖与出处', text: coverageText, sourceIds: ids });
  return [...extrasRows, ...cards];
}

function structureReport(blocks) {
  try {
    return cardStructure.summarize(cardStructure.checkMany(blocks));
  } catch {
    return { version: 1, cards: blocks.length, passed: 0, failed: blocks.length, issueCounts: {}, details: [] };
  }
}

function coverageText(audit) {
  const omitted = (audit.omissions || []).map(item => item.reason).filter(Boolean);
  return [
    `覆盖：${audit.coveredSegments}/${audit.totalSegments} 段（${(audit.rate * 100).toFixed(1)}%）`,
    omitted.length ? `明确省略：${omitted.join('、')}` : '',
    audit.unassigned.length ? `未归属：${audit.unassigned.length} 段` : '未归属：无',
  ].filter(Boolean).join('；');
}

async function callOptional(call, messages, maxTokens, label, model, options = {}) {
  try {
    return await call(messages, maxTokens, label, 0, model, { optional: true, ...options });
  } catch {
    return null;
  }
}

function sectionHeadings(block) {
  const headings = new Set();
  for (const section of Array.isArray(block && block.sections) ? block.sections : []) {
    const heading = String(section && section.heading || '').trim();
    if (heading) headings.add(heading);
  }
  // The critic, term guard and short-card merge only edit text, so sections can
  // lag behind. A heading already present in the saved text is authoritative.
  for (const line of [block.text, block.expandedDetails].join('\n').split(/\r?\n/)) {
    const match = /^##\s+(.+?)\s*$/.exec(line);
    if (match) headings.add(match[1].trim());
  }
  return headings;
}

function applyCoverageMerge(blocks, raw, { allowed, unitIds, lectureIds }) {
  const byKey = new Map(blocks.map(block => [block.key, block]));
  const merged = [];
  for (const update of Array.isArray(raw && raw.updates) ? raw.updates : []) {
    const block = byKey.get(String(update && update.key || ''));
    if (!block) continue;
    const existing = sectionHeadings(block);
    const currentSections = Array.isArray(block.sections) ? block.sections : [];
    // `block.text` is the authoritative body. Append only genuinely new
    // sections to it; never reserialize the card from the stale section copy,
    // which would resurrect a table or sentence the critic removed. The merge
    // may not exceed the writer contract's five-section budget.
    const room = Math.max(0, STUDY.limits.maxSections - currentSections.length);
    const sections = normalizeSections(update).filter(section => !existing.has(section.heading));
    if (!sections.length) continue;
    const source = coverage.normalizeSourceIds(update, {
      allowedSourceIds: allowed,
      unitIds,
      lectureIds,
      fallbackIds: [],
    });
    if (!source.sourceIds.length) continue;
    const visible = sections.slice(0, room);
    const appended = serializeSections(visible);
    const overflow = serializeSections(sections.slice(room));
    if (!appended && !overflow) continue;
    if (appended) block.text = [String(block.text || '').trim(), appended].filter(Boolean).join('\n\n');
    // Multiple updates can target the same card. Preserve the actual content,
    // not just its source IDs, even when an earlier update took the last slot.
    if (overflow) block.expandedDetails = [block.expandedDetails, overflow].filter(Boolean).join('\n\n');
    block.sections = [...currentSections, ...visible];
    block.sourceIds = [...new Set([...(block.sourceIds || []), ...source.sourceIds])];
    for (const term of Array.isArray(update.terms) ? update.terms : []) {
      if ((block.terms || []).length >= STUDY.limits.maxTerms) break;
      if (!term || typeof term.term !== 'string' || !term.term.trim()) continue;
      const name = term.term.trim();
      if ((block.terms || []).some(item => item.term === name)) continue;
      block.terms = [...(block.terms || []), { term: name.slice(0, 80), meaning: String(term.meaning || '').trim().slice(0, 240) }];
    }
    merged.push({ key: block.key, sections: sections.length, ids: source.sourceIds.length });
  }
  return merged;
}

async function run({ quote, call, common = '', onCandidate = () => {} }) {
  const snap = quote && quote.snap || {};
  const lecture = sourcesOf(snap);
  if (!lecture.length) throw new Error('P5.2 需要课堂转写');
  const lectureIds = new Set(lecture.map(source => source.id));
  const units = coverage.coverageUnits(lecture);
  if (!units.length) throw new Error('P5.2 没有可用的课堂单元');
  const unitIds = coverage.unitMap(units);
  const lectureChars = lecture.reduce((sum, source) => sum + source.text.length, 0);
  const model = quote.model || USER_MODEL;
  const writerCalls = { count: 0 };
  const mergeCalls = { count: 0 };

  const outlineRaw = await callOptional(call, outlineMessages(snap, common, units), 8192, 'P5.2 规划原子笔记', model);
  let outline = coverage.normalizeOutline(outlineRaw, { units, lectureIds, minNotes: STUDY.limits.minNotes, maxNotes: STUDY.limits.maxNotes, lectureChars });
  if (!outline.notes.length) {
    // Deterministic fallback: one note per coverage unit, capped at maxNotes.
    const fallback = {
      notes: units.map((unit, index) => ({
        key: 'n' + (index + 1),
        title: unit.label === coverage.SUPPLEMENT ? '课堂补充 ' + (index + 1) : unit.label,
        objective: '覆盖本段课堂内容',
        kind: '概念',
        textbookSection: unit.textbook ? unit.label : '',
        sourceIds: unit.ids,
      })),
      omissions: [],
    };
    outline = coverage.normalizeOutline(fallback, { units, lectureIds, minNotes: STUDY.limits.minNotes, maxNotes: STUDY.limits.maxNotes, lectureChars });
  }
  if (!outline.notes.length) throw new Error('P5.2 提纲没有可用学习单元');

  let frameworkRaw = await callOptional(call, frameworkMessages({ ...quote, units }, outline, common), 4096, 'P5.2 建立知识框架', model);
  if (!frameworkRaw) frameworkRaw = await callOptional(call, frameworkMessages({ ...quote, units }, outline, common), 4096, 'P5.2 建立知识框架', model);
  const framework = frameworkRaw ? normalizeFramework(frameworkRaw, outline.notes) : fallbackFramework(outline.notes);
  if (!framework.nodes.length) Object.assign(framework, fallbackFramework(outline.notes));

  const byKey = new Map(outline.notes.map(note => [note.key, note.title]));
  const keyPoints = new Map(framework.nodes.map(node => [node.key, node.points || []]));
  const clusters = coverage.clusters(outline.notes, units, { size: STUDY.limits.defaultNotesPerWriter, maxChars: 3600 });
  let blocks = [];
  const missing = [];
  for (const cluster of clusters) {
    writerCalls.count++;
    const messages = writerMessages({ ...quote, units }, cluster, common, Object.fromEntries(keyPoints));
    let raw = await callOptional(call, messages, 16384, 'P5.2 写作 ' + cluster.map(note => note.title).join('、'), model);
    let found = new Map((Array.isArray(raw && raw.blocks) ? raw.blocks : []).map(item => [item && item.key, item]));
    const missingNotes = cluster.filter(note => !found.has(note.key));
    if (missingNotes.length) {
      raw = await callOptional(call, messages, 16384, 'P5.2 重试 ' + cluster.map(note => note.title).join('、'), model);
      found = new Map((Array.isArray(raw && raw.blocks) ? raw.blocks : []).map(item => [item && item.key, item]));
    }
    for (const note of cluster) {
      const item = found.get(note.key);
      if (!item) { missing.push(note.title); continue; }
      blocks.push(normalizeBlock(item, note, {
        snap,
        unitIds,
        lectureIds,
        byKey,
      }));
    }
  }
  if (!blocks.length) throw new Error('P5.2 没有写出可用笔记');

  let criticRaw = await callOptional(call, criticMessages({ ...quote, units }, blocks, outline, common), 8192, 'P5.2 独立核查', model);
  const criticCalls = { count: 1 };
  const critic = criticRaw ? applyCritic(blocks, criticRaw) : { blocks, drops: [], linkFixes: [], issues: [], applied: 0, rejected: 0 };
  blocks = critic.blocks;
  if (!blocks.length) throw new Error('P5.2 核查后没有可用笔记');

  const merged = coverage.mergeShortNotes(blocks, { minChars: 150, maxNotes: STUDY.limits.maxNotes });
  blocks = merged.blocks;
  const allIds = new Set((snap.evidence || []).map(item => item.id));
  // Repair coverage before the detail/title passes so a repaired card receives
  // the same guards, quotes, links and folded details as every written card.
  let audit = coverage.coverageAudit(blocks, units, outline.omissions, lectureIds);
  let repairReport = null;
  let attachedReport = null;
  if (audit.unassigned.length) {
    const attached = coverage.attachUnassigned(blocks, units, audit.unassigned);
    if (attached.attached.length) {
      audit = coverage.coverageAudit(blocks, units, outline.omissions, lectureIds);
      attachedReport = {
        cards: attached.attached.length,
        segments: attached.attached.reduce((sum, item) => sum + item.ids.length, 0),
        remaining: audit.unassigned.length,
      };
      repairReport = { added: 0, ...attachedReport };
    }
  }
  const missingUnits = units.filter(unit => unit.ids.some(id => audit.unassigned.includes(id)));
  const room = Math.max(0, STUDY.limits.maxNotes - blocks.length);
  if (missingUnits.length && room > 0) {
    const maxBlocks = Math.max(1, Math.min(room, missingUnits.length));
    const repairRaw = await callOptional(call, coverageRepairMessages({ ...quote, units }, missingUnits, common, { maxBlocks }), 16384, 'P5.2 补写未归属单元', model);
    const repaired = [];
    const byKeyTitles = new Map(blocks.map(block => [block.key, block.title]));
    const allowedRepair = new Set(audit.unassigned);
    for (const item of Array.isArray(repairRaw && repairRaw.blocks) ? repairRaw.blocks : []) {
      if (repaired.length >= maxBlocks) break;
      const source = coverage.normalizeSourceIds(item, {
        allowedSourceIds: allowedRepair,
        unitIds,
        lectureIds,
        fallbackIds: missingUnits[0]?.ids || [],
      });
      if (!source.sourceIds.length) continue;
      const unit = units.find(value => value.ids.includes(source.sourceIds[0])) || missingUnits[0];
      const note = {
        key: 'r' + (repaired.length + 1),
        title: String(item && item.title || unit?.label || '课堂补充'),
        objective: '',
        kind: String(item && item.kind || '概念'),
        textbookSection: unit && unit.textbook ? unit.label : '',
        sourceIds: source.sourceIds,
      };
      const block = normalizeBlock(item, note, { snap, unitIds, lectureIds, byKey: byKeyTitles });
      if (block.sourceIds.length) repaired.push(block);
    }
    if (repaired.length) {
      blocks.push(...repaired);
      audit = coverage.coverageAudit(blocks, units, outline.omissions, lectureIds);
      repairReport = { added: repaired.length, attached: attachedReport?.cards || 0, remaining: audit.unassigned.length };
    }
  } else if (missingUnits.length) {
    // The outline already hit the card cap. Merge the orphan units into the
    // closest existing cards instead of silently accepting a coverage gap.
    // Two bounded rounds cover a long tail (e.g. karyotype + giant chromosomes)
    // without turning the repair into an unbounded retry loop.
    let mergedTotal = 0, mergedSections = 0, rounds = 0;
    let remainingUnits = missingUnits;
    while (remainingUnits.length && rounds < 2) {
      rounds += 1;
      mergeCalls.count += 1;
      const mergeRaw = await callOptional(call, coverageMergeMessages({ ...quote, units }, remainingUnits, blocks, common, { maxUpdates: 2 }), 8192, 'P5.2 合并未归属单元', model);
      const updated = applyCoverageMerge(blocks, mergeRaw, { allowed: new Set(audit.unassigned), unitIds, lectureIds });
      if (!updated.length) break;
      mergedTotal += updated.length;
      mergedSections += updated.reduce((sum, item) => sum + item.sections, 0);
      audit = coverage.coverageAudit(blocks, units, outline.omissions, lectureIds);
      remainingUnits = units.filter(unit => unit.ids.some(id => audit.unassigned.includes(id)));
    }
    if (mergedTotal) {
      repairReport = {
        added: 0,
        attached: attachedReport?.cards || 0,
        merged: mergedTotal,
        mergedSections,
        mergedRounds: rounds,
        remaining: audit.unassigned.length,
      };
    } else {
      repairReport = { added: 0, attached: attachedReport?.cards || 0, remaining: audit.unassigned.length, saturated: true };
    }
  }
  const evidenceById = new Map((snap.evidence || []).filter(item => item && typeof item.text === 'string').map(item => [item.id, item.text]));
  const glossary = quote.glossary instanceof Set ? quote.glossary : new Set(Array.isArray(quote.glossary) ? quote.glossary : []);
  const guard = termGuard.apply(blocks, evidenceById, { glossary });
  const doubt = doubtResolver.resolve({ blocks, evidence: snap.evidence || [], glossary });
  blocks = doubt.blocks;
  if (!blocks.length) throw new Error('P5.2 疑点清理后没有可用笔记');
  audit = coverage.coverageAudit(blocks, units, outline.omissions, lectureIds);
  if (repairReport) repairReport.remaining = audit.unassigned.length;

  let detailCounts = { terms: 0, example: 0, confusion: 0, cues: 0, questions: 0, links: 0 };
  for (const block of blocks) {
    const evidence = (block.sourceIds || []).map(id => evidenceById.get(id)).filter(Boolean);
    const filtered = detailGuard.filterDetails(block, evidence, glossary);
    for (const [key, value] of Object.entries(filtered.counts || {})) detailCounts[key] += value;
  }
  // The detail guard can remove a question that quotes an unsupported term.
  // Guarantee one grounded self-test after that pass rather than shipping a
  // card with zero questions.
  for (const block of blocks) {
    if (!(block.questions || []).length) {
      block.questions = [{ q: `请用自己的话解释“${block.title}”的核心机制。`, a: block.core }];
    }
  }

  let titleReport = { issues: [], changed: 0 };
  try {
    const titleCall = (messages, maxTokens, label, titleModel, options) => call(messages, maxTokens, label, 0, titleModel, options);
    titleReport = await titleQuality.finalizeTitles(blocks, {
      topics: blocks.map(block => ({ key: block.key, title: block.title, titleAnchor: block.titleAnchor || '', section: block.textbookSection || '' })),
      call: titleCall,
      model,
    });
  } catch (error) {
    titleReport = { issues: [{ code: 'title-finalizer-failed', message: String(error && error.message || error).slice(0, 160) }], changed: 0 };
  }

  const quoteReport = pickEvidenceQuotes(blocks, snap);
  const finalByKey = new Map(blocks.map(block => [block.key, block.title]));
  for (const block of blocks) mergeLinks(block, framework, critic.linkFixes, finalByKey);
  cardLength.apply(blocks, { limit: STUDY.limits.maxBodyChars });
  for (const block of blocks) {
    const quotes = (block.evidenceQuotes || []).map(item => ({ ...item, location: item.location || '' }));
    block.expandedDetails = [String(block.expandedDetails || '').trim(), detailsFor(block, { quotes, byKey: finalByKey })].filter(Boolean).join('\n\n').trim();
  }

  const extrasCalls = { count: 1 };
  let extrasRaw = await callOptional(call, extrasMessages({ ...quote, units }, blocks, framework, common), 16384, 'P5.2 整理复习包', model);
  if (!extrasRaw) {
    // One retry for a failed call only; zero comparison tables is a valid result.
    extrasCalls.count++;
    extrasRaw = await callOptional(call, extrasMessages({ ...quote, units }, blocks, framework, common), 16384, 'P5.2 重试复习包', model);
  }
  const extras = normalizeExtras(extrasRaw, blocks, framework, allIds);

  const extrasComplete = extras.synthesis.length >= EXTRAS_MINIMUMS.synthesis
    && extras.confusions.length >= EXTRAS_MINIMUMS.confusions
    && extras.examQuestions.length >= EXTRAS_MINIMUMS.examQuestions
    && extras.reviewPlan.length >= EXTRAS_MINIMUMS.reviewStages;
  const structure = structureReport(blocks);
  const outputIncomplete = !!(outline.incomplete || missing.length || audit.unassigned.length || audit.rate < 0.9 || !extrasComplete || (structure.failed || 0) > 0 || blocks.some(block => !(block.questions || []).length) || titleReport.issues.some(item => item.code === 'title-unresolved'));
  const summary = buildSummary(blocks, extras, audit, outline, allIds);
  const warnings = [];
  if (missing.length) warnings.push('有 ' + missing.length + ' 条笔记没有写出：' + missing.join('、'));
  if (audit.unassigned.length) warnings.push('有 ' + audit.unassigned.length + ' 段课堂内容未归属，建议检查对应时间段');
  if (!extrasComplete) warnings.push('复习包不完整：总结/混淆/试题/复习计划未全部生成');
  if (titleReport.issues.some(item => item.code === 'title-unresolved')) warnings.push('有标题仍未通过一致性检查');
  const result = { blocks, summary, quality: {}, warnings };
  onCandidate({ blocks, summary });
  result.quality = {
    workflow: 'study_notes_v1',
    routeVersion,
    policyVersion,
    titlePolicy: 'short',
    promptContractVersion: promptContract.VERSION,
    stages: 7,
    calls: {
      outline: 1,
      framework: frameworkRaw ? 1 : 0,
      writer: writerCalls.count,
      critic: criticCalls.count,
      extras: extrasCalls.count,
      coverage: mergeCalls.count,
      titleRepair: titleReport.changed || 0,
    },
    writerCalls: writerCalls.count,
    noteCount: blocks.length,
    targetNotes: { min: STUDY.limits.minNotes, max: STUDY.limits.maxNotes },
    coverage: {
      ...audit,
      text: coverageText(audit),
      rejectedOmissions: outline.rejectedOmissions || [],
      repair: repairReport,
    },
    cues: {
      cards: blocks.filter(block => (block.cues || []).length).length,
      cues: blocks.reduce((sum, block) => sum + (block.cues || []).length, 0),
      questions: blocks.reduce((sum, block) => sum + (block.questions || []).length, 0),
      missingCues: blocks.filter(block => !(block.cues || []).length).length,
      missingQuestions: blocks.filter(block => !(block.questions || []).length).length,
    },
    evidenceQuotes: quoteReport,
    links: {
      cards: blocks.filter(block => (block.relatedKeys || []).length).length,
      links: blocks.reduce((sum, block) => sum + (block.relatedKeys || []).length, 0),
    },
    terms: blocks.reduce((sum, block) => sum + (block.terms || []).length, 0),
    extras: {
      synthesis: extras.synthesis.length,
      comparisons: extras.comparisons.length,
      confusions: extras.confusions.length,
      examQuestions: extras.examQuestions.length,
      reviewPlan: extras.reviewPlan.length,
      comparisonsRejected: extras.comparisonsRejected || 0,
      complete: extrasComplete,
    },
    framework: { nodes: framework.nodes.length, fallback: !!framework.fallback },
    titleReview: titleReport,
    structure,
    shortMerges: merged.merges,
    termGuard: guard,
    doubtResolver: { removed: doubt.removed, resolutions: doubt.resolutions },
    detailGuard: detailCounts,
    outputIncomplete,
  };
  return result;
}

module.exports = {
  policyVersion,
  routeVersion,
  plan,
  outlineMessages,
  frameworkMessages,
  writerMessages,
  criticMessages,
  extrasMessages,
  coverageRepairMessages,
  normalizeExtras,
  normalizeSections,
  normalizeBlock,
  detailsFor,
  pickEvidenceQuotes,
  serializeNote,
  serializeSections,
  applyCritic,
  applyCoverageMerge,
  buildSummary,
  run,
};
