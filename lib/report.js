// Turns ccusage's JSON into the small shape the page draws. Every string from ccusage is
// untrusted: it is cut to a length here and only ever shown as text.
const MAX_SESSIONS = 20_000;
const MAX_TEXT = 300;

const num = (value) => (Number.isFinite(value) && value >= 0 ? value : 0);
const text = (value) => (typeof value === 'string' ? value.slice(0, MAX_TEXT) : '');
const DATE = /^\d{4}-\d{2}-\d{2}$/;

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
    const name = text(part?.modelName);
    if (!name) continue;
    const used = num(part.inputTokens) + num(part.outputTokens)
      + num(part.cacheCreationTokens) + num(part.cacheReadTokens);
    const [t, c] = out[name] ?? [0, 0];
    out[name] = [t + used, c + num(part.cost)];
  }
  for (const name of Array.isArray(row?.modelsUsed) ? row.modelsUsed : []) {
    const clean = text(name);
    if (clean && !out[clean]) out[clean] = [0, 0];
  }
  return out;
}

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
  return {
    days,
    sessions: all.slice(0, MAX_SESSIONS),
    sessionCount: all.length,
    totals,
    unpriced: (Array.isArray(raw.totals?.unpricedModels) ? raw.totals.unpricedModels : [])
      .map(text).filter(Boolean),
  };
}
