// Turns ccusage's JSON into the small shape the page draws. Every string from ccusage is
// untrusted: it is cut to a length here and only ever shown as text.
const MAX_SESSIONS = 20_000;
const MAX_TEXT = 300;

const num = (value) => (Number.isFinite(value) && value >= 0 ? value : 0);
const text = (value) => (typeof value === 'string' ? value.slice(0, MAX_TEXT) : '');
const DATE = /^\d{4}-\d{2}-\d{2}$/;

// Older ccusage (seen: 20.0.49) names models it has no name for model_placeholder_<id>. They all
// become one model, "unknown", so a list, a chart or a tooltip never shows the placeholders; their
// tokens and cost are added to it, never dropped.
export const UNKNOWN_MODEL = 'unknown';
const PLACEHOLDER = /^model_placeholder_/i;
const isPlaceholder = (value) => typeof value === 'string' && PLACEHOLDER.test(value);
// A name that would change an object's prototype when used as a key is not a name.
const UNSAFE = new Set(['__proto__', 'constructor', 'prototype']);
const modelName = (value) => (isPlaceholder(value) ? UNKNOWN_MODEL : text(value));
const keyName = (value) => (UNSAFE.has(value) ? '' : value);

function tokens(row) {
  return {
    input: num(row?.inputTokens),
    output: num(row?.outputTokens),
    cacheWrite: num(row?.cacheCreationTokens),
    cacheRead: num(row?.cacheReadTokens),
    total: num(row?.totalTokens),
    cost: num(row?.totalCost),
  };
}

// model name -> [tokens, cost]
function models(row) {
  const out = {};
  for (const part of Array.isArray(row?.modelBreakdowns) ? row.modelBreakdowns : []) {
    const name = keyName(modelName(part?.modelName));
    if (!name) continue;
    const used = num(part.inputTokens) + num(part.outputTokens)
      + num(part.cacheCreationTokens) + num(part.cacheReadTokens);
    const [t, c] = out[name] ?? [0, 0];
    out[name] = [t + used, c + num(part.cost)];
  }
  for (const name of Array.isArray(row?.modelsUsed) ? row.modelsUsed : []) {
    const clean = keyName(modelName(name));
    if (clean && !out[clean]) out[clean] = [0, 0];
  }
  return out;
}

// Per-agent and per-model figures of one day, as name -> [input, output, cacheWrite, cacheRead,
// total, cost], exactly as ccusage gives them. A model's total is its four kinds: ccusage gives no
// per-model total, and a day's total can hold tokens that are in no kind (see group.js).
function splits(parts, nameKey, total) {
  const out = {};
  for (const part of Array.isArray(parts) ? parts : []) {
    const name = keyName(nameKey === 'agent' ? text(part?.agent) : modelName(part?.modelName));
    if (!name) continue;
    const kinds = [num(part.inputTokens), num(part.outputTokens), num(part.cacheCreationTokens), num(part.cacheReadTokens)];
    const row = [...kinds, total(part, kinds), num(part[nameKey === 'agent' ? 'totalCost' : 'cost'])];
    out[name] = (out[name] ?? [0, 0, 0, 0, 0, 0]).map((value, i) => value + row[i]);
  }
  return out;
}

const fourKinds = (part, kinds) => kinds.reduce((a, b) => a + b, 0);

function agentsOf(row) {
  const named = [
    ...(Array.isArray(row?.metadata?.agents) ? row.metadata.agents : []),
    ...(Array.isArray(row?.agents) ? row.agents.map((a) => a?.agent) : []),
  ].map(text).filter(Boolean);
  if (!named.length && row?.agent && row.agent !== 'all') named.push(text(row.agent));
  return [...new Set(named)].sort();
}

export class ReportError extends Error {
  constructor(message) {
    super(message);
    this.code = 'bad_output';
  }
}

export function normalize(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.daily)) {
    throw new ReportError('ccusage output had no daily rows');
  }
  const days = raw.daily
    .filter((row) => DATE.test(row?.period ?? row?.date ?? ''))
    .map((row) => ({
      date: row.period ?? row.date,
      ...tokens(row),
      models: models(row),
      agents: agentsOf(row),
      byAgent: splits(row.agents, 'agent', (part) => num(part.totalTokens)),
      byModel: splits(row.modelBreakdowns, 'modelName', fourKinds),
    }))
    .sort((a, b) => a.date.localeCompare(b.date));
  const all = (Array.isArray(raw.session) ? raw.session : []).map((row) => ({
    id: text(row?.period ?? row?.sessionId),
    project: text(row?.metadata?.projectPath ?? row?.projectPath),
    agents: agentsOf(row),
    ...tokens(row),
    models: Object.keys(models(row)),
    last: text(row?.metadata?.lastActivity ?? row?.lastActivity),
  })).sort((a, b) => b.last.localeCompare(a.last));
  const totals = raw.totals && typeof raw.totals === 'object' ? tokens(raw.totals) : null;
  const unpriced = (Array.isArray(raw.totals?.unpricedModels) ? raw.totals.unpricedModels : [])
    .map(modelName).filter(Boolean);
  return {
    days,
    sessions: all.slice(0, MAX_SESSIONS),
    sessionCount: all.length,
    totals,
    unpriced: [...new Set(unpriced)],
    placeholder: raw.daily.some((row) => (Array.isArray(row?.modelsUsed) && row.modelsUsed.some(isPlaceholder))
      || (Array.isArray(row?.modelBreakdowns) && row.modelBreakdowns.some((part) => isPlaceholder(part?.modelName)))),
  };
}
