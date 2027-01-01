// Resolve generated-card doubts against the classroom transcript, courseware
// and textbook. The body must never carry "待确认"; a number the teacher
// actually said is kept, a courseware-only number is kept as reference, and an
// unsupported number or term is removed.
const guard = require('./term-guard.cjs');
const promptContract = require('./prompt-contract.cjs');

const CORE_MAX = promptContract.STUDY_NOTE.limits.maxCoreChars;

function clampCore(value) {
  const text = String(value || '').trim();
  return Array.from(text).length > CORE_MAX ? Array.from(text).slice(0, CORE_MAX).join('') : text;
}

const TAIL = /(下课|今天就讲到这|今天就到这|大家有问题|没有问题|参考文献|课后|回去看|休息一下)/;
const KNOWLEDGE = /(机制|功能|结构|步骤|定义|分类|特点|作用|过程|原理|调节)/;
const MARK = /(待确认|待核验|需确认)/;

function clean(value) { return String(value || '').replace(/\s+/g, ' ').trim(); }
function compact(value) { return clean(value).replace(/\s+/g, '').toLowerCase(); }
function numbers(value) { return [...new Set(String(value || '').match(/\d+(?:\.\d+)?/g) || [])]; }

function knownTerm(glossary, term) {
  const value = String(term || '').toLowerCase();
  if (!value) return false;
  return [...(glossary || [])].some(item => String(item || '').toLowerCase() === value);
}

function hasNumber(haystack, value) {
  const escaped = String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp('(^|[^\\d.])' + escaped + '($|[^\\d.])').test(haystack);
}

function removeTokens(text, tokens) {
  let value = String(text || '');
  for (const token of tokens) {
    const escaped = String(token).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    value = value.replace(new RegExp('[ \\t]*' + escaped + '[ \\t]*', 'g'), ' ')
      .replace(/[（(][ \t]*[）)]/g, '')
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/([，,、；;])[ \t]*([。；])/g, '$2')
      .replace(/^[ \t]*[，,、；;][ \t]*/, '');
  }
  return value.trim();
}

function removeSentence(text, needle) {
  const parts = String(text).split(/(?<=[。！？；\n])/);
  const key = clean(needle);
  let removed = false;
  const kept = parts.filter(part => {
    if (!removed && key && part.includes(key)) { removed = true; return false; }
    return true;
  });
  if (removed) return kept.join('');
  // No exact quote: drop the sentence containing the first number/term token.
  const token = (numbers(key)[0] || key).slice(0, 40);
  if (!token) return text;
  return parts.filter(part => !part.includes(token)).join('');
}

function stripInline(text) {
  return String(text || '')
    .replace(/[；;](?:课件|教材|课堂|录音|转写)[^；;。|\n]*(?:待确认|待核验|待核实)[）)]?/g, '')
    .replace(/[（(](?:教材转写|课件识别)[^()（）\n|]*?待确认[）)]/g, '')
    .replace(/[（(]\s*(?:数值|名称|具体细节)?待确认[：:]?[^）)]*[）)]/g, '')
    .replace(/\[待确认[^\]]*\]/g, '')
    .replace(/待确认[：:][^。；\n]*/g, '')
    .replace(/待核验[：:]?[^。；\n]*/g, '')
    .replace(/需确认[：:]?[^。；\n]*/g, '')
    .replace(/〔\?〕/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[，,；;]\s*[。.]/g, '。')
    .trim();
}

function termCandidates(doubt) {
  const raw = [doubt.term, doubt.quote].filter(value => typeof value === 'string').join('、');
  return [...new Set(raw.split(/[,，、;；/]/).map(clean).filter(value => value.length >= 2 && value.length <= 40))].slice(0, 8);
}

function sourceTexts(evidence) {
  const lecture = [], references = [];
  for (const item of evidence || []) {
    if (!item || typeof item.text !== 'string' || !item.text.trim()) continue;
    if (item.role === 'lecture') lecture.push(item.text);
    else references.push(item.text);
  }
  return { lecture: lecture.join('\n'), references: references.join('\n') };
}

