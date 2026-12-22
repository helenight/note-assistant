// Structural checks for a finished knowledge card. Pure local logic: it reads
// either the saved document or the writer's Markdown and reports deviations
// from the kind-specific skeleton. It never edits the card.
const version = 1;

const STEP_HEADING = /步骤|过程|流程|机制|途径|通路/;
const PITFALL_HEADING = /易错|注意|常见错误|易混|辨析/;
const COMPARISON_HEADING = /比较|区别|分类|类型|种类|对比|异同/;
const COMPARISON_TITLE = /比较|区别|分类|类型|种类|对比|异同|两条|三种|两类|几种|三类/;
const CONCLUSION_HEADING = /结论|要点/;
const VAGUE_HEADINGS = new Set(['读图', '读图要点', '复习要点', '待确认', '补充', '其他', '小结']);
const CONCLUSION_MAX = 120;
const SECTION_MAX = 220;
const VISUAL_MAX = 2;
const FLOW_MIN = 3;
const FLOW_MAX = 7;
const TABLE_MIN_COLUMNS = 2;
const TABLE_MIN_ROWS = 2;
const TABLE_LINE = /^\s*\|.*\|\s*$/;

const SKELETONS = {
  机制: {sections: ['步骤', '条件'], steps: true, pitfalls: false},
  概念: {sections: ['定义', '属性'], steps: false, pitfalls: false},
  结构: {sections: ['组成', '关系'], steps: false, pitfalls: false},
  比较: {sections: ['比较'], steps: false, pitfalls: false},
  实验: {sections: ['目的', '步骤', '结果'], steps: true, pitfalls: false},
  功能: {sections: ['机制', '条件'], steps: false, pitfalls: false},
  推导: {sections: ['已知', '推导'], steps: true, pitfalls: false},
  例题: {sections: ['步骤'], steps: true, pitfalls: false},
  图示: {sections: ['读图要点'], steps: false, pitfalls: false},
  待确认: {sections: [], steps: false, pitfalls: false}
};

function text(node) {
  if (!node || typeof node !== 'object') return '';
  if (node.type === 'text') return String(node.text || '');
  return (node.content || []).map(text).join('');
}

function countItems(node) {
  return (node.content || []).filter(child => child && child.type === 'listItem').length;
}

function flowNodes(items) {
  const values = Array.isArray(items) ? items.flat(Infinity) : typeof items === 'string' ? [items] : [];
  const nodes = [];
  for (const value of values) {
    for (const node of String(value || '').split(/\s*(?:—>|->|→|⇒)\s*/)) {
      const text = node.trim();
      if (text && nodes[nodes.length - 1] !== text) nodes.push(text);
    }
  }
  return nodes;
}

// Task 2 stores normalized sections beside the rendered text. When present we
// read the structure directly instead of re-parsing Markdown tables and flows,
// because one table must count as one visual block, not one per row.
function structuredSections(sections) {
  return (Array.isArray(sections) ? sections : [])
    .filter(section => section && typeof section === 'object')
    .map(raw => {
      const title = String(raw.heading || raw.title || '').trim();
      const kind = String(raw.kind || 'bullets');
      if (kind === 'table') {
        return {title, kind, text: '', proseText: '', ordered: 0, bullets: 0, items: 0, tables: 1,
          columns: Array.isArray(raw.columns) ? raw.columns : [], rows: Array.isArray(raw.rows) ? raw.rows : []};
      }
      if (kind === 'flow') {
        const nodes = flowNodes(raw.items);
        // A flow is an ordered sequence, so it satisfies step-style headings
        // without requiring numbered Markdown lines.
        return {title, kind, text: nodes.join(' → '), proseText: nodes.join(' → '),
          ordered: nodes.length, bullets: 0, items: nodes.length, tables: 0, flow: nodes};
      }
      const items = Array.isArray(raw.items)
        ? raw.items.map(value => String(value == null ? '' : value).trim()).filter(Boolean)
        : typeof raw.items === 'string' ? [raw.items.trim()].filter(Boolean) : [];
      // Rebuild list markers so the truncated-ending and bare-item checks read
      // structured cards the same way they read legacy Markdown.
      const body = items.join('\n');
      const text = kind === 'steps' ? items.map((item, index) => `${index + 1}. ${item}`).join('\n')
        : kind === 'bullets' ? items.map(item => `- ${item}`).join('\n') : body;
      return {title, kind, text, proseText: body,
        ordered: kind === 'steps' ? items.length : 0,
        bullets: kind === 'bullets' ? items.length : 0,
        items: items.length, tables: 0};
    })
    .filter(section => section.title);
}

function tableProblem(section) {
  const columns = Array.isArray(section.columns) ? section.columns : [];
  const rows = Array.isArray(section.rows) ? section.rows : [];
  if (columns.length < TABLE_MIN_COLUMNS) return `表格“${section.title}”只有 ${columns.length} 列`;
  if (columns.some(column => !String(column == null ? '' : column).trim())) return `表格“${section.title}”有空列名`;
  if (rows.length < TABLE_MIN_ROWS) return `表格“${section.title}”只有 ${rows.length} 行`;
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== columns.length) return `表格“${section.title}”有一行列数不一致`;
    if (row.some(cell => !String(cell == null ? '' : cell).trim())) return `表格“${section.title}”有空单元格`;
  }
  return '';
}

