// Model-written topic titles are meant to be labels, but the provider often
// appends a definition sentence or a textbook path. Keep the label only; a
// card title must stay scannable and must not become a paragraph.
const PUNCT = /[，,。；;：:！？!?]/u;
const GENERIC = /^(?:概念|结构|功能|机制|过程|分类|特点|作用|定义|原理|总结|概述|概念与组成|结构与功能|功能与结构|机制与过程|过程与机制|分类与特点|课堂知识|课堂补充|补充|其他|无)$/u;
const LEADING = /^(?:第[一二三四五六七八九十0-9]+[节章][、.．]?\s*|[一二三四五六七八九十]+[、.．]\s*|\d+[、.．]\s*|[（(][一二三四五六七八九十0-9]+[）)]\s*|[①②③④⑤⑥⑦⑧⑨⑩]\s*)/u;
const SENTENCE_START = /^(?:由于|当|如果|若|因为|所以|其|这|该|可|能|通过|引起|导致|参与|调节|是|为)/u;
const chars = value => Array.from(value);

const QUOTE_PAIRS = {'"':'"', "'":"'", '“':'”', '‘':'’', '《':'》'};

function stripOuterQuotes(value) {
  const text = value.trim();
  const list = chars(text);
  if (list.length >= 2 && QUOTE_PAIRS[list[0]] === list[list.length - 1]) {
    return list.slice(1, -1).join('').trim();
  }
  return text;
}

function clean(value) {
  return stripOuterQuotes(String(value || '')
    .replace(/ /g, ' ')
    .replace(/\s+/g, ' ')
    .trim())
    .replace(LEADING, '')
    .trim();
}

function sentencePart(value) {
  const part = value.split(PUNCT).find(Boolean);
  return (part || value).trim();
}

function stripDefinition(value) {
  const at = value.search(/\s/u);
  if (at <= 0) return value;
  const first = value.slice(0, at).trim();
  const rest = value.slice(at).trim();
  const size = chars(first).length;
  // A real multi-word title such as "CO_{2} 的运输形式" or "T 细胞…" keeps its
  // space. A definition starts with the term again or with a sentence opener.
  if (size < 2 || size > 20 || rest.startsWith('的')) return value;
  const head = chars(first).slice(0, 2).join('');
  if (rest.startsWith(head) || SENTENCE_START.test(rest)) return first;
  return value;
}

function trimTail(value) {
  return value
    .replace(/[，,。；;：:、\s]+$/u, '')
    .replace(/(?:的|与|和|及)$/u, '')
    .trim();
}

function shortTitle(value, {max = 28} = {}) {
  let raw = clean(value);
  if (!raw) return '';
  // A short, already-scannable title is left alone. In particular a manually
  // written "知识点一 · 课堂整理" must not lose its first half on every read.
  if (chars(raw).length <= max) return raw;
  if (raw.includes('·')) {
    const parts = raw.split(/\s*·\s*/u).map(clean).filter(Boolean);
    if (parts.length > 1) {
      const last = parts[parts.length - 1];
      if (last && !GENERIC.test(last) && chars(last).length <= max) raw = last;
      else {
        const first = stripDefinition(sentencePart(parts[0]));
        raw = first && !GENERIC.test(first) ? first : (last || parts[0]);
      }
    }
  }
  raw = stripDefinition(sentencePart(raw));
  if (chars(raw).length > max) {
    const first = raw.split(/\s+/u)[0];
    if (first && chars(first).length >= 2 && chars(first).length <= max) raw = first;
  }
  if (chars(raw).length > max) {
    const list = chars(raw);
    let cut = max;
    for (let i = max; i >= Math.max(8, Math.floor(max * 0.6)); i--) {
      if (/[的与和及对在为是，,。；;：:]/u.test(list[i - 1])) { cut = i; break; }
    }
    raw = list.slice(0, cut).join('');
  }
  raw = trimTail(raw).replace(/^[,，。；;：:、\s]+/u, '');
  if (!raw || GENERIC.test(raw)) {
    const fallback = clean(value);
    raw = chars(fallback).slice(0, max).join('');
  }
  return chars(raw).slice(0, max).join('').trim();
}

module.exports = {shortTitle};
