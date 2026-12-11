// Invented ccusage output in the shape ccusage 20 prints for
// `ccusage daily --json --sections daily,session --by-agent`.
const part = (modelName, input, output, write, read, cost) => ({
  modelName, inputTokens: input, outputTokens: output,
  cacheCreationTokens: write, cacheReadTokens: read, cost,
});

// Token and cost sums of some model parts; extra is tokens ccusage counts in the total only.
function figures(parts, extra = 0) {
  const sum = (key) => parts.reduce((a, p) => a + p[key], 0);
  return {
    inputTokens: sum('inputTokens'),
    outputTokens: sum('outputTokens'),
    cacheCreationTokens: sum('cacheCreationTokens'),
    cacheReadTokens: sum('cacheReadTokens'),
    totalTokens: sum('inputTokens') + sum('outputTokens') + sum('cacheCreationTokens') + sum('cacheReadTokens') + extra,
    totalCost: sum('cost'),
  };
}

// byAgent: [[agent, parts, extra]]. Each agent row carries its figures, as --by-agent prints them.
function row(period, byAgent) {
  const parts = byAgent.flatMap(([, p]) => p);
  const extra = byAgent.reduce((a, [, , e = 0]) => a + e, 0);
  return {
    period,
    agent: 'all',
    ...figures(parts, extra),
    modelsUsed: [...new Set(parts.map((p) => p.modelName))],
    modelBreakdowns: parts,
    metadata: { agents: byAgent.map(([agent]) => agent) },
    agents: byAgent.map(([agent, p, e]) => ({ agent, ...figures(p, e), modelsUsed: p.map((x) => x.modelName), modelBreakdowns: p })),
  };
}

function session(id, agent, project, last, parts) {
  const r = row(id, [[agent, parts]]);
  delete r.agents;
  return { ...r, agent, metadata: { projectPath: project, lastActivity: last } };
}

export function ccusageOutput({ evil = false, placeholder = false } = {}) {
  const daily = [
    row('2026-11-02', [['claude', [part('model-a', 10, 20, 30, 1000, 1.5)]]]),
    row('2026-11-03', [['claude', [part('model-a', 5, 5, 5, 100, 0.25)]], ['codex', [part('model-b', 1, 2, 3, 4, 0.5)], 7]]),
    row('2026-11-09', [['pi', [part('model-b', 100, 200, 0, 0, 2)]]]),
    row('2026-12-01', [['codex', [part('model-b', 1, 1, 1, 1, 0.01)]]]),
  ];
  // What ccusage 20.0.49 printed for two Gemini models it had no name for.
  if (placeholder) {
    daily.push(row('2026-12-02', [['gemini', [
      part('model_placeholder_m525', 10, 20, 0, 100, 0.4), part('model_placeholder_m526', 5, 5, 0, 50, 0.1), part('gemini-4-neon', 1, 1, 0, 0, 0.05),
    ]]]));
  }
  const sessions = [
    session('11111111-1111-4111-8111-111111111111', 'claude', '/work/demo/alpha', '2026-11-03T10:00:00.000Z', [part('model-a', 15, 25, 35, 1100, 1.75)]),
    session('22222222-2222-4222-8222-222222222222', 'pi', evil ? '/work/<img src=x onerror="window.pwned=1">' : '/work/demo/beta', '2026-11-09T08:00:00.000Z', [part(evil ? '<b id="bold">model</b>' : 'model-b', 100, 200, 0, 0, 2)]),
  ];
  const sum = (key) => daily.reduce((a, r) => a + r[key], 0);
  return {
    daily,
    session: sessions,
    totals: {
      inputTokens: sum('inputTokens'), outputTokens: sum('outputTokens'),
      cacheCreationTokens: sum('cacheCreationTokens'), cacheReadTokens: sum('cacheReadTokens'),
      totalTokens: sum('totalTokens'), totalCost: sum('totalCost'), unpricedModels: ['model-free'],
    },
  };
}