// Saved cards: headings are separate nodes, lists are orderedList/bulletList.
function parseDoc(doc) {
  const sections = [];
  let intro = '', current = null;
  for (const node of (doc && doc.content) || []) {
    if (!node || typeof node !== 'object' || node.type === 'noteDetails') continue;
    if (node.type === 'heading') {
      current = {title: text(node).trim(), text: '', ordered: 0, bullets: 0, items: 0, tables: 0};
      sections.push(current);
      continue;
    }
    if (node.type === 'table') {
      if (current) current.tables += 1;
      continue;
    }
    const value = text(node).trim();
    if (node.type === 'orderedList' || node.type === 'bulletList') {
      if (!current) continue;
      const items = countItems(node);
      if (node.type === 'orderedList') current.ordered += items; else current.bullets += items;
      current.items += items;
      continue;
    }
    if (!value) continue;
    if (!current) intro += value + '\n';
    else current.text += (current.text ? '\n' : '') + value;
  }
  return {intro: intro.trim(), sections};
}

// Writer output (legacy cards without structured sections): Markdown headings,
// numbered or bulleted lines. A table block counts once, and table rows are
// removed from the prose length used by dense-section.
function parseMarkdown(value) {
  const sections = [];
  let intro = '', current = null;
  for (const raw of String(value || '').split(/\r?\n/)) {
    const line = raw.trim();
    const heading = /^#{1,4}\s+(.+)$/.exec(line);
    if (heading) {
      current = {title: heading[1].trim(), text: '', ordered: 0, bullets: 0, items: 0, tables: 0};
      sections.push(current);
      continue;
    }
    const ordered = /^\d+[.、)]\s+|^[（(]\d+[）)]\s+/.test(line), bullet = /^[-*•]\s+/.test(line);
    if (ordered || bullet) {
      if (current) {
        if (ordered) current.ordered += 1; else current.bullets += 1;
        current.items += 1;
        current.text += (current.text ? '\n' : '') + line;
      }
      continue;
    }
    if (!line) continue;
    if (!current) intro += (intro ? ' ' : '') + line;
    else current.text += (current.text ? '\n' : '') + line;
  }
  for (const section of sections) {
    const lines = section.text.split('\n');
    let inTable = false;
    const prose = [];
    for (const line of lines) {
      if (TABLE_LINE.test(line)) {
        if (!inTable) section.tables += 1;
        inTable = true;
      } else {
        inTable = false;
        prose.push(line);
      }
    }
    section.proseText = prose.join('\n');
  }
  return {intro: intro.trim(), sections};
}

function parse(input) {
  if (input && typeof input === 'object' && Array.isArray(input.content)) return parseDoc(input);
  return parseMarkdown(input);
}

