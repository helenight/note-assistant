// Split complete lecture text, including a short overlap at sentence boundaries.
// Every candidate must retain a verbatim quote from the batch that produced it.
const promptContract = require('./prompt-contract.cjs');

function focusPlan(snap, common, instruction) {
  const parts = [];
  for (const source of snap.evidence) {
    let offset = 0;
    while (offset < source.text.length) {
      let end = Math.min(offset + 6000, source.text.length);
      if (end < source.text.length) { const at = Math.max(source.text.lastIndexOf('。', end), source.text.lastIndexOf('\n', end)); if (at > offset + 3000) end = at + 1; if (/[\uD800-\uDBFF]/.test(source.text[end - 1])) end--; }
      parts.push({ ...source, text: source.text.slice(offset, end) });
      if (end === source.text.length) break;
      offset = end - 200; if (/[\uDC00-\uDFFF]/.test(source.text[offset])) offset++;
    }
  }
  const groups = []; let group = [], size = 0;
  for (const part of parts) { if (group.length && size + part.text.length > 12000) { groups.push(group); group = []; size = 0; } group.push(part); size += part.text.length; }
  if (group.length) groups.push(group);
  if (!groups.length) throw Error('没有可分析的课堂转写文字');
  const cards = (snap.focusCards || []).map(card => ({ id: card.id, title: card.title, text: card.text, sourceIds: card.sourceIds }));
  const mapInputBound = cards.length ? Buffer.byteLength(JSON.stringify(mappingMessages(cards, Array.from({ length: 8 }, () => ({ title: 'x'.repeat(200), text: 'x'.repeat(200), quote: 'x'.repeat(300), sourceIds: ['x'.repeat(32)] })), common)), 'utf8') + 512 : 0;
  return {
    batches: groups.map((sources, index) => ({ sources, messages: [{ role: 'system', content: common }, { role: 'user', content: instruction + '\n这是整节课的第 ' + (index + 1) + ' / ' + groups.length + ' 批，完整阅读本批，从可靠线索提取重点；原话尽量使用短引文。不要补写其他批次的内容。\n学习资料（sourceIds 使用 evidence.id）：\n' + JSON.stringify({ action: 'focus', course: snap.course, evidence: sources }) }] })),
    cards, common, mapEnabled: cards.length > 0, mapInputBound, mapOutputTokens: 4096,
  };
}

function mappingMessages(cards, items, common) {
  const payload = {
    action: 'focus_map',
    items: items.map((item, index) => ({ index: index + 1, title: String(item.title || '').slice(0, 200), text: String(item.text || '').slice(0, 200), quote: String(item.quote || '').slice(0, 300), sourceIds: item.sourceIds || [] })),
    cards: cards.map(card => ({ id: card.id, title: card.title, text: String(card.text || '').slice(0, 3000), sourceIds: card.sourceIds || [] })),
  };
  return promptContract.stage({
    base: common,
    system: promptContract.FOCUS.mapSystem,
    task: promptContract.FOCUS.mapTask,
    contract: promptContract.FOCUS.mapContract,
    payload,
  });
}

const normalized = value => String(value || '').replace(/\s+/g, '');

function exactSpan(text, needle) {
  const source = String(text || '');
  let compact = '', positions = [];
  for (let index = 0; index < source.length; index++) {
    if (/\s/.test(source[index])) continue;
    compact += source[index]; positions.push(index);
  }
  const at = compact.indexOf(needle);
  return at < 0 ? null : source.slice(positions[at], positions[at + needle.length - 1] + 1);
}

function verifiedHighlights(result, cards, items) {
  if (!Array.isArray(result?.highlights)) return { highlights: [], warnings: ['重点位置回复格式无效，未写入高亮；卡片内容未改变。'] };
  const byId = new Map(cards.map(card => [card.id, card]));
  const titles = items.map(item => String(item.title || ''));
  const warnings = [], highlights = [], seen = new Set(), counts = {};
  for (const item of result.highlights.slice(0, promptContract.FOCUS.limits.maxHighlights)) {
    if (!item || typeof item !== 'object') continue;
    const card = byId.get(item.blockId), quote = String(item.quote || '').trim(), needle = normalized(quote);
    const body = normalized(card?.text);
    if (!card) { warnings.push('一条重点高亮未找到对应卡片，已跳过；卡片内容未改变。'); continue; }
    const span = exactSpan(card.text, needle);
    if (needle.length < 2 || needle.length > promptContract.FOCUS.limits.maxQuote || !body.includes(needle) || needle.length >= body.length || !span || /[\n\t]/.test(span)) {
      warnings.push('一条重点高亮未能在现有卡片中逐字找到，已跳过；卡片内容未改变。');
      continue;
    }
    const index = item.focusIndex;
    const resolved = Number.isInteger(index) && index >= 1 && index <= items.length ? index - 1 : titles.indexOf(item.title);
    if (resolved < 0) { warnings.push('一条重点高亮未对应到本课重点，已跳过；卡片内容未改变。'); continue; }
    const key = item.blockId + '\u0000' + needle;
    if (seen.has(key) || (counts[resolved] || 0) >= promptContract.FOCUS.limits.maxPerItem) continue;
    seen.add(key); counts[resolved] = (counts[resolved] || 0) + 1;
    highlights.push({ blockId: item.blockId, quote, title: String(item.title || items[resolved].title || '').slice(0, 200), focusIndex: resolved + 1 });
  }
  return { highlights, warnings: [...new Set(warnings)] };
}