function resolve({ blocks = [], evidence = [], glossary = new Set(), evidenceItems = [] } = {}) {
  const sources = sourceTexts(evidence);
  const all = [sources.lecture, sources.references, [...glossary].join('\n')].join('\n');
  const resolutions = [];
  const kept = [];
  for (const block of blocks) {
    let text = stripInline(block.text);
    const verified = evidenceItems.filter(i => i.key === block.key && i.located &&
      (i.decision === 'confirm' || i.decision === 'correct')).map(i => i.after || i.quote).filter(Boolean);
    // Compare/prepend the same clamped core that serializeNote wrote.
    const core = clampCore(block.core);
    const warnings = new Set(block.termWarnings || []);
    let drop = false;
    const doubts = [...(block.doubts || [])];
    if (block.termChecks && Array.isArray(block.termChecks.unverified)) {
      for (const term of block.termChecks.unverified) {
        doubts.push({ quote: term, kind: '术语/数值', reason: '课堂转写中未出现' });
        warnings.add(term);
      }
    }
    // Safety net for inline markers or numbers/terms the writer added without
    // a structured doubt: check them against this card's own evidence first.
    const own = (block.sourceIds || []).map(id => (evidence || []).find(item => item && item.id === id)?.text || '').filter(Boolean);
    for (const term of guard.unsupported(text, own, glossary)) {
      if (!doubts.some(item => (item.quote || item.term) === term)) doubts.push({ quote: term, kind: '术语/数值', reason: '卡片自身证据中未出现' });
    }
    for (const doubt of doubts) {
      if (!doubt || typeof doubt !== 'object') continue;
      const quote = clean(doubt.quote || doubt.value || '');
      const kind = String(doubt.kind || '');
      const nums = numbers(doubt.value || quote);
      const terms = termCandidates(doubt);
      const numericKind = nums.length && /数值|数字|公式/.test(kind) && !/[A-Za-z]/.test(quote);
      if (numericKind) {
        for (const value of nums) {
          if (hasNumber(sources.lecture, value)) {
            resolutions.push({ blockKey: block.key, quote, kind: '数值', decision: 'classroom', value });
          } else if (hasNumber(sources.references, value)) {
            resolutions.push({ blockKey: block.key, quote, kind: '数值', decision: 'reference', value });
          } else {
            // The same number elsewhere in the lesson is not a witness.
            // Preserve sentences overlapping a unique verified span in this block.
            const protectedSpans = verified.filter(span => hasNumber(span, value) && text.includes(span)
              && text.indexOf(span) === text.lastIndexOf(span));
if (protectedSpans.length) {
              const ranges = protectedSpans.map(span => {
                const start = text.indexOf(span);
                return { start, end: start + span.length };
              });
              let offset = 0;
              text = text.split(/(?<=[。！？；\n])/).filter(part => {
                const start = offset;
                offset += part.length;
                return ranges.some(r => start < r.end && offset > r.start) || !hasNumber(part, value);
              }).join('');
              resolutions.push({ blockKey: block.key, quote, kind: '数值', decision: 'verified-span', value });
              continue;
            }
            text = removeSentence(text, quote || value);
            resolutions.push({ blockKey: block.key, quote, kind: '数值', decision: 'removed', value });
          }
        }
        continue;
      }
      if (terms.length) {
        // A writer often puts a whole sentence in a term doubt. Check the
        // actual Latin terms and long numbers inside it; never treat the
        // sentence itself as an unsupported term.
        const tokens = [...new Set(terms.flatMap(term => guard.unsupported(term, [all], glossary)))];
        if (!tokens.length) {
          const confirmed = terms.find(term => all.toLowerCase().includes(compact(term)) || knownTerm(glossary, term));
          resolutions.push({
            blockKey: block.key,
            quote,
            kind: '术语',
            decision: confirmed ? 'confirmed' : 'retained',
            term: confirmed || terms[0],
          });
          continue;
        }
        // ASR often writes Pex5 as Pax5 or Hsp60 as Hsp 60. Removing the whole
        // Latin name leaves broken sentences ("在受体 帮助下"). Keep the name
        // in the body and record it in the folded details for courseware check;
        // only unsupported long numbers are removed from the body.
        const latin = tokens.filter(token => /[A-Za-z]/.test(token));
        const numeric = tokens.filter(token => !/[A-Za-z]/.test(token));
        const removableNumbers = numeric.filter(token => !core.includes(token));
        if (removableNumbers.length) text = removeTokens(text, removableNumbers);
        for (const token of [...latin, ...numeric.filter(token => core.includes(token))]) warnings.add(token);
        resolutions.push({
          blockKey: block.key,
          quote,
          kind: '术语',
          decision: latin.length ? 'retained-unverified' : removableNumbers.length ? 'removed' : 'kept-core',
          term: (latin[0] || removableNumbers[0] || numeric[0] || tokens[0]),
          tokens,
        });
        continue;
      }
      const next = removeSentence(text, quote);
      if (core && !next.includes(core)) {
        resolutions.push({ blockKey: block.key, quote, kind: kind || '事实', decision: 'kept-core' });
      } else {
        text = next;
        resolutions.push({ blockKey: block.key, quote, kind: kind || '事实', decision: 'removed' });
      }
    }
    text = stripInline(text);
    if (MARK.test(text)) {
      text = String(text).split(/(?<=[。！？；\n])/).filter(part => !MARK.test(part)).join('');
      text = stripInline(text);
    }
    if (core && !text.includes(core)) text = [core, text].filter(Boolean).join('\n\n');
    // Removing a standalone token can leave a punctuation-only line.
    text = text.replace(/^[ \t]*[。；，、]+[ \t]*$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
    if (!text.trim()) drop = true;
    if (!drop && text.length < 200 && TAIL.test(text) && !KNOWLEDGE.test(text)) drop = true;
    if (!drop && text.length < 400 && /(答题要求|答题指向|答题步骤|回答要求|回答免疫过程|课堂证据仅涉及|未在证据中展开|具体步骤|课堂未逐一讲解|课堂未给出|本节证据范围)/.test((block.title || '') + text)) drop = true;
    if (!drop && !text.trim()) drop = true;
    if (drop) {
      if(process.env.DOUBT_DEBUG)console.error('DROP',block.title,text.length,JSON.stringify(text.slice(0,80)));
      resolutions.push({ blockKey: block.key, quote: '', kind: '卡片', decision: 'dropped' });
      continue;
    }
    block.text = text.trim();
    if (core) block.core = core;
    if (warnings.size) block.termWarnings = [...warnings];
    else delete block.termWarnings;
    block.doubts = [];
    delete block.termChecks;
    kept.push(block);
  }
  return { blocks: kept, resolutions, removed: resolutions.filter(item => item.decision === 'removed' || item.decision === 'dropped').length };
}

module.exports = { version: 1, resolve, stripInline, removeSentence, hasNumber, numbers, sourceTexts };
