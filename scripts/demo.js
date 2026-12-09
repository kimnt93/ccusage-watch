// Invented data for the README images and the page tests. Every host, folder, number and session
// here is made up; nothing on this computer is read.
import { AGENT_ENV, CCUSAGE_VERSION, validate, wrapperText } from '../lib/config.js';
import { updateCommand } from '../lib/scripts.js';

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
  'this machine': [
    ['claude', 'claude-sonnet-4-5', 0.55, 0.9],
    ['claude', 'claude-haiku-4-5', 0.15, 0.25],
    ['codex', 'gpt-5-codex', 0.2, 0.6],
    ['pi', '[pi] claude-opus-4-1', 0.1, 3.1],
  ],
  'build-box': [
    ['opencode', 'qwen3-coder', 0.5, 0.15],
    ['opencode', 'kite-preview', 0.2, 0],
    ['claude', 'claude-sonnet-4-5', 0.3, 0.9],
  ],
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
    for (const [agent, model, share, price] of mix) {
      if (rnd() < 0.2) continue;
      const tokens = Math.round(total * share * (0.6 + rnd() * 0.8));
      const c = (tokens / 1e6) * price;
      models[model] = [tokens, c];
      agents.add(agent);
      cost += c;
      kinds.input += Math.round(tokens * 0.01);
      kinds.output += Math.round(tokens * 0.02);
      kinds.cacheWrite += Math.round(tokens * 0.05);
      kinds.cacheRead += tokens - Math.round(tokens * 0.01) - Math.round(tokens * 0.02) - Math.round(tokens * 0.05);
    }
    const sum = Object.values(models).reduce((a, [t]) => a + t, 0);
    rows.push({ date: dateOf(at), ...kinds, total: sum, cost, models, agents: [...agents].sort() });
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
  const local = report('this machine', { days: 150, scale: 9e7, seed: 7, today });
  local.skipped = [{ agent: 'Antigravity', reason: 'database locked' }];
  const remote = report('build-box', { days: 60, scale: 3e7, seed: 11, today });
  const hosts = [
    { id: 'local', name: 'this machine', kind: 'local', state: 'ok', message: '', skipped: local.skipped, refreshedAt: now - 4_000 },
    { id: 'demo-build-box', name: 'build-box', kind: 'environment', state: 'ok', message: '', skipped: [], refreshedAt: now - 2_000 },
    { id: 'ssh-demo-lab', name: 'lab-laptop', kind: 'ssh', state: 'error', message: 'lab-laptop is not connected', skipped: [], refreshedAt: now - 9_000 },
  ];
  const config = (stored, detected) => ({
    config: validate(stored), detected, agents: Object.keys(AGENT_ENV),
    envNames: Object.values(AGENT_ENV).sort(), version: CCUSAGE_VERSION,
  });
  const configs = {
    local: { host: 'local', ...config({ tz: 'Europe/Lisbon', skip: ['antigravity'] }, { ccusage: '/home/demo/.local/bin/ccusage', folders: ['/home/demo/work/paper-kite'], tz: 'Europe/Lisbon' }) },
    'demo-build-box': { host: 'demo-build-box', ...config({
      folder: '/srv/demo/harbor-lamp', tz: 'Asia/Ho_Chi_Minh',
      env: { ANTIGRAVITY_DATA_DIR: '$HOME/.gemini/antigravity-cli', PI_AGENT_DIR: '$HOME/.pi/agent,$HOME/.omp/agent' },
    }, { ccusage: 'ccusage', folders: ['/srv/demo/harbor-lamp', '/srv/demo/quiet-fern'], tz: '' }) },
  };
  const previews = Object.fromEntries(['local', 'demo-build-box'].map((id) => {
    const name = hosts.find((h) => h.id === id).name;
    return [id, {
      update: { ok: true, token: 'demo', title: `Install ccusage ${CCUSAGE_VERSION} on ${name}?`, detail: 'Runs this on that host, then ccusage --version. npm downloads the package from the npm registry.', command: updateCommand() },
      setup: { ok: true, token: 'demo', title: `Write the ccusage wrapper on ${name}?`, detail: 'Writes ~/.local/bin/ccusage with exactly the text below, then runs it with --version. An existing file there that ccusage-watch did not write is left alone.', command: wrapperText(configs[id].config) },
    }];
  }));
  return { now, hosts, reports: { local, 'demo-build-box': remote }, configs, previews };
}