// If the mapping model is unavailable, keep the feature useful without
// inventing prose: reuse a sentence already present in a card that cites the
// same lecture span, or one with strong character overlap with the focus text.
function localHighlights(cards, items) {
  const bigrams = value => { const text = normalized(value); const out = new Set(); for (let i = 0; i < text.length - 1; i++) out.add(text.slice(i, i + 2)); return out; };
  const result = [];
  for (const [index, item] of items.entries()) {
    const target = bigrams((item.text || '') + (item.quote || ''));
    let best = null;
    for (const card of cards) {
      const related = (card.sourceIds || []).some(id => (item.sourceIds || []).includes(id));
      for (const sentence of String(card.text || '').split(/[。！？\n]/).map(value => value.trim()).filter(value => value.length >= 6 && value.length <= 120)) {
        const grams = bigrams(sentence);
        if (!grams.size) continue;
        const overlap = [...grams].filter(gram => target.has(gram)).length / grams.size;
        const score = overlap + (related ? .2 : 0);
        if (overlap >= .35 && (!best || score > best.score)) best = { blockId: card.id, quote: sentence, title: item.title, focusIndex: index + 1, score };
      }
    }
    if (best) result.push({ blockId: best.blockId, quote: best.quote, title: best.title, focusIndex: best.focusIndex });
  }
  return result;
}

function verifiedItems(result, sources) {
  if (!Array.isArray(result?.focus)) throw Error('本批未返回有效重点列表；已完成批次和原文保留');
  const items = [], warnings = [];
  for (const item of result.focus) {
    const valid = item && ['title', 'text', 'quote', 'detail'].every(key => typeof item[key] === 'string' && item[key].trim()) && item.title.length <= 200 && item.text.length <= 40000 && item.quote.length <= 3000 && item.detail.length <= 3000 && Array.isArray(item.sourceIds) && item.sourceIds.length > 0 && item.sourceIds.every(id => sources.some(s => s.id === id)) && item.sourceIds.some(id => sources.some(s => s.id === id && normalized(s.text).includes(normalized(item.quote))));
    if (valid) items.push({ ...item, sourceIds: [...new Set(item.sourceIds)] });
    else warnings.push('一条重点建议缺少有效原话或出处，未加入重点；原资料保留。');
  }
  return { items, warnings };
}

function mergedItems(items) {
  const merged = new Map();
  for (const item of items) {
    const key = normalized(item.title).replace(/[，。:：、]/g, ''); const existing = merged.get(key);
    if (!existing) { merged.set(key, { ...item, sourceIds: [...item.sourceIds] }); continue; }
    existing.sourceIds = [...new Set([...existing.sourceIds, ...item.sourceIds])];
    if (!existing.text.includes(item.text)) existing.text = (existing.text + '\n' + item.text).slice(0, 40000);
    if (!existing.detail.includes(item.detail)) existing.detail = (existing.detail + '\n' + item.detail).slice(0, 3000);
  }
  return [...merged.values()];
}

