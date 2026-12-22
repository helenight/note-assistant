// Local quality audit of a blind packet. No model calls, no writes.
// Compares production and shadow cards using the same title and structure
// rules the app applies, without revealing the key to a model.
const fs = require('node:fs');
const path = require('node:path');
const structure = require('../desktop/card-structure.cjs');
const { titleProblems } = require('../desktop/title-quality.cjs');

const source = path.resolve(process.argv[2] || '.');
const packet = JSON.parse(fs.readFileSync(path.join(source, 'packet.json'), 'utf8'));
const key = JSON.parse(fs.readFileSync(path.join(source, 'key.json'), 'utf8')).key;
const origin = new Map(key.map(row => [row.id, row.origin]));
const textLength = value => Array.from(String(value || '').replace(/\s+/g, '')).length;
const markdownHeadings = value => (String(value || '').match(/^#{1,4}\s+.+$/gm) || []).length;
const fallback = value => /^本单元整理未完整返回|^本单元自动写作未完成/.test(String(value || '').trim());

const groups = new Map();
for (const card of packet.items) {
  const source = origin.get(card.id);
  if (!source) continue;
  const row = {
    ...card,
    origin: source,
    chars: textLength(card.text),
    headings: markdownHeadings(card.text),
    fallback: fallback(card.text),
    structure: structure.check(card.text, { kind: card.kind || '概念', title: card.title }),
  };
  if (!groups.has(source)) groups.set(source, []);
  groups.get(source).push(row);
}

function summarize(rows) {
  const scored = rows.filter(row => !row.fallback);
  const lengths = scored.map(row => row.chars).sort((a, b) => a - b);
  const median = lengths.length ? lengths[Math.floor(lengths.length / 2)] : 0;
  const issues = new Map();
  for (const row of scored) for (const issue of row.structure.issues) issues.set(issue.code, (issues.get(issue.code) || 0) + 1);
  const usedByLesson = new Map();
  let titleIssues = 0, overlongTitles = 0, genericTitles = 0, duplicateTitles = 0, markupTitles = 0;
  for (const row of scored) {
    const used = usedByLesson.get(row.lesson) || new Set();
    const problems = titleProblems(row.title, row.text, { used });
    used.add(String(row.title || '').replace(/\s+/g, ''));
    usedByLesson.set(row.lesson, used);
    titleIssues += problems.length ? 1 : 0;
    overlongTitles += problems.some(problem => problem.code === 'title-length') ? 1 : 0;
    genericTitles += problems.some(problem => problem.code === 'generic-title') ? 1 : 0;
    duplicateTitles += problems.some(problem => problem.code === 'duplicate-title') ? 1 : 0;
    markupTitles += problems.some(problem => problem.code === 'title-markup') ? 1 : 0;
  }
  return {
    cards: rows.length,
    fallback: rows.filter(row => row.fallback).length,
    bodyMedian: median,
    bodyMax: lengths.at(-1) || 0,
    over700: scored.filter(row => row.chars > 700).length,
    sectionsMedian: scored.length ? scored.map(row => row.headings).sort((a, b) => a - b)[Math.floor(scored.length / 2)] : 0,
    structurePass: scored.filter(row => row.structure.ok).length,
    structureErrors: scored.reduce((sum, row) => sum + row.structure.issues.filter(issue => issue.severity === 'error').length, 0),
    structureWarnings: scored.reduce((sum, row) => sum + row.structure.issues.filter(issue => issue.severity === 'warning').length, 0),
    titleIssues, overlongTitles, genericTitles, duplicateTitles, markupTitles,
    issues: Object.fromEntries([...issues.entries()].sort((a, b) => b[1] - a[1])),
  };
}

const report = { source, groups: {}, lessons: [] };
for (const [name, rows] of groups) report.groups[name] = summarize(rows);
for (const lesson of [...new Set(packet.items.map(card => card.lesson))]) {
  const row = { lesson };
  for (const [name, rows] of groups) row[name] = summarize(rows.filter(card => card.lesson === lesson));
  report.lessons.push(row);
}

const out = path.join(source, 'audit.json');
fs.writeFileSync(out, JSON.stringify(report, null, 2));
console.log(JSON.stringify(report.groups, null, 2));
console.log('REPORT', out);
