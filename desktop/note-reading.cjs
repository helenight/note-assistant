// Operate on the authoritative, reviewed Markdown, never reconstitute stale sections.
const clean = s => String(s || '').normalize('NFKC').replace(/\s+/gu, '').toLowerCase();
const termKey = s => clean(s).replace(/复合体/g, '复合物');
function paragraphs(line) {
  if (line.length <= 120 || /^(?:\s*(?:[-*] |\d+[.)] |#|\||\x60))/.test(line) || line.includes('→')) return [line];
  // Only break at sentence boundaries outside inline markup. Do not invent
  // logical steps from punctuation, or hard-wrap math/quoted text.
  const pieces = [];
  let start = 0, depth = 0, math = false, bold = false;
  for (let i=0; i<line.length; i++) {
    const c = line[i];
    if (c === '$' && line[i-1] !== '\\') math = !math;
    if (math) continue;
    if (line.startsWith('**',i)) { bold = !bold; i++; continue; }
    if ('（(“【《'.includes(c)) depth++;
    if ('）)”】》'.includes(c)) depth = Math.max(0,depth-1);
    if (!depth && !bold && '。！？；'.includes(c)) {
      pieces.push(line.slice(start,i+1));
      start = i+1;
    }
  }
  if (start < line.length) pieces.push(line.slice(start));
  const out = [];
  for (const part of pieces) {
    if (out.length && out.at(-1).length + part.length <= 100) out[out.length-1] += part;
    else out.push(part);
  }
  return out;
}

// Match the headword independently of a bilingual gloss. Prose, links,
// times, math and existing Markdown are not list labels.
function emphasizeLabel(line, terms) {
  return line.replace(/^(\s*(?:[-+*]|\d+[.)])\s+)([^：:。！？；，、,*$（）()\[\]\n]+?)(\s*(?:（[^（）：:*$\n]+）|\([^()：:*$\n]+\)))?(：|:(?![\/\d]))(?=\s*\S)/u,
    (match, prefix, term, gloss = '', colon) => {
      if (!/[\p{L}]/u.test(term) || term !== term.trim()) return match;
      // Long names supplied by the term index are labels too. Keep the
      // conservative prose fallback only for otherwise unstructured lists.
      if (!gloss && !terms.has(termKey(term)) && term.length > 16 && !/^[\w /-]+$/u.test(term)) return match;
      return prefix + '**' + term + gloss + colon + '**';
    });
}

function formatBody(text, terms = new Set()) {
  let fence = '';
  return text.split('\n').flatMap(line => {
    const marker = line.trim().match(/^(?:\x60{3}|\$\$|\\\[|\\\])/u)?.[0];
    if (fence) {
      if (line.trim().endsWith(fence)) fence = '';
      return line;
    }
    if (marker) {
      const end = marker === '\\[' ? '\\]' : marker;
      if (!line.trim().slice(marker.length).endsWith(end)) fence = end;
      return line;
    }
    const point = line.replace(/^（\d+）\s*/, '- ');
    const label = emphasizeLabel(point, terms);
    return paragraphs(label);
  }).join('\n');
}

// A spelling is an index entry, not a new definition. Only attach English
// names actually present in the selected sources, with one spelling per lesson.
function organize(blocks, evidenceById, matches = new Map()) {
  const dictionary = new Map();
  const report = { cards: blocks.length, terms: 0, distinctions: 0, longLines: 0 };
  for (const b of blocks) {
    const pages = (matches.get(b.key) || []).filter(r => r.uses?.includes('terms'));
    const sources = [...(b.sourceIds || []).map(id => evidenceById.get(id)), ...pages.map(p => p.text)].filter(Boolean);
    const support = sources.map(termKey);
    const text = termKey(b.text.slice(b.text.startsWith(b.core) ? b.core.length : 0));
    const kept = new Map();
    for (const entry of b.terms || []) {
      const term = String(entry?.term || '').trim(), id = termKey(term);
      if (!id || !text.includes(id) || !support.some(s => s.includes(id))) continue;
      const names = String(entry.meaning || '').split(/[,，;；、]/u).map(t=>t.trim()).filter(name =>
        /^[a-zA-Zα-ωΑ-Ω][a-zA-Zα-ωΑ-Ω0-9β /()‐–-]{0,70}$/u.test(name.normalize('NFKC')) &&
        clean(name)!==id && support.some(s => s.includes(clean(name))));
      const meaning = names.join(', ');
      if (!dictionary.has(id)) dictionary.set(id, {term, meaning});
      else if (!dictionary.get(id).meaning && meaning) dictionary.get(id).meaning = meaning;
      kept.set(id, dictionary.get(id));
    }
    b.terms = [...kept.values()];
    b.readingLayout = 2;
    if (b.confusion && (text.includes(termKey(b.confusion)) || /待确认|课堂提问|学生回答/.test(b.confusion))) b.confusion = '';
    if (b.confusion) report.distinctions++;
    const prefix = b.core && b.text.startsWith(b.core+'\n\n') ? b.core+'\n\n' : '';
    const body = formatBody(b.text.slice(prefix.length), kept);
    b.text = prefix + body;
    report.terms += b.terms.length;
    report.longLines += body.split('\n').filter(t=>!t.startsWith('|') && t.length>150).length;
  }
  return report;
}
// Shared phrases identify candidates for the final editor. They are not an
// authorization to erase paragraphs: one negation can reverse a conclusion.
function overlaps(blocks) {
  const candidates = [];
  const notes = blocks.map(b => {
    const body = b.core && b.text.startsWith(b.core) ? b.text.slice(b.core.length) : b.text;
    const headings = clean(body.split('\n').filter(s => s.startsWith('#')).join(' '));
    const terms = new Set([...(b.terms || []).map(t => t.term), ...b.title.split(/[与、和及]/u)]
      .map(clean).filter(t => t.length >= 3 && (clean(b.title).includes(t) || headings.includes(t))));
    return {key:b.key, title:clean(b.title), terms, body:clean(body), headings};
  });
  for (const owner of notes) for (const other of notes) {
    if (owner === other) continue;
    const shared = [...owner.terms].filter(t => {
      if (!owner.body.includes(t) || !other.body.includes(t)) return false;
      const mentions = note => note.body.split(t).length - 1;
      const rank = note => (note.title.includes(t) ? 100 : 0) + (note.headings.includes(t) ? 20 : 0) + Math.min(mentions(note), 15);
      const inTitle = owner.title.includes(t);
      if (!other.headings.includes(t) && (mentions(other) < (inTitle ? 1 : 2) || notes.filter(n => n.body.includes(t)).length > 4)) return false;
      return rank(owner) > rank(other) && notes.every(n => rank(n) <= rank(owner));
    });
    if (shared.length) candidates.push({primary:owner.key, secondary:other.key, topics:shared.slice(0, 3)});
  }
  return candidates.slice(0, 24);
}

// Give the editor an actual repeated passage, even when the headings or
// indexed terms differ. A match is never an instruction to delete text.
function sharedPassages(blocks) {
  const seen = new Map(), pairs = new Map();
  for (const b of blocks) {
    const body = b.core && b.text.startsWith(b.core+'\n\n') ? b.text.slice(b.core.length+2) : b.text;
    for (const line of body.split('\n')) {
      if (/^\s*(?:#|\x60)/.test(line)) continue;
      const text = line.replace(/\*\*/g,'');
      for (let i=0; i+10<=text.length; i++) {
        const part = text.slice(i,i+10);
        if ((part.match(/\p{Script=Han}/gu)||[]).length < 7) continue;
        if (!seen.has(part)) seen.set(part, new Map());
        const matches = seen.get(part);
        for (const [key,prior] of matches) {
          if (key===b.key) continue;
          const id = key+'|'+b.key;
          let end = i+10;
          while (end<text.length && end-i<64 && prior[end-i]===text[end]) end++;
          if ((pairs.get(id)?.phrase.length || 0)<end-i)
            pairs.set(id,{keys:[key,b.key],phrase:text.slice(i,end)});
        }
        if (!matches.has(b.key)) matches.set(b.key,text.slice(i,i+64));
      }
    }
  }
  return [...pairs.values()].sort((a,b)=>b.phrase.length-a.phrase.length).slice(0,20);
}

// The lesson's first spelling and each card's bilingual index stay visible.
// Do not fold ambiguous aliases, acronyms alone, formulas or structured rows.
function compactGlosses(blocks) {
  let folded = 0;
  const seen = new Set();
  for (const b of blocks) {
    const prefix = b.core && b.text.startsWith(b.core+'\n\n') ? b.core+'\n\n' : '';
    const pairs = (b.terms || []).flatMap(({term,meaning})=>{
      if (!/^\p{Script=Han}{2,}$/u.test(term) || !/[a-z]{4}/i.test(meaning || '')) return [];
      const names = meaning.split(/[,，]/).map(t=>t.trim());
      if (!names.every(t=>/^[A-Za-z][A-Za-z -]*$/.test(t))) return [];
      return [{term,names,id:term+'('+names.join(',')+')'}];
    });
    const found = new Set();
    const body = b.text.slice(prefix.length);
    if (/\x60{3}|\$\$|\\\[/.test(body)) continue;
    b.text = prefix + body.split('\n').map(line=>{
      if (/^\s*(?:#|\|)|[$\x60\[\]]/.test(line)) return line;
      return line.replace(/（([a-zA-Z ,，-]+)）/g, (match,gloss,at)=>{
        const names = gloss.split(/[,，]/).map(t=>t.trim()).join(',');
        const options = pairs.filter(p=>line.slice(0,at).endsWith(p.term) && p.names.join(',')===names);
        if (options.length!==1) return match;
        const id = options[0].id;
        found.add(id);
        if (!seen.has(id)) return match;
        folded++;
        return '';
      });
    }).join('\n');
    for (const id of found) seen.add(id);
  }
  return folded;
}

// Refer to existing prose by ID. Never let a returned key or a model-supplied
// original select an unrelated sentence, or shorten both sides of a pair.
function targets(blocks, shared, overlaps) {
  const result = [], used = new Set();
  const byKey = new Map(blocks.map(b=>[b.key,b]));
  function add(b, pair, predicate, primary) {
    if (!b || result.length>=24) return;
    const body = b.text.slice(b.core && b.text.startsWith(b.core+'\n\n') ? b.core.length+2 : 0);
    if (/\x60{3}|\$\$|\\\[/.test(body)) return;
    for (const line of body.split('\n')) {
      if (line.length<22 || line.length>180 || /[|$#？\x60→[\]]/.test(line)) continue;
      const prefix = line.match(/^\s*(?:[-+] |\d+[.)] )(?:\*\*[^*]+\*\*[：:]?)?/)?.[0] || '';
      const before = line.slice(prefix.length);
      if (before.length<22 || before.includes('*') || !predicate(before)) continue;
      if (b.text.indexOf(before)!==b.text.lastIndexOf(before) || used.has(b.key+'\n'+before)) continue;
      used.add(b.key+'\n'+before);
      const questions = (b.questions||[]).map(t=>t.q).slice(0,3);
      result.push({id:'p'+(result.length+1),key:b.key,before,pair,primary,questions});
      return;
    }
  }
  // Use title-backed ownership even when two writers paraphrased the
  // mechanism differently. The primary card itself is never a target here.
  for (const {primary,secondary,topics} of overlaps) {
    const a=byKey.get(primary), b=byKey.get(secondary);
    if (!a || !b) continue;
    const named=topics.filter(t=>t.length>=4 && clean(a.title).includes(t) && !clean(b.title).includes(t));
    if (named.length) add(b,[primary,secondary].sort().join('|'),s=>named.some(t=>clean(s).includes(t)),primary);
  }
  for (const {keys,phrase} of shared) {
    const owner = overlaps.find(p=>keys.includes(p.primary) && keys.includes(p.secondary)
      && p.topics.some(t=>clean(phrase).includes(t)))?.primary;
    const pair = [...keys].sort().join('|');
    if (result.some(t=>t.pair===pair)) continue;
    for (const key of keys) if (owner!==key) add(byKey.get(key),pair,s=>s.includes(phrase),owner);
  }
  return result;
}

function finish(blocks, review, points = [], allowed) {
  const byKey = new Map(blocks.map(b=>[b.key,b]));
  const choices = review?.distinctions;
  if (Array.isArray(choices) && new Set(choices.map(c=>c?.key)).size===choices.length && choices.length <= Math.ceil(blocks.length/2) &&
      choices.every(c=>byKey.has(c?.key) && typeof c.text==='string' && c.text.length<=240)) {
    for (const b of blocks) {
      const text = choices.find(c=>c.key===b.key)?.text.trim() || '';
      b.confusion = /待确认|待核验|待核实/.test(text) ? '' : text;
    }
  }
  if (Array.isArray(review?.retainExamples) && review.retainExamples.every(k=>byKey.has(k))) {
    for (const b of blocks) if (!review.retainExamples.includes(b.key)) b.example=null;
  }
  let applied=0, unchanged=0;
  // Only accept the old free-form shape when replaying an old review.
  const edits = allowed ? (Array.isArray(review?.condense) ? review.condense : []).map(item=>{
    const target=allowed.find(t=>t.id===item?.id);
    return {...target,after:item?.text};
  }) : (Array.isArray(review?.edits) ? review.edits : []);
  const changedPairs = new Set();
  for (const edit of edits) {
    const b=byKey.get(edit?.key);
    if (!b) continue;
    const {before,after}=edit;
    if (typeof before!=='string' || typeof after!=='string' || !before.trim()) continue;
    if (before.trim()===after.trim()) { unchanged++; continue; }
    if (allowed && (changedPairs.has(edit.pair) || after.length>=before.length ||
        /[\r\n\x60*[\]]|详见|参见|本卡/.test(after))) continue;
    const primary = allowed && byKey.get(edit.primary);
    if (/待确认|待核验|待核实/.test(after) ||
        after.length<before.length*(primary ? .4 : .7) || after.length>before.length*(primary ? .9 : 1.4) ||
        /[|$#？]/.test(before+after)) continue;
    const at=b.text.indexOf(before);
    if (at<0 || at<(b.core?.length||0) || at!==b.text.lastIndexOf(before)) continue;
    const start=b.text.lastIndexOf('\n',at-1)+1;
    if (/^\s*(?:#|\||\x60)/.test(b.text.slice(start))) continue;
    if (b.text.slice(start,at).split('$').length%2===0) continue;
    const protectedWords = value=>(value.match(/\d+(?:\.\d+)?%?|[<>≤≥±]|不|无|未|非(?!常)|仅|至少|至多|正极|负极|正端|负端|促进|抑制|增加|减少/g)||[]).join('|');
    if (protectedWords(before)!==protectedWords(after)) continue;
    const next=b.text.slice(0,at)+after+b.text.slice(at+before.length);
    const terms=[...points.map(p=>p.term), ...(b.terms||[]).map(t=>t.term)];
    if (terms.some(t=>before.includes(t) && !after.includes(t))) continue;
    if (primary) {
      // A strong compression must not remove the unique part of a sentence
      // or an answer cue. Preserve technical symbols and qualifications.
      const atoms=s=>s.match(/[A-Za-zα-ωΑ-Ω]+(?:[-/][a-zA-Z0-9]+)*|只有|除非|如果|当|可能|通常|必须|相等|大于|小于|高于|低于|上升|下降/g)||[];
      if ([...new Set(atoms(before))].some(t=>!after.includes(t))) continue;
      const answers=(b.questions||[]).map(q=>clean(q.a)).join('\n');
      const evidence=clean(primary.text);
      const retained=clean(next);
      const lost = [...clean(before).matchAll(/(?=([\u3400-\u9fff]{4}))/g)].map(m=>m[1]).filter(t=>!retained.includes(t));
      if (lost.some(t=>answers.includes(t)) || (after.length<before.length*.7 && !lost.some(t=>evidence.includes(t)))) continue;
    }
    b.text=next;
    if (allowed) changedPairs.add(edit.pair);
    applied++;
  }
  return {applied, unchanged, rejected:edits.length-applied-unchanged, distinctions:blocks.filter(b=>b.confusion).length};
}
module.exports = { organize, finish, formatBody, paragraphs, overlaps, sharedPassages, compactGlosses, targets };