async function runFocus({ quote, request, json, key, usageCost }) {
  const plan = quote.snap.focusPlan, batches = plan.batches, cards = quote.snap.focusCards || [], items = [], warnings = [];
  const mapEnabled = !!plan.mapEnabled && cards.length > 0;
  const total = batches.length + (mapEnabled ? 1 : 0);
  quote.recordedCost = 0; quote.usage = { prompt_tokens: 0, completion_tokens: 0, batchesCompleted: 0, unreportedBatches: 0 };
  for (const [index, batch] of batches.entries()) {
    await request('cloud.check', { id: quote.id });
    await request('cloud.progress', { id: quote.id, stage: 'generate', message: `识别课堂重点 ${index + 1} / ${batches.length} 批`, batchNumber: index + 1, totalBatches: total, completedBatches: index });
    quote.submitted = true; quote.batchPending = true;
    const response = await json(quote.config.endpoint + '/chat/completions', { progress: { id: quote.id, label: `识别课堂重点 ${index + 1} / ${batches.length} 批` }, method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: quote.model, messages: batch.messages, response_format: { type: 'json_object' }, enable_thinking: false, temperature: .2, max_tokens: quote.maxTokens }) });
    quote.batchPending = false;
    const cost = usageCost(quote.model, response.usage);
    quote.recordedCost = cost === null || quote.recordedCost === null ? null : quote.recordedCost + cost; quote.usage.batchesCompleted++;
    if (cost === null) quote.usage.unreportedBatches++;
    else { quote.usage.prompt_tokens += response.usage.prompt_tokens; quote.usage.completion_tokens += response.usage.completion_tokens; }
    const choice = response.choices?.[0];
    if (choice?.finish_reason === 'length') throw Error('本批重点回复未完整返回；之前批次和费用记录已保存，不会自动重发');
    let result; try { result = JSON.parse(choice?.message?.content); } catch { throw Error('本批重点格式无效；之前批次和原文已保存，不会自动重发'); }
    const verified = verifiedItems(result, batch.sources); items.push(...verified.items); warnings.push(...verified.warnings);
    await request('cloud.checkpoint', { id: quote.id, data: { focus: mergedItems(items), warnings: [...new Set(warnings)], completedBatches: index + 1, totalBatches: total } });
    await request('cloud.progress', { id: quote.id, stage: 'validate', message: `已完成 ${index + 1} / ${batches.length} 批重点核验`, completedBatches: index + 1, totalBatches: total });
  }
  const focus = mergedItems(items).slice(0, 8);
  let highlights = [];
  if (mapEnabled && focus.length) {
    await request('cloud.check', { id: quote.id });
    await request('cloud.progress', { id: quote.id, stage: 'validate', message: '把重点对应到已有笔记', batchNumber: batches.length + 1, totalBatches: total, completedBatches: batches.length });
    quote.submitted = true; quote.batchPending = true;
    try {
      const response = await json(quote.config.endpoint + '/chat/completions', { progress: { id: quote.id, label: '把重点对应到已有笔记' }, method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: quote.model, messages: mappingMessages(cards, focus, plan.common), response_format: { type: 'json_object' }, enable_thinking: false, temperature: 0, max_tokens: plan.mapOutputTokens || 4096 }) });
      const cost = usageCost(quote.model, response.usage);
      quote.recordedCost = cost === null || quote.recordedCost === null ? null : quote.recordedCost + cost; quote.usage.batchesCompleted++;
      if (cost === null) quote.usage.unreportedBatches++;
      else { quote.usage.prompt_tokens += response.usage.prompt_tokens; quote.usage.completion_tokens += response.usage.completion_tokens; }
      const choice = response.choices?.[0];
      if (choice?.finish_reason === 'length') warnings.push('重点位置回复未完整返回，未写入高亮；卡片内容未改变。');
      else {
        let result; try { result = JSON.parse(choice?.message?.content); } catch { result = null; }
        if (result) {
          const verified = verifiedHighlights(result, cards, focus);
          highlights = verified.highlights; warnings.push(...verified.warnings);
        } else warnings.push('重点位置回复格式无效，未写入高亮；卡片内容未改变。');
      }
    } catch (error) {
      warnings.push('重点位置分析未完成，未写入高亮；卡片内容未改变。');
      quote.recordedCost = null; quote.usage.unreportedBatches++;
    }
    quote.batchPending = false;
    if (!highlights.length) highlights = localHighlights(cards, focus);
    await request('cloud.checkpoint', { id: quote.id, data: { focus, highlights, warnings: [...new Set(warnings)], completedBatches: total, totalBatches: total } }).catch(() => {});
  }
  await request('cloud.progress', { id: quote.id, stage: 'save', message: '保存重点高亮', completedBatches: total, totalBatches: total });
  // A lesson gets at most eight suggestions; more would stop being 'highlights'.
  await request('cloud.finish', { id: quote.id, result: { focus, highlights, warnings: [...new Set(warnings)] }, usage: quote.usage, cost: quote.recordedCost });
}

module.exports = { focusPlan, mappingMessages, verifiedHighlights, localHighlights, verifiedItems, mergedItems, runFocus };
