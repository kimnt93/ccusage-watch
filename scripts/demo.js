// Invented data for the README images and the page tests. Every host, folder, number and session
// here is made up; nothing on this computer is read.
import { AGENT_ENV, CCUSAGE_VERSION, validate } from '../lib/config.js';
import { installText } from '../lib/scripts.js';

const DAY = 86_400_000;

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

// agent, model, share of tokens, price per million tokens
const MIX = {
  'studio-mac': [
    ['claude', 'claude-sonnet-4-5', 0.55, 0.9],
    ['claude', 'claude-haiku-4-5', 0.15, 0.25],
    ['codex', 'gpt-5-codex', 0.2, 0.6],
    ['pi', '[pi] claude-opus-4-1', 0.1, 3.1],
    ['codex', 'gpt-5-mini', 0.06, 0.2],
    ['gemini', 'gemini-2.5-pro', 0.05, 1.2],
  ],
  'build-box': [
    ['opencode', 'qwen3-coder', 0.5, 0.15],
    ['opencode', 'kite-preview', 0.2, 0],
    ['claude', 'claude-sonnet-4-5', 0.3, 0.9],
    ['opencode', 'glm-4.6', 0.1, 0.3],
  ],
};

// [input, output, cacheWrite, cacheRead, total, cost], the shape report.js gives per agent and model.
const addSplit = (into, name, values) => {
  into[name] = (into[name] ?? [0, 0, 0, 0, 0, 0]).map((v, i) => v + values[i]);
};

const FOLDERS = ['paper-kite', 'tide-table', 'moss-garden', 'lantern-api', 'quiet-forms', 'orbit-notes'];

function report(name, { days, scale, seed, today }) {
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
    const share = { input: 0.01, output: 0.02, cacheWrite: 0.05 };
    sessions.push({
      id: `demo-${seed}-${i}`,
      project: `/home/demo/work/${FOLDERS[Math.floor(rnd() * FOLDERS.length)]}`,
      agents: [agent],
      input: Math.round(total * share.input),
      output: Math.round(total * share.output),
      cacheWrite: Math.round(total * share.cacheWrite),
      cacheRead: Math.round(total * 0.92),
      total,
      cost: (total / 1e6) * (mix.find((m) => m[1] === model)[3]),
      models: [model],
      last: new Date(today - rnd() * days * DAY + 9 * 3_600_000).toISOString(),
    });
  }
  sessions.sort((a, b) => b.last.localeCompare(a.last));
  const unpriced = mix.filter((m) => m[3] === 0).map((m) => m[1]);
  return { days: rows, sessions, sessionCount: sessions.length, totals: null, unpriced, skipped: [] };
}

// What the worker's status and take answers would be after a refresh of every host.
export function demoState(now = Date.UTC(2026, 10, 28, 10, 30)) {
  const today = now - (now % DAY);
  const local = report('studio-mac', { days: 150, scale: 9e7, seed: 7, today });
  local.skipped = [{ agent: 'Antigravity', reason: 'database locked' }];
  const remote = report('build-box', { days: 60, scale: 3e7, seed: 11, today });
  const hosts = [
    { key: 'local:local', id: 'local', name: 'studio-mac', kind: 'local', state: 'ok', message: '', skipped: local.skipped, refreshedAt: now - 4_000 },
    { key: 'environment:demo-build-box', id: 'demo-build-box', name: 'build-box', kind: 'environment', state: 'ok', message: '', skipped: [], refreshedAt: now - 2_000 },
    { key: 'environment:demo-lab', id: 'demo-lab', name: 'lab-server', kind: 'environment', state: 'error', code: 'timeout', blocked: 'did not answer at the last Refresh', message: 'lab-server did not answer in time (180 s)', skipped: [], refreshedAt: now - 9_000 },
  ];
  // Shown only in the Install images: a paired server with npm and node but no ccusage.
  const missing = { key: 'environment:demo-spare-box', id: 'demo-spare-box', name: 'spare-box', kind: 'environment', state: 'error', code: 'missing', message: 'ccusage not installed on spare-box', installable: true, skipped: [], refreshedAt: now - 3_000 };
  // Shown only in the several-servers images: a paired server with no project to start a terminal in.
  const cold = { key: 'environment:demo-cold-box', id: 'demo-cold-box', name: 'cold-box', kind: 'environment', state: 'error', code: 'no_project', blocked: 'no project folder to start a terminal in', message: 'no project on cold-box to start a terminal in', skipped: [], refreshedAt: now - 5_000 };
  const config = (stored, detected) => ({
    config: validate(stored), detected, agents: Object.keys(AGENT_ENV),
    version: CCUSAGE_VERSION,
  });
  const configs = {
    'local:local': { host: 'local:local', ...config({ skip: ['antigravity'] }, { ccusage: '/home/demo/.local/bin/ccusage', folders: ['/home/demo/work/paper-kite'] }) },
    'environment:demo-build-box': { host: 'environment:demo-build-box', ...config({ folder: '/srv/demo/harbor-lamp' }, { ccusage: 'ccusage', folders: ['/srv/demo/harbor-lamp', '/srv/demo/quiet-fern'] }) },
  };
  // The confirmation text is made by the worker; this is its shape, for a host with an empty Config.
  const command = installText({ ccusage: '' });
  return { now, hosts, missing, cold, command, reports: { 'local:local': local, 'environment:demo-build-box': remote }, configs };
}
