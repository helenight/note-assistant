// Pure coverage and source-id helpers for study_notes_v1.
//
// The old route treated a textbook section as the smallest coverage unit and
// dropped anything the textbook alignment could not place. This module keeps
// every confirmed classroom segment: textbook sections and the explicit
// "课堂补充（未对应教材节）" label are both coverage units. The functions here
// never call a model and never touch the database.
const promptContract = require('./prompt-contract.cjs');

const LIMITS = promptContract.STUDY_NOTE.limits;
const SUPPLEMENT = '课堂补充（未对应教材节）';
const KNOWLEDGE = /(机制|功能|结构|步骤|定义|分类|特点|作用|过程|原理|调节|通路|蛋白|细胞|离子|反应|信号|受体|基因|代谢|酶|膜|实验|比较|区别)/;

const OMMISSION_REASONS = new Set([
  '课程事务', '考试说明', '点名/寒暄', '闲聊', '重复内容', '与知识无关',
]);
const KINDS = new Set(['概念', '结构', '功能', '机制', '比较', '实验', '推导', '例题', '待确认']);

function textOf(source) {
  return String(source && (source.cleanText || source.text) || '').trim();
}

// Use the confirmed transcript: speech cleanup can remove the teacher's
// instruction while correctly preserving the underlying fact.
function explicitFocus(value) {
  return String(value || '').split(/[。！？；\n]/).some(sentence => {
    const s = sentence.replace(/\s+/g, '');
    if (/不(?:是|算|作(?:为)?)重点|(?:不需要|不用|不必|无需|不要求|不要)(?:大家)?(?:重点)?(?:掌握|记住|记忆)|不考|不会考/.test(s)) return false;
    if (/考场|考试时间|准考证|考试地点|签到|提交作业|交作业|上课时间|下课时间|考试安排/.test(s)) return false;
    return /重点(?:是|内容|知识|掌握|需要|记住|理解|考查|之一|[，、：]|$)|(?:一定要|务必|必须|需要|要)(?:大家)?(?:记住|掌握)|必考|考试会考/.test(s);
  });
}

