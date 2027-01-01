// High-confidence names introduced in the lecture. These are coverage
// prompts, never a source of facts or permission to rewrite a student's text.
const simplify = value => String(value || '').normalize('NFKC').toLowerCase()
  .replace(/[\s*_\-]/g, '');

function collect(lecture, pages = []) {
  const byTerm = new Map();
  function add(term, id) {
    const key = simplify(term);
    if (!byTerm.has(key)) byTerm.set(key, {term, ids: new Set()});
    byTerm.get(key).ids.add(id);
  }
  // Names in a list on an authorized slide matter only if actually spoken.
  const slideNames = new Set();
  for (const page of pages) {
    if (page.role !== 'courseware' || !page.uses.includes('terms')) continue;
    for (const [,name] of page.text.split('【图片与图表识别】')[0]
      .matchAll(/^[ \t]*[•●·-]\s*([\u3400-\u9fff]{3,12})\s*[（(][a-zA-Z][a-zA-Z \d-]{2,60}[）)]/gm)) slideNames.add(name);
  }
  const acronyms = new Map();
  for (const source of lecture) {
    const text = String(source.originalText || source.text).replace(/\s+/g, ' ');
    for (const name of slideNames) if (text.includes(name)) add(name, source.id);
    for (const [,name] of text.matchAll(/(?:称为|叫做|称作)\s*([\u3400-\u9fff]{3,12})(?=[，,。；（(])/g)) {
      if (/[的了呢这那它们个]|叫做|称为/.test(name)) continue;
      const rest = text.slice(text.indexOf(name) + name.length);
      if (rest.includes(name) || /^[，,（(]\s*[a-zA-Z][a-zA-Z -]{2,45}[。.,，）)]/.test(rest)) add(name,source.id);
    }
    for (const [,name] of text.matchAll(/\b(?:is|are) (?:called|known as) (?:an? |the )?([a-z][a-z-]*(?: [a-z][a-z-]*){0,4})[.;,]/gi)) {
      if (name.length >= 5) add(name,source.id);
    }
    // Ignore one-off labels, units and partial matches inside longer symbols.
    for (const [name] of text.matchAll(/\b[A-Z]{3,10}\b/g)) {
      if (!acronyms.has(name)) acronyms.set(name, new Set());
      acronyms.get(name).add(source.id);
    }
  }
  for (const [name,ids] of acronyms) if (ids.size >= 2) for (const id of ids) add(name,id);
  return [...byTerm.values()].map(({term,ids}) => ({term,sourceIds:[...ids]}));
}

// A glossary, heading, question or evidence quote alone is not an explanation.
function explains(text, term) {
  const needle = simplify(term);
  return String(text || '').split('\n').some((line,i,lines) => {
    if (/^\s*#/.test(line) || /^\s*\|[\s:|-]+\|/.test(lines[i+1] || '')) return false;
    if (/^[A-Z]{3,10}$/.test(term) && !new RegExp('\\b'+term+'\\b','i').test(line)) return false;
    const body = simplify(line);
    if (!body.includes(needle)) return false;
    const rest = body.replaceAll(needle,'').replace(/[（(][a-z\d,]+[）)]/g,'');
    if (/^[,，]?[a-z]+[.。]?$/.test(rest) && /[\u3400-\u9fff]/.test(term)) return false;
    if (rest.includes('、') && !/[→|:，,]|[是为能可使由将在]|结合|促进|抑制/.test(rest)) return false;
    return rest.replace(/[^\p{L}\d]/gu,'').length >= 5;
  });
}

function missing(points, blocks) {
  return points.filter(p => !blocks.some(b => explains(b.text,p.term)));
}

function forIds(points, ids) {
  const allowed = new Set(ids);
  return points.filter(p=>p.sourceIds.some(id=>allowed.has(id))).map(p=>p.term);
}

// Shared lecture segments do not make every related card a primary lesson.
// Prefer an explicit title, then the plan, then the most supporting sources.
function owners(points, notes, keyPoints) {
  const result = new Map();
  for (const {term, sourceIds} of points) {
    let best = -1;
    for (const note of notes) {
      const hits = sourceIds.filter(id=>note.sourceIds.includes(id)).length;
      if (!hits) continue;
      const mentions = text => /^[A-Z]{3,10}$/.test(term)
        ? new RegExp('\\b'+term+'\\b','i').test(text)
        : simplify(text).includes(simplify(term));
      const plan = [note.objective, ...(keyPoints.get(note.key) || [])].join(' ');
      const score = (mentions(note.title) ? 4 : 0) + (mentions(plan) ? 2 : 0) + hits / sourceIds.length;
      if (score > best) {
        best = score;
        result.set(term, note.key);
      }
    }
  }
  return result;
}

// A named mechanism may be mentioned in more segments than the one where it
// was introduced. Give overlapping writers the specific title that owns it.
function reservations(notes, points, owners, lecture) {
  const texts = new Map(lecture.map(s=>[s.id,simplify(s.originalText || s.text)]));
  const titles = new Map(notes.map(n=>[n.key,n.title]));
  const named = points.flatMap(({term})=>{
    const primary = owners.get(term), title = titles.get(primary);
    if (!title || simplify(term).length<4 || !simplify(title).includes(simplify(term))) return [];
    return [{term,primary,title}];
  });
  return new Map(notes.map(n=>{
    const relevant = named.filter(p=>p.primary!==n.key && !simplify(n.title).includes(simplify(p.term)) &&
      n.sourceIds.some(id=>texts.get(id)?.includes(simplify(p.term))));
    return [n.key,relevant.length ? relevant : undefined];
  }));
}

// Separate unmentioned examples from genuinely unassigned segments. A unit
// may contain many already explained topics. Never send its whole body back.
function repairUnits(units, lecture, audit, gaps, blocks, outline) {
  const wanted = new Set([...audit.unassigned, ...gaps.flatMap(p=>p.sourceIds)]);
  const sources = new Map(lecture.map(s=>[s.id, s.originalText || s.text]));
  return units.flatMap(unit => {
    const ids = unit.ids.filter(id=>wanted.has(id));
    if (!ids.length) return [];
    const points = forIds(gaps,ids);
    const candidates = blocks.filter(b=>b.sourceIds.some(id=>unit.ids.includes(id)) ||
      outline.notes.some(n=>n.key===b.key && n.sourceIds.some(id=>ids.includes(id))));
    const evidence = ids.map(id=>({id,text:sources.get(id)}));
    return [{id:unit.id, sourceIds:ids, points, candidates:candidates.map(b=>b.key),
      text:evidence.map(s=>s.id+' '+s.text).join('\n')}];
  });
}

// Reject a catch-all recap when its headings revisit multiple existing cards
// and it teaches none of the requested names. Leave its sources pending.
function repeatsTopics(block, existing, gaps) {
  if (block.sections.length < 3) return false;
  if (forIds(gaps,block.sourceIds).some(term=>explains(block.text,term))) return false;
  const topics = new Set();
  for (const section of block.sections) {
    const phrases = [...section.heading.matchAll(/(?=([\u3400-\u9fff]{4}))/g)].map(m=>m[1]);
    for (const phrase of phrases) {
      const matches = existing.filter(b => b.title.includes(phrase));
      if (matches.length === 1) { topics.add(matches[0].key); break; }
    }
  }
  return topics.size >= 2;
}

module.exports = {collect, explains, missing, forIds, owners, reservations, repairUnits, repeatsTopics};
