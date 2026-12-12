// Invented data for the README images and the page tests. Every host, folder, model, number and
// session here is made up; nothing on this computer is read.
import { EMPTY, validate } from '../lib/config.js';
import { encode, fromFull } from '../lib/history.js';
import { commandPreview, installText } from '../lib/scripts.js';
import { FIXED, HARNESSES, NOT_APPLICABLE, OPTIONS, SCHEMA_VERSION, BASE_VERSION } from '../lib/options.js';

const DAY = 86_400_000;
export const LATEST = '20.1.3';

// A small seeded generator, so every run draws the same pictures.
function random(seed) {
  let x = seed >>> 0;
  return () => {
    x = (x * 1664525 + 1013904223) >>> 0;
    return x / 2 ** 32;
  };
}

const pad = (n) => String(n).padStart(2, '0');
const dateOf = (ms) => {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
};

// agent, model, share of tokens, price per million tokens. The same model can come under a router
// prefix or an effort suffix, with a price of its own: that is what the Merged names fold.
const MIX = {
  'pc-1': [
    ['claude', 'claude-sonnet-4-5', 0.4, 0.9],
    ['claude', 'claude-haiku-4-5', 0.1, 0.25],
    ['codex', 'gpt-5-codex', 0.12, 0.6],
    ['codex', 'cx/gpt-5-codex', 0.1, 0.66],
    ['opencode', 'openrouter/gpt-5-codex', 0.04, 0.7],
    ['gemini', 'gemini-2.5-flash-high', 0.07, 0.5],
    ['gemini', 'gemini-2.5-flash-low', 0.05, 0.3],
    ['gemini', 'gemini-2.5-flash-lite', 0.04, 0.1],
    ['pi', '[pi] qwen3-coder', 0.08, 0.15],
  ],
  'pc-2': [
    ['claude', 'claude-sonnet-4-5', 0.5, 0.9],
    ['opencode', 'qwen3-coder', 0.2, 0.15],
    ['opencode', 'unknown', 0.18, 0],
    ['opencode', 'glm-4.6', 0.12, 0.3],
  ],
  'pc-3': [
    ['claude', 'claude-sonnet-4-5', 0.7, 0.9],
    ['claude', 'claude-haiku-4-5', 0.3, 0.25],
  ],
};

// [input, output, cacheWrite, cacheRead, total, cost], the shape report.js gives per agent and model.
const addSplit = (into, name, values) => {
  into[name] = (into[name] ?? [0, 0, 0, 0, 0, 0]).map((v, i) => v + values[i]);
};

const FOLDERS = ['paper-kite', 'tide-table', 'moss-garden', 'lantern-api', 'quiet-forms', 'orbit-notes'];

function report(name, { days, scale, seed, today, placeholder = false }) {
  const rnd = random(seed);
  const mix = MIX[name];
  const rows = [];
  for (let i = days - 1; i >= 0; i -= 1) {
    const at = today - i * DAY;
    const weekday = new Date(at).getUTCDay();
    if (rnd() < (weekday === 0 || weekday === 6 ? 0.55 : 0.08)) continue;
    const total = Math.round(scale * (0.3 + rnd() * 1.4) * (1 + (days - i) / days));
    const models = {};
    const agents = new Set();
    let cost = 0;
    const kinds = { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 };
    const byAgent = {};
    const byModel = {};
    for (const [agent, model, share, price] of mix) {
      if (rnd() < 0.2) continue;
      const tokens = Math.round(total * share * (0.6 + rnd() * 0.8));
      const c = (tokens / 1e6) * price;
      models[model] = [tokens, c];
      agents.add(agent);
      cost += c;
      const split = [Math.round(tokens * 0.01), Math.round(tokens * 0.02), Math.round(tokens * 0.05)];
      split.push(tokens - split[0] - split[1] - split[2]);
      kinds.input += split[0];
      kinds.output += split[1];
      kinds.cacheWrite += split[2];
      kinds.cacheRead += split[3];
      addSplit(byAgent, agent, [...split, tokens, c]);
      addSplit(byModel, model, [...split, tokens, c]);
    }
    const sum = Object.values(models).reduce((a, [t]) => a + t, 0);
    rows.push({ date: dateOf(at), ...kinds, total: sum, cost, models, agents: [...agents].sort(), byAgent, byModel });
  }
  const sessions = [];
  for (let i = 0; i < 64; i += 1) {
    const [agent, model] = mix[Math.floor(rnd() * mix.length)];
    const total = Math.round(scale * rnd() * 0.6);
    sessions.push({
      id: `demo-${seed}-${i}`,
      project: `/home/demo/work/${FOLDERS[Math.floor(rnd() * FOLDERS.length)]}`,
      agents: [agent],
      input: Math.round(total * 0.01),
      output: Math.round(total * 0.02),
      cacheWrite: Math.round(total * 0.05),
      cacheRead: Math.round(total * 0.92),
      total,
      cost: (total / 1e6) * (mix.find((m) => m[1] === model)[3]),
      models: [model],
      last: new Date(today - rnd() * days * DAY + 9 * 3_600_000).toISOString(),
    });
  }
  sessions.sort((a, b) => b.last.localeCompare(a.last));
  const unpriced = mix.filter((m) => m[3] === 0).map((m) => m[1]);
  return { days: rows, sessions, sessionCount: sessions.length, totals: null, unpriced, skipped: [], placeholder };
}

