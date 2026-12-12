// A replay of ccusage over invented history, for the cache tests. A world is a list of sessions, each
// with the usage it had on each day. render() answers the way ccusage 20.1.3 does (probed read-only
// on a development machine, numbers only):
//   - `--since` and `--until` are inclusive days, YYYY-MM-DD or YYYYMMDD;
//   - daily rows are exactly the days in the range, with the same figures a full call gives them;
//   - a session is listed when it has any usage in the range, but its token and cost figures count
//     only the usage inside the range, while its last activity is the whole session's.
export const dashed = (text) => (/^\d{8}$/.test(text ?? '') ? `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6)}` : text);

const KINDS = ['inputTokens', 'outputTokens', 'cacheCreationTokens', 'cacheReadTokens'];

// events: { 'YYYY-MM-DD': [input, output, cacheWrite, cacheRead, cost] }, one model per session.
export const session = (id, agent, model, events, project = `/work/demo/${id}`) => ({ id, agent, model, project, events });

const sum = (parts, key) => parts.reduce((a, p) => a + p[key], 0);
function figures(parts) {
  const out = { totalCost: sum(parts, 'cost') };
  for (const key of KINDS) out[key] = sum(parts, key);
  out.totalTokens = KINDS.reduce((a, key) => a + out[key], 0);
  return out;
}
const part = (modelName, [input, output, write, read, cost]) => ({
  modelName, inputTokens: input, outputTokens: output, cacheCreationTokens: write, cacheReadTokens: read, cost,
});

// Usage that is added to the last day moves the last activity later within that day.
export const lastOf = (s) => {
  const day = Object.keys(s.events).sort().at(-1);
  const minute = String(Math.min(59, Math.round(s.events[day][0]))).padStart(2, '0');
  return `${day}T12:${minute}:00.000Z`;
};

export function render(world, { since = '', until = '' } = {}) {
  const from = dashed(since);
  const to = dashed(until);
  const inRange = (day) => (!from || day >= from) && (!to || day <= to);
  const days = new Map();
  for (const s of world.sessions) {
    for (const [day, event] of Object.entries(s.events)) {
      if (!inRange(day)) continue;
      const row = days.get(day) ?? new Map();
      const key = `${s.agent}\u0000${s.model}`;
      const old = row.get(key) ?? [0, 0, 0, 0, 0];
      row.set(key, old.map((value, i) => value + event[i]));
      days.set(day, row);
    }
  }
  const daily = [...days.keys()].sort().map((day) => {
    const byAgent = new Map();
    for (const [key, event] of days.get(day)) {
      const [agent, model] = key.split('\u0000');
      byAgent.set(agent, [...(byAgent.get(agent) ?? []), part(model, event)]);
    }
    const parts = [...byAgent.values()].flat();
    return {
      period: day,
      agent: 'all',
      ...figures(parts),
      modelsUsed: [...new Set(parts.map((p) => p.modelName))],
      modelBreakdowns: parts,
      metadata: { agents: [...byAgent.keys()] },
      agents: [...byAgent].map(([agent, p]) => ({ agent, ...figures(p), modelsUsed: p.map((x) => x.modelName), modelBreakdowns: p })),
    };
  });
  const sessions = [];
  for (const s of world.sessions) {
    const parts = Object.entries(s.events).filter(([day]) => inRange(day)).map(([, event]) => part(s.model, event));
    if (!parts.length) continue;
    sessions.push({
      period: s.id,
      agent: s.agent,
      ...figures(parts),
      modelsUsed: [s.model],
      modelBreakdowns: [{ ...part(s.model, [sum(parts, 'inputTokens'), sum(parts, 'outputTokens'), sum(parts, 'cacheCreationTokens'), sum(parts, 'cacheReadTokens'), sum(parts, 'cost')]) }],
      metadata: { projectPath: s.project, lastActivity: lastOf(s) },
    });
  }
  const total = (key) => daily.reduce((a, row) => a + row[key], 0);
  return {
    daily,
    session: sessions,
    totals: {
      ...Object.fromEntries([...KINDS, 'totalTokens', 'totalCost'].map((key) => [key, total(key)])),
      unpricedModels: [],
    },
  };
}
