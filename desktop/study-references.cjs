// Supplemental page witnesses never enter the lecture-ID namespace.
const MAX_EXCERPT = 850;
const MAX_PAGES = 4;
const reasoning = /(?:判断一下|分别对应|怎么判断|如何判断|根据.{0,18}(?:推断|判断)|(?:对照组|实验组|突变体).{0,45}(?:为什么|哪个|图|变化|推测)|(?:为什么|能否|说明什么).{0,25}(?:实验|图中|突变体)|从.{0,10}图.{0,16}(?:看出|说明))/u;

function tokens(text) {
  const set = new Set();
  for (const [word] of text.toLowerCase().matchAll(/[a-z][a-z0-9-]{2,}|[\p{Script=Han}]{2,}/gu)) {
    if (/^[a-z]/.test(word)) { set.add(word); continue; }
    for (let i = 1; i < word.length; i++) {
      const pair = word.slice(i - 1, i + 1);
      if (!/[的了呢吗啊我们这那它他是有在把和就个一也]/.test(pair)) {
        set.add(pair);
        if (i >= 2 && !/[的了呢吗啊我们这那它他是有在把和就个一也]/.test(word[i - 2])) set.add(word.slice(i - 2, i + 1));
      }
    }
  }
  return set;
}

function indexPages(snap) {
  const pages = [], df = new Map();
  for (const source of [...(snap.evidence || []), ...(snap.referenceEvidence || [])]) {
    const role = source.contentAuthority;
    if (source.role === 'lecture' || !['courseware', 'textbook'].includes(role)) continue;
    const uses = ['terms', 'figures', 'tables'].filter(key => source.usage?.[key] === true);
    const text = String(source.text || '').trim();
    if (!uses.length || !text || !source.id) continue;
    const terms = tokens(text);
    for (const term of terms) df.set(term, (df.get(term) || 0) + 1);
    pages.push({ source, text, terms, role, uses });
  }
  return { pages, df };
}

// Long slides often start with the English legend and put the actual panel
// descriptions at the bottom. Pick one continuous, quotable window.
function excerpt(page, weights) {
  if (page.text.length <= MAX_EXCERPT) return page.text;
  const last = page.text.length - MAX_EXCERPT;
  let best = -1, start = 0;
  for (let offset = 0; ; offset = Math.min(last, offset + 300)) {
    const window = page.text.slice(offset, offset + MAX_EXCERPT).toLowerCase();
    let score = 0;
    for (const [term, weight] of weights) if (window.includes(term)) score += weight;
    if (score > best) { best = score; start = offset; }
    if (offset === last) break;
  }
  return page.text.slice(start, start + MAX_EXCERPT);
}

function select(index, note, lectureText) {
  const title = tokens(note.title), spoken = tokens(lectureText);
  const ranked = [];
  for (const page of index.pages) {
    let score = 0, anchor = false, longHits = 0;
    const shared = new Map();
    for (const term of page.terms) {
      if (!spoken.has(term)) continue;
      const rarity = Math.log((index.pages.length + 1) / index.df.get(term));
      const weight = (1 + rarity) * (title.has(term) ? 2 : 1) * (term.length >= 3 ? 2 : 1);
      if (term.length >= 3 && (title.has(term) || rarity >= 1.7)) anchor = true;
      if (term.length >= 3) longHits++;
      shared.set(term, weight);
      score += weight;
    }
    if ((!anchor && longHits < 2) || shared.size < 2 || score < 10) continue;
    ranked.push({ score: score / Math.sqrt(40 + page.terms.size), page, shared });
  }
  const refs = [];
  const lines = lectureText.split('\n');
  const tail = lines.length >= 12 ? tokens(lines.slice(-Math.ceil(lines.length * .4)).join('\n')) : null;
  while (ranked.length && refs.length < MAX_PAGES) {
    ranked.sort((a,b) => b.score - a.score);
    const { page, shared } = ranked.shift();
    const limit = page.role === 'courseware' ? (tail ? 3 : 2) : 1;
    if (refs.filter(x => x.role === page.role).length >= limit) continue;
    refs.push({ id: page.source.id, role: page.role, uses: page.uses,
      location: String(page.source.location || '').slice(0, 180),
      text: excerpt(page, shared) });
    // Prefer a second slide that explains a different part of the card.
    for (const candidate of ranked) {
      if (candidate.page.role !== page.role) continue;
      if (tail && page.role === 'courseware') {
        let tailScore = 0;
        for (const [term, weight] of candidate.shared) if (tail.has(term)) tailScore += weight;
        candidate.score = (.2 * candidate.score) + tailScore / Math.sqrt(40 + candidate.page.terms.size);
      }
      const overlap = [...candidate.shared.keys()].filter(term => shared.has(term)).length;
      candidate.score *= 1 - .35 * overlap / candidate.shared.size;
    }
  }
  return refs;
}

// A page match is not a citation. Require two exact excerpts from the
// per-card allowlists. Never trust model-supplied page numbers or labels.
function verifiedChecks(raw, refs, evidence, allowed) {
  const checks = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    const page = refs.find(ref => ref.id === item?.pageId);
    const lecture = evidence.get(item?.sourceId);
    if (!page || !lecture || !allowed.includes(item.sourceId)) continue;
    const exact = (s, text) => typeof s === 'string' && s.trim().length >= 4 && s.length <= 160 && text.includes(s);
    if (!exact(item.pageQuote, page.text) || !exact(item.lectureQuote, lecture.originalText || lecture.text)) continue;
    if (!['figure','term','table','conflict'].includes(item.kind)) continue;
    const use = {figure:'figures', term:'terms', table:'tables'}[item.kind];
    if (use && !page.uses.includes(use)) continue;
    if (checks.some(x => x.pageId === page.id && x.kind === item.kind)) continue;
    checks.push({ pageId: page.id, location: page.location, kind: item.kind,
      sourceId: item.sourceId, lectureQuote: item.lectureQuote, pageQuote: item.pageQuote,
      reason: typeof item.reason === 'string' ? item.reason.trim().slice(0, 200) : '' });
    if (checks.length === 3) break;
  }
  return checks;
}

module.exports = { indexPages, select, verifiedChecks, reasoning, MAX_EXCERPT, MAX_PAGES };