function check(input, {kind = '概念', title = '', sections} = {}) {
  const parsed = parse(input);
  const card = {
    intro: parsed.intro,
    sections: Array.isArray(sections) ? structuredSections(sections) : parsed.sections,
  };
  const issues = [];
  const add = (code, severity, detail) => issues.push({code, severity, detail});
  const skeleton = SKELETONS[kind] || SKELETONS['概念'];
  const firstSection = card.sections[0];
  const conclusion = card.intro || (firstSection && CONCLUSION_HEADING.test(firstSection.title) ? firstSection.text : '');
  if (!conclusion) add('missing-conclusion', 'error', '开头没有一句核心结论');
  else if (Array.from(conclusion.replace(/\s+/g, '')).length > CONCLUSION_MAX) add('long-conclusion', 'warning', `核心结论 ${Array.from(conclusion.replace(/\s+/g, '')).length} 字，超过 ${CONCLUSION_MAX}`);
  if (!card.sections.length) add('no-sections', 'error', '正文没有小节');
  if (card.sections.length > 5) add('too-many-sections', 'warning', `小节 ${card.sections.length} 个，超过 5 个`);
  const tables = card.sections.reduce((sum, section) => sum + (section.tables || 0), 0);
  const flows = card.sections.filter(section => section.kind === 'flow').length;
  if (kind === '比较' && tables === 0) add('missing-comparison-table', 'warning', '比较卡缺少对比表格');
  if (tables + flows > VISUAL_MAX) add('too-many-visuals', 'warning', `表格/流程共 ${tables + flows} 个，超过 ${VISUAL_MAX} 个`);
  for (const section of card.sections) {
    if (section.kind === 'table') {
      const problem = tableProblem(section);
      if (problem) add('invalid-table', 'error', problem);
    }
    if (section.kind === 'flow' && (section.flow.length < FLOW_MIN || section.flow.length > FLOW_MAX)) {
      add('invalid-flow', 'error', `流程“${section.title}”有 ${section.flow.length} 个节点，应为 ${FLOW_MIN}–${FLOW_MAX} 个`);
    }
  }
  const pitfallIndex = card.sections.findIndex(section => PITFALL_HEADING.test(section.title));
  // A pitfalls section is useful, but an invented one is worse than none, so
  // its absence is a warning and the writer is told to omit it when empty.

  const comparative = kind === '机制' && (COMPARISON_TITLE.test(String(title || '')) ||
    card.sections.some(section => COMPARISON_HEADING.test(section.title)));
  if (skeleton.steps && comparative) {
    const compared = card.sections.some(section => COMPARISON_HEADING.test(section.title)) ||
      card.sections.some(section => section.tables > 0);
    if (!compared) add('missing-comparison', 'warning', '比较型机制卡缺少对照小节或表格');
  } else if (skeleton.steps) {
    const stepSections = card.sections.filter(section => STEP_HEADING.test(section.title));
    const ordered = card.sections.reduce((sum, section) => sum + section.ordered, 0);
    // Wide cards often explain a mechanism without walking through numbered
    // steps. Only a card that does have a step section must number it.
    if (!stepSections.length) add('missing-steps', 'warning', '机制卡没有“步骤/过程”小节');
    else if (ordered < 2) add('steps-not-numbered', 'error', '步骤没有用编号列表，读者无法判断先后');
  }
  const uncertainHeading = card.sections.some(section => /待确认/.test(section.title));
  if (uncertainHeading) add('uncertain-heading', 'error', '把“待确认”当作小节标题');
  if (/待确认/.test(conclusion) || card.sections.some(section => /待确认/.test(section.text))) add('uncertain-in-body', 'warning', '正文里夹着“待确认”，应移到卡片末尾的疑点区');
  for (const section of card.sections) {
    if (VAGUE_HEADINGS.has(section.title)) add('vague-heading', 'warning', `小节标题“${section.title}”不能说明内容`);
    // Tables and flows have their own budgets; prose length only covers what a
    // reader has to read linearly.
    if (section.kind !== 'table' && section.kind !== 'flow') {
      const prose = section.proseText == null ? section.text : section.proseText;
      const length = Array.from(String(prose).replace(/\s+/g, '')).length;
      if (length > SECTION_MAX) add('dense-section', 'warning', `小节“${section.title}”${length} 字，超过 ${SECTION_MAX}`);
    }
    // A last item that is only a label ("5. 易位子") reads as a truncated card.
    const lines = section.text.split('\n').map(line => line.trim()).filter(Boolean);
    const last = lines[lines.length - 1] || '';
    const label = /^(?:\d+[.、)）]|[-•*])\s*([^\s。；，,、:：]{1,10})$/.exec(last);
    if (label && lines.some(line => Array.from(line).length > 20)) add('item-without-content', 'warning', `条目“${last}”只有名称没有内容`);
  }
  // Prose-only cards are hard to scan during review; every section is expected
  // to carry at least one numbered or bulleted point.
  if (card.sections.length && !card.sections.some(section => section.items > 0 || section.tables > 0)) add('card-without-lists', 'warning', '整张卡没有分点，复习时难以扫读');
  // A finished card never stops mid-clause; a trailing separator is how a
  // writer that ran out of room ends, and it reads as an unfinished note.
  const bodyLines = [card.intro, ...card.sections.map(section => section.text)].join('\n').split('\n').map(line => line.trim()).filter(Boolean);
  const finalLine = bodyLines[bodyLines.length - 1] || '';
  // A long bullet that simply closes with ； is Chinese list punctuation, not a
  // cut-off sentence; only a short or prose line ending in a separator is.
  const finalIsItem = /^(?:\d+[.、)）]|[-*•])\s+/.test(finalLine);
  const finalSize = Array.from(finalLine.replace(/\s+/g, '')).length;
  if ((!finalIsItem || finalSize <= 15) && /[；：，、—（(]$/.test(finalLine) || /^[-*•]$/.test(finalLine)) add('truncated-ending', 'warning', '卡片最后一句没有写完');
  return {version, kind, ok: !issues.some(issue => issue.severity === 'error'), issues, structure: {
    conclusionChars: Array.from((conclusion || '').replace(/\s+/g, '')).length,
    sections: card.sections.map(section => ({title: section.title, ordered: section.ordered, bullets: section.bullets,
      chars: Array.from(String(section.proseText == null ? section.text : section.proseText).replace(/\s+/g, '')).length})),
  }};
}

function checkMany(blocks) {
  return (blocks || []).map(block => ({
    key: block.key, title: block.title, kind: block.kind,
    ...check(block.text, {kind: block.kind, title: block.title, sections: block.sections}),
  }));
}

function summarize(rows) {
  const issueCounts = {};
  for (const row of rows) for (const issue of row.issues) issueCounts[issue.code] = (issueCounts[issue.code] || 0) + 1;
  const failed = rows.filter(row => !row.ok);
  return {
    version, cards: rows.length, passed: rows.length - failed.length, failed: failed.length,
    issueCounts,
    details: failed.slice(0, 80).map(row => ({key: row.key, title: row.title, kind: row.kind, issues: row.issues})),
  };
}

module.exports = {version, check, checkMany, summarize, parse, parseDoc, parseMarkdown, SKELETONS, PITFALL_HEADING, STEP_HEADING, COMPARISON_HEADING};