// Only recover an omitted reminder when one existing card actually teaches
// the named concept. Ambiguity stays in the normal missing-content workflow.
function recoverFocus(blocks, lecture, units = [], outline = {}) {
  const assigned = new Set(blocks.flatMap(b => b.sourceIds));
  const restored = [];
  const normalize = s => String(s || '').normalize('NFKC').toLowerCase().replace(/\s+/g, '');
  for (const source of lecture) {
    if (assigned.has(source.id) || !explicitFocus(source.originalText || source.text)) continue;
    const text = normalize(source.originalText || source.text);
    const unit = units.find(u => u.ids.includes(source.id));
    const findMatches = byHeading => blocks.filter(b => {
      const title = normalize(b.title);
      const headings = String(b.text || '').split('\n').filter(s=>/^\s*#/.test(s));
      const anchors = (byHeading ? headings.map(normalize) : [title]).flatMap(s=>s.match(/[a-z][a-z0-9]*(?:[-/][a-z0-9]+)*/g) || []);
      if (!byHeading) for (const m of title.matchAll(/(?=([\u3400-\u9fff]{4}))/g)) anchors.push(m[1]);
      return anchors.some(term => {
        if (term.length < 3) return false;
        if (/^[a-z]/.test(term)) {
          const prose = String(b.text || '').split('\n').filter(s=>!/^\s*#/.test(s)).join('\n');
          return normalize(prose).match(/[a-z][a-z0-9]*(?:[-/][a-z0-9]+)*/g)?.includes(term) &&
            text.match(/[a-z][a-z0-9]*(?:[-/][a-z0-9]+)*/g)?.includes(term);
        }
        if (!text.includes(term)) return false;
        if (b.sourceIds.some(id => unit?.ids.includes(id))) return true;
        // A closing reminder may be the only segment of its unit. Require
        // agreement between the original outline, topic and actual prose.
        return normalize(b.text).includes(term) && outline.notes?.some(note =>
          note.key === b.key && note.sourceIds.includes(source.id));
      });
    });
    const titles = findMatches(false);
    const matches = titles.length ? titles : findMatches(true);
    if (matches.length === 1) {
      matches[0].sourceIds.push(source.id);
      restored.push({ sourceId: source.id, key: matches[0].key });
    }
  }
  return restored;
}

// A source can explain a whole family and finish with a reminder about one
// member. Preserve the general citation but give the emphasis to its lesson.
function focusAssignments(blocks, lecture, ids) {
  const sources = new Map(lecture.map(s=>[s.id,s.originalText || s.text]));
  const tokens = text => (String(text).normalize('NFKC').match(/[a-z][a-z0-9]*(?:[-/][a-z0-9]+)*/gi)||[])
    .filter(s=>s.length>=3).map(s=>s.toLowerCase());
  const notes = blocks.map(b=>{
    const text = b.core && b.text.startsWith(b.core+'\n\n') ? b.text.slice(b.core.length+2) : b.text;
    const lines = text.split('\n');
    return {b,title:tokens(b.title),headings:tokens(lines.filter(s=>/^#/.test(s)).join('\n')),
      body:tokens(lines.filter(s=>!/^#/.test(s)).join('\n'))};
  });
  return [...ids].map(sourceId=>{
    const cited = blocks.filter(b=>b.sourceIds.includes(sourceId)).map(b=>b.key);
    const focus = (sources.get(sourceId)||'').split(/[。！？；\n]/).filter(explicitFocus);
    const names = new Set(tokens(focus.join('\n')));
    if (names.size===1) {
      const [name] = names;
      const taught = notes.filter(n=>n.body.includes(name));
      const titles = taught.filter(n=>n.title.includes(name));
      const matches = titles.length ? titles : taught.filter(n=>n.headings.includes(name));
      if (matches.length===1) {
        const owner = matches[0].b;
        if (!owner.sourceIds.includes(sourceId)) owner.sourceIds.push(sourceId);
        return {sourceId,keys:[owner.key]};
      }
    }
    return {sourceId,keys:cited};
  });
}

// Only restore an outline slot from a repair when source IDs and actual
// teaching agree. A matching heading or a shared lecture unit alone is weak.
function repairedNote(block, missing) {
  const text = block.text.slice(block.text.startsWith(block.core) ? block.core.length : 0)
    .split('\n').filter(line=>!/^#/.test(line)).join('\n');
  const matches = missing.filter(note=>{
    const ids = new Set(note.sourceIds);
    const hits = block.sourceIds.filter(id=>ids.has(id)).length;
    if (!hits || hits < block.sourceIds.length*.6 || hits < ids.size*.5) return false;
    const anchors = [...note.title.matchAll(/(?=([\u3400-\u9fff]{4}))/g)].map(m=>m[1]);
    if (anchors.some(t=>text.includes(t))) return true;
    return note.title===block.title && note.title.split(/[与、和及]/).some(t=>t.length>=2 && text.includes(t));
  });
  return matches.length===1 ? matches[0] : null;
}

function visibleChars(value) {
  return Array.from(String(value || '').replace(/\s+/g, '')).length;
}

// Strip only machine markers ("第 4 段", leading numbering, slash paths) while
// keeping the textbook leaf name or the explicit supplement label.
function partKey(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  if (!/第[一二三四五六七八九十0-9]+[节章]|\s\/\s|·\s*第\s*\d+\s*段/.test(raw)) return raw;
  const pieces = raw.split('/').map(part => part.trim()).filter(Boolean);
  let last = pieces[pieces.length - 1] || raw;
  last = last.replace(/[（(][一二三四五六七八九十0-9]+[）)]\s*/g, '')
    .replace(/^[一二三四五六七八九十]+[、.]\s*/, '')
    .replace(/^\d+[.．、]\s*/, '')
    .replace(/^[①②③④⑤⑥⑦⑧⑨⑩]\s*/, '')
    .replace(/^第[一二三四五六七八九十]+[节章]\s*/, '')
    .replace(/[·\s]*第\s*\d+\s*段\s*$/, '')
    .trim();
  return last || raw;
}

function isTextbookLabel(label) {
  const key = partKey(label);
  if (!key || key === SUPPLEMENT) return false;
  if (/^课堂补充/.test(key)) return false;
  if (/^第\s*\d+\s*段讲解/.test(key)) return false;
  return /第[一二三四五六七八九十]+[节章]|\s\/\s/.test(String(label || ''));
}

function timingOf(source) {
  const start = Number(source && source.start);
  const end = Number(source && source.end);
  return {
    start: Number.isFinite(start) ? start : null,
    end: Number.isFinite(end) ? end : null,
  };
}

function coverageUnits(lecture, {chars = 1400, gap = 120} = {}) {
  const units = [];
  let current = null;
  for (const source of Array.isArray(lecture) ? lecture : []) {
    const text = textOf(source);
    if (!text) continue;
    const label = partKey(source.sectionTitle) || SUPPLEMENT;
    const times = timingOf(source);
    const split = current && (
      current.label !== label ||
      current.chars + text.length > chars ||
      (times.start !== null && current.end !== null && times.start - current.end > gap)
    );
    if (!current || split) {
      current = {
        id: 'u' + (units.length + 1),
        label,
        textbook: isTextbookLabel(source.sectionTitle) && label !== SUPPLEMENT,
        ids: [],
        parts: [],
        chars: 0,
        start: times.start,
        end: times.end,
      };
      units.push(current);
    }
    current.ids.push(source.id);
    if (explicitFocus(source.originalText || source.text)) (current.focusIds ??= []).push(source.id);
    current.parts.push(text);
    current.chars += text.length;
    if (times.start !== null) current.start = current.start === null ? times.start : Math.min(current.start, times.start);
    if (times.end !== null) current.end = current.end === null ? times.end : Math.max(current.end, times.end);
  }
  return units.map(unit => ({
    id: unit.id,
    label: unit.label,
    textbook: unit.textbook,
    ids: unit.ids.slice(),
    ...(unit.focusIds ? {focusIds: unit.focusIds} : {}),
    text: unit.parts.join('\n'),
    start: unit.start,
    end: unit.end,
  }));
}

function unitMap(units) {
  const map = new Map();
  for (const unit of units) map.set(unit.id, unit.ids.slice());
  return map;
}

function expandIds(values, unitIds, allowed) {
  const out = [];
  for (const value of Array.isArray(values) ? values : []) {
    if (typeof value !== 'string') continue;
    const expanded = unitIds.has(value) ? unitIds.get(value) : [value];
    for (const id of expanded) if (allowed.has(id) && !out.includes(id)) out.push(id);
  }
  return out;
}

function clusters(notes, units, {size = 2, maxChars = 3600} = {}) {
  const unitIds = unitMap(units);
  const allowed = new Set(units.flatMap(unit => unit.ids));
  const groups = [];
  let current = [], chars = 0;
  for (const note of Array.isArray(notes) ? notes : []) {
    const ids = expandIds(note.sourceIds, unitIds, allowed);
    const own = ids.reduce((sum, id) => {
      const unit = units.find(value => value.ids.includes(id));
      return sum + (unit ? unit.text.length / Math.max(1, unit.ids.length) : 0);
    }, 0);
    if (current.length && (current.length >= size || chars + own > maxChars)) {
      groups.push(current); current = []; chars = 0;
    }
    current.push(note); chars += own;
    // A note too large for a group still gets its own group.
    if (own > maxChars && current.length === 1) { groups.push(current); current = []; chars = 0; }
  }
  if (current.length) groups.push(current);
  return groups;
}

function looksLikeKnowledge(text) {
  const value = String(text || '');
  if (value.length < 160) return false;
  return KNOWLEDGE.test(value);
}

function normalizeOutline(outline, {
  units, lectureIds, minNotes = 12, maxNotes = 18, lectureChars = 0,
} = {}) {
  const allowed = lectureIds instanceof Set ? lectureIds : new Set(lectureIds || []);
  const unitIds = unitMap(units || []);
  const notes = [];
  const seen = new Set();
  const issues = [];
  for (const raw of Array.isArray(outline && outline.notes) ? outline.notes : []) {
    if (!raw || typeof raw !== 'object') continue;
    const title = String(raw.title || '').trim();
    const key = String(raw.key || '').trim();
    const kind = KINDS.has(raw.kind) ? raw.kind : '概念';
    const sourceIds = expandIds(raw.sourceIds, unitIds, allowed);
    if (!title || !sourceIds.length) { issues.push({ code: 'invalid-note', key, title }); continue; }
    const unique = seen.has(key) ? key + '-' + (notes.length + 1) : key || 'n' + (notes.length + 1);
    seen.add(unique);
    notes.push({
      key: unique,
      title,
      objective: String(raw.objective || '').trim(),
      kind,
      textbookSection: String(raw.textbookSection || '').trim(),
      sourceIds,
    });
  }
  const omitted = [];
  const rejectedOmissions = [];
  const focusIds = new Set((units || []).flatMap(unit => unit.focusIds || []));
  for (const raw of Array.isArray(outline && outline.omissions) ? outline.omissions : []) {
    if (!raw || typeof raw !== 'object') continue;
    const reason = String(raw.reason || '').trim();
    const proposed = expandIds(raw.sourceIds, unitIds, allowed);
    const protectedIds = proposed.filter(id => focusIds.has(id));
    if (protectedIds.length) {
      rejectedOmissions.push({ sourceIds: protectedIds, reason, code: 'explicit-focus' });
      if (protectedIds.length === proposed.length) continue;
    }
    const ids = proposed.filter(id => !focusIds.has(id));
    const text = (units || []).filter(unit => unit.ids.some(id => ids.includes(id))).map(unit => unit.text).join('\n');
    if (!ids.length || !OMMISSION_REASONS.has(reason)) {
      rejectedOmissions.push({ sourceIds: ids, reason, code: 'invalid-omission' });
      continue;
    }
    if (looksLikeKnowledge(text) && !['考试说明', '课程事务'].includes(reason)) {
      rejectedOmissions.push({ sourceIds: ids, reason, code: 'knowledge-omission' });
      continue;
    }
    omitted.push({ sourceIds: ids, reason });
  }
  // Prefer adjacent topics sharing a section or lecture evidence. A missing
  // textbookSection is common and must not force every merge onto the last card.
  while (notes.length > maxNotes) {
    let index = 0, best = -Infinity;
    for (let i = 0; i < notes.length - 1; i += 1) {
      const left = notes[i], right = notes[i + 1];
      const sameSection = left.textbookSection && left.textbookSection === right.textbookSection;
      const overlap = left.sourceIds.filter(id => right.sourceIds.includes(id)).length;
      const size = left.sourceIds.length + right.sourceIds.length;
      let sharedTitle = 0;
      for (let k = 0; k + 1 < left.title.length; k++) {
        if (right.title.includes(left.title.slice(k, k + 2))) sharedTitle++;
      }
      const score = (sameSection ? 2 : 0) + 2 * overlap / size
        + 2 * sharedTitle / (left.title.length + right.title.length) + 1 / (size + 1);
      if (score > best) { best = score; index = i; }
    }
    const target = notes[index], extra = notes[index + 1];
    target.sourceIds = [...new Set([...target.sourceIds, ...extra.sourceIds])];
    target.objective = [target.objective, extra.title, extra.objective].filter(Boolean).join('；');
    notes.splice(index + 1, 1);
  }
  const assigned = new Set(notes.flatMap(note => note.sourceIds));
  const omittedIds = new Set(omitted.flatMap(item => item.sourceIds));
  const unassigned = [...allowed].filter(id => !assigned.has(id) && !omittedIds.has(id));
  const incomplete = notes.length < minNotes && lectureChars > 6000;
  return {
    throughLine: String(outline && outline.throughLine || '').trim(),
    bigQuestion: String(outline && outline.bigQuestion || '').trim(),
    questionChain: (Array.isArray(outline && outline.questionChain) ? outline.questionChain : []).filter(value => typeof value === 'string' && value.trim()).slice(0, 8),
    notes,
    omissions: omitted,
    rejectedOmissions,
    unassigned,
    issues,
    incomplete,
    reason: incomplete ? `只规划了 ${notes.length} 条笔记，少于 ${minNotes} 条` : '',
  };
}

function normalizeSourceIds(block, {allowedSourceIds, unitIds, lectureIds, fallbackIds = []} = {}) {
  const allowed = allowedSourceIds instanceof Set ? allowedSourceIds : new Set(allowedSourceIds || []);
  const lecture = lectureIds instanceof Set ? lectureIds : new Set(lectureIds || []);
  const units = unitIds instanceof Map ? unitIds : new Map(Object.entries(unitIds || {}));
  const expanded = expandIds(block && block.sourceIds, units, allowed);
  const keep = expanded.filter(id => allowed.has(id));
  const outOfRange = expanded.length - keep.length;
  const withLecture = keep.some(id => lecture.has(id));
  if (!withLecture) {
    for (const id of fallbackIds) if (allowed.has(id) && lecture.has(id) && !keep.includes(id)) { keep.push(id); break; }
  }
  return { sourceIds: keep, outOfRange, lacksLecture: !keep.some(id => lecture.has(id)) };
}

function mergeShortNotes(blocks, {minChars = 150, maxNotes = 18} = {}) {
  const list = Array.isArray(blocks) ? blocks.slice() : [];
  const merges = [];
  for (let index = 0; index < list.length && list.length > 1; index += 1) {
    const block = list[index];
    if (visibleChars(block.text) >= minChars) continue;
    let targetIndex = -1;
    for (let distance = 1; distance < list.length && targetIndex < 0; distance += 1) {
      for (const candidate of [index - distance, index + distance]) {
        if (candidate < 0 || candidate >= list.length || candidate === index) continue;
        if (!block.textbookSection || !list[candidate].textbookSection || block.textbookSection === list[candidate].textbookSection) { targetIndex = candidate; break; }
      }
    }
    if (targetIndex < 0) continue;
    const target = list[targetIndex], short = list[index];
    target.text = [String(target.text || '').trimEnd(), '## ' + short.title, String(short.text || '').trim()].filter(Boolean).join('\n\n');
    target.sourceIds = [...new Set([...(target.sourceIds || []), ...(short.sourceIds || [])])];
    target.details = [target.details, short.details].filter(Boolean).join('\n\n');
    target.links = [...(target.links || []), ...(short.links || [])].slice(0, LIMITS.maxLinksPerNote);
    target.doubts = [...(target.doubts || []), ...(short.doubts || [])];
    target.checks = [...(target.checks || []), ...(short.checks || [])];
    target.cues = [...(target.cues || []), ...(short.cues || [])].slice(0, LIMITS.maxCues);
    target.questions = [...(target.questions || []), ...(short.questions || [])].slice(0, LIMITS.maxQuestions);
    target.terms = [...(target.terms || []), ...(short.terms || [])].slice(0, LIMITS.maxTerms);
    merges.push({ from: short.title, into: target.title, chars: visibleChars(short.text) });
    list.splice(index, 1); index -= 1;
  }
  while (list.length > maxNotes) {
    let index = -1;
    for (let i = 0; i < list.length - 1; i += 1) {
      if (list[i].textbookSection && list[i].textbookSection === list[i + 1].textbookSection) { index = i; break; }
    }
    if (index < 0) index = list.length - 2;
    const target = list[index], extra = list[index + 1];
    target.text = [String(target.text || '').trimEnd(), '## ' + extra.title, String(extra.text || '').trim()].filter(Boolean).join('\n\n');
    target.sourceIds = [...new Set([...(target.sourceIds || []), ...(extra.sourceIds || [])])];
    target.details = [target.details, extra.details].filter(Boolean).join('\n\n');
    target.checks = [...(target.checks || []), ...(extra.checks || [])];
    target.doubts = [...(target.doubts || []), ...(extra.doubts || [])];
    target.terms = [...(target.terms || []), ...(extra.terms || [])].slice(0, LIMITS.maxTerms);
    target.links = [...(target.links || []), ...(extra.links || [])];
    merges.push({ from: extra.title, into: target.title, chars: visibleChars(extra.text), overflow: true });
    list.splice(index + 1, 1);
  }
  return { blocks: list, merges };
}

// A writer often cites the segments it quoted rather than every segment of the
// textbook section it covered. When that section already has a note, the
// missing segments belong to that note; writing a second card for the same
// section duplicates it and pushes the lesson past the 18-note limit. Attach
// them to the most relevant existing note before asking the model for repair.
function attachUnassigned(blocks, units, unassigned) {
  const missing = new Set(Array.isArray(unassigned) ? unassigned : []);
  const attached = [];
  for (const unit of Array.isArray(units) ? units : []) {
    const ids = unit.ids.filter(id => missing.has(id));
    if (!ids.length) continue;
    const candidates = (Array.isArray(blocks) ? blocks : [])
      .filter(block => (block.sourceIds || []).some(id => unit.ids.includes(id)));
    if (!candidates.length) continue;
    const probe = String(unit.text || '');
    const target = candidates
      .map(block => {
        const text = String(block.title || '') + String(block.core || '');
        const shingles = new Set();
        for (let index = 0; index < text.length - 1; index += 1) {
          const pair = text.slice(index, index + 2);
          if (/^[一-龥]{2}$/.test(pair)) shingles.add(pair);
        }
        let score = 0;
        for (const pair of shingles) if (probe.includes(pair)) score += 1;
        return { block, score };
      })
      .sort((a, b) => b.score - a.score)[0].block;
    target.sourceIds = [...new Set([...(target.sourceIds || []), ...ids])];
    for (const id of ids) missing.delete(id);
    attached.push({ unit: unit.id, block: target.key, ids: ids.slice() });
  }
  return { attached, unassigned: [...missing] };
}

function coverageAudit(blocks, units, omissions, lectureIds) {
  const lecture = lectureIds instanceof Set ? lectureIds : new Set(lectureIds || []);
  const assigned = new Set((blocks || []).flatMap(block => block.sourceIds || []).filter(id => lecture.has(id)));
  const omitted = new Set();
  const effectiveOmissions = [];
  for (const item of omissions || []) {
    const sourceIds = [...new Set(item.sourceIds || [])].filter(id => lecture.has(id) && !assigned.has(id) && !omitted.has(id));
    if (!sourceIds.length) continue;
    for (const id of sourceIds) omitted.add(id);
    effectiveOmissions.push({ sourceIds, reason: item.reason });
  }
  const unassigned = [...lecture].filter(id => !assigned.has(id) && !omitted.has(id));
  const unitRows = (units || []).map(unit => {
    const noteKeys = (blocks || []).filter(block => (block.sourceIds || []).some(id => unit.ids.includes(id))).map(block => block.key);
    const assignedHere = unit.ids.filter(id => assigned.has(id)).length;
    const omittedHere = unit.ids.filter(id => omitted.has(id)).length;
    return {
      id: unit.id,
      label: unit.label,
      textbook: !!unit.textbook,
      noteKeys,
      status: assignedHere + omittedHere < unit.ids.length
        ? (assignedHere ? 'partial' : 'unassigned')
        : (assignedHere ? 'covered' : 'omitted'),
    };
  });
  const total = lecture.size;
  const covered = [...lecture].filter(id => assigned.has(id)).length;
  return {
    version: 1,
    rate: total ? covered / total : 0,
    coveredSegments: covered,
    omittedSegments: [...lecture].filter(id => omitted.has(id)).length,
    totalSegments: total,
    units: unitRows,
    omissions: effectiveOmissions,
    unassigned,
  };
}

module.exports = {
  explicitFocus,
  recoverFocus,
  focusAssignments,
  repairedNote,
  SUPPLEMENT,
  OMMISSION_REASONS,
  partKey,
  isTextbookLabel,
  visibleChars,
  coverageUnits,
  unitMap,
  expandIds,
  clusters,
  normalizeOutline,
  normalizeSourceIds,
  mergeShortNotes,
  attachUnassigned,
  coverageAudit,
};