const OUTDATED = 'outdated ccusage: models may show as placeholder';

// The hosts as the worker lists them after a Refresh and a Check, five with every status.
export function demoState(now = Date.UTC(2026, 11, 11, 10, 30)) {
  const today = now - (now % DAY);
  const reports = {
    'local:local': report('pc-1', { days: 400, scale: 9e7, seed: 7, today }),
    'environment:demo-pc-2': report('pc-2', { days: 120, scale: 4e7, seed: 11, today, placeholder: true }),
    'environment:demo-pc-3': report('pc-3', { days: 90, scale: 2e7, seed: 5, today }),
    'environment:demo-pc-6': report('pc-3', { days: 60, scale: 1e7, seed: 3, today }),
  };
  const host = (key, id, name, kind, extra) => ({
    key, id, name, kind, also: [], state: 'ok', step: '', code: 'ok', fix: '', message: '', note: '', installable: false,
    skipped: [], startedAt: null, refreshedAt: now - 4_000, blocked: '', update: '', ...extra,
  });
  const hosts = [
    host('local:local', 'local', 'pc-1', 'local', { version: '20.1.3', status: 'current', outdated: '' }),
    host('environment:demo-pc-2', 'demo-pc-2', 'pc-2', 'environment', { version: '20.0.49', status: 'outdated', outdated: OUTDATED }),
    host('environment:demo-pc-3', 'demo-pc-3', 'pc-3', 'environment', { version: '20.0.30', status: 'outdated', outdated: OUTDATED }),
    host('environment:demo-pc-4', 'demo-pc-4', 'pc-4', 'environment', {
      state: 'error', code: 'missing', message: 'ccusage not installed on pc-4', installable: true, version: '', status: 'missing', outdated: '',
    }),
    host('environment:demo-pc-5', 'demo-pc-5', 'pc-5', 'environment', {
      state: 'error', code: 'timeout', blocked: 'did not answer at the last Refresh', message: 'pc-5 did not answer in time (60 s)', version: '', status: 'unreachable', outdated: '',
    }),
    host('environment:demo-pc-6', 'demo-pc-6', 'pc-6', 'environment', { version: '20.0.49', status: 'outdated', outdated: OUTDATED }),
  ];
  const configOf = (stored, detected) => {
    const config = validate(stored);
    return { config, detected, model: { options: OPTIONS, harnesses: HARNESSES, fixed: FIXED, notApplicable: NOT_APPLICABLE, schemaVersion: SCHEMA_VERSION, baseVersion: BASE_VERSION },
      preview: commandPreview(config, { offline: false }), version: LATEST };
  };
  const configs = {
    'local:local': { host: 'local:local', ...configOf({
      skip: ['antigravity'], options: { timezone: 'Europe/Berlin', order: 'desc' }, dirs: { omp: '~/.omp/agent', codex: '/data/demo/codex' },
    }, { ccusage: '/home/demo/.local/bin/ccusage', folders: ['/home/demo/work/paper-kite'] }) },
    'environment:demo-pc-2': { host: 'environment:demo-pc-2', ...configOf({ folder: '/srv/demo/harbor-lamp' }, { ccusage: 'ccusage', folders: ['/srv/demo/harbor-lamp'] }) },
    'environment:demo-pc-3': { host: 'environment:demo-pc-3', ...configOf({}, { ccusage: 'ccusage', folders: ['/srv/demo/quiet-fern'] }) },
    'environment:demo-pc-4': { host: 'environment:demo-pc-4', ...configOf({}, { ccusage: 'ccusage', folders: [] }) },
  };
  // What the cache would hold for each demo host: the size is that of the real encoder over the invented report.
  const caches = Object.fromEntries(Object.entries(reports).map(([key, rep]) => {
    const record = fromFull(rep, { host: key, config: EMPTY, offline: false, version: '20.1.3', now: now - 4_000 });
    return [key, { bytes: encode(record).z.length, days: record.days.length, sessions: record.sessions.length, first: record.days[0].date, through: record.meta.through }];
  }));
  return { now, latest: { version: LATEST, at: now - 120_000 }, hosts, reports, configs, caches, command: installText({ ccusage: '' }, LATEST), outdatedNote: OUTDATED };
}
