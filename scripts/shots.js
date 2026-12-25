// Renders the built page with a stand-in for Orca's panel bridge and saves PNGs with a headless
// Chrome. `node scripts/shots.js` draws the invented demo data (scripts/demo.js) into images/;
// --out <dir> writes elsewhere. Each shot is a theme, a window size and a list of steps (clicks,
// typing) the page runs after it loads. Nothing real is read: the stand-in answers from the demo
// data, and the page file is written to a temporary folder and deleted.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { page } from './build.js';
import { demoState } from './demo.js';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

export function findChrome() {
  if (process.env.CHROME) return process.env.CHROME;
  const base = join(homedir(), '.cache', 'ms-playwright');
  for (const dir of existsSync(base) ? readdirSync(base).sort().reverse() : []) {
    if (!dir.startsWith('chromium_headless_shell-')) continue;
    for (const sub of readdirSync(join(base, dir))) {
      const bin = join(base, dir, sub, 'chrome-headless-shell');
      if (existsSync(bin)) return bin;
    }
  }
  throw new Error('no headless Chrome found; set CHROME');
}

// Runs in the page, never here. data: the demo state; shot: what this image shows.
function standIn(data, shot) {
  if (data.now) Date.now = () => data.now;
  document.documentElement.className = shot.theme;
  const settings = {
    offline: false, keepLatest: true, metric: 'cost', by: 'machine', modelNames: 'merged',
    legend: { machine: null, harness: null, model: null },
    ranges: { daily: '30d', weekly: '120d', monthly: 'all', sessions: 'all' }, hosts: null, ...shot.settings,
  };
  let latest = shot.checked ? data.latest : null;
  let consent = shot.consent ?? { decided: [], allowed: [] };
  const compare = (a, b) => {
    const x = a.split('.').map(Number);
    const y = b.split('.').map(Number);
    for (let i = 0; i < 3; i += 1) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
    return 0;
  };
  const known = data.hosts.map(({ key, id, name, kind }) => ({ key, id, name, kind }));
  // shot.cache draws what the cache says on each row: first (nothing cached), incremental, rebuilt (an
  // automatic full load), failed (a host that did not answer keeps its old cache), refused (an answer
  // that failed its checks), or loading (a Refresh that is still running).
  const day = (n) => new Date(data.now - n * 86_400_000).toISOString().slice(0, 10);
  const cacheOf = (host) => {
    const kind = shot.cache;
    const held = data.caches[host.key];
    if (!kind || !held || host.state === 'error' && kind !== 'failed') return null;
    const base = { mode: 'incremental', through: day(0), fetchedAt: data.now - 4_000, ccusage: host.version || '20.1.3', days: held.days, refreshed: 4, approx: 0, kept: false, stale: false, warn: '', text: `Refreshed 4 days since ${day(5)}; older days come from the cache` };
    if (kind === 'first') return { ...base, mode: 'full', refreshed: held.days, text: 'First load: ccusage was asked for everything' };
    if (kind === 'rebuilt' && host.key === 'local:local') return { ...base, mode: 'full', refreshed: held.days, ccusage: '20.1.3', text: 'Cache rebuilt: ccusage was updated' };
    if (kind === 'rebuilt' && host.key === 'environment:demo-pc-2') return { ...base, mode: 'full', refreshed: held.days, text: 'Cache rebuilt: its Config or Offline changed' };
    if (kind === 'rebuilt' && host.key === 'environment:demo-pc-3') return { ...base, mode: 'full', refreshed: held.days, text: 'Cache rebuilt: the cache could not be read' };
    if (kind === 'failed' && host.key === 'environment:demo-pc-3') return { ...base, mode: 'stale', stale: true, kept: true, refreshed: 0, through: day(1), fetchedAt: data.now - 3_600_000 * 20, text: 'Showing the cache from 2026-12-10 14:30; it was not changed.' };
    if (kind === 'refused' && host.key === 'environment:demo-pc-6') return { ...base, mode: 'kept', kept: true, refreshed: 0, fetchedAt: data.now - 3_600_000 * 20, text: 'The new days were not used (day 2020-01-01 is before the requested start 2026-12-07); showing the cache from 2026-12-10 14:30. Press Reload all history to read everything again.' };
    return base;
  };
  const lines = (extra = {}) => data.hosts.map((host) => {
    const status = !latest ? '' : host.status === 'missing' || host.status === 'unreachable' ? host.status
      : compare(host.version, latest.version) < 0 ? 'outdated' : 'current';
    const outdated = latest && status === 'outdated' ? data.outdatedNote : data.reports[host.key]?.placeholder ? data.outdatedNote : '';
    const failed = shot.cache === 'failed' && host.key === 'environment:demo-pc-3';
    const merged = { ...host, status, outdated, parts: data.reports[host.key] ? 1 : 0, ...(failed ? { state: 'error', code: 'timeout', message: 'ccusage was still running on pc-3 after 30 min, the longest a load may take, so it was stopped' } : {}), ...extra[host.key] };
    return { ...merged, cache: cacheOf(merged) };
  });
  let job = { job: 1, kind: 'load', running: false };
  const view = (kind, hosts, running) => ({ job: job.job, kind, running, timeoutMs: kind === 'check' ? 60000 : kind === 'load' ? 1800000 : 600000,
    startedAt: Date.now() - 6000, finishedAt: running ? null : Date.now() - 1000, latest, known, warning: '', hosts });
  const batch = () => {
    const at = Date.now();
    const line = (key, extra) => ({ ...data.hosts.find((h) => h.key === key), parts: 0, startedAt: at - 6000, note: '', ...extra });
    return [
      line('environment:demo-pc-2', { state: 'ok', code: 'ok', message: 'ccusage 20.1.3 installed on pc-2: npm prefix /opt/demo/npm is writable, installed with npm install -g; ccusage --version says: ccusage 20.1.3' }),
      line('environment:demo-pc-3', { state: 'running', code: '', message: '' }),
      line('environment:demo-pc-6', { state: 'error', code: 'failed', message: 'npm install failed on pc-6 (npm prefix /usr is not writable, so it tried ~/.local): code E404 \u00b7 404 Not Found - demo' }),
    ];
  };
  const confirmFor = (kind, keys) => {
    const asked = keys === 'all' ? data.hosts.map((h) => h.key) : keys;
    const picked = asked.map((key) => data.hosts.find((h) => h.key === key));
    const items = picked.filter((h) => !h.blocked).map((h) => ({ key: h.key, name: h.name, command: data.command }));
    return { ok: true, token: 'demo', kind, items, skipped: picked.filter((h) => h.blocked).map((h) => ({ key: h.key, name: h.name, reason: h.blocked })),
      title: `${kind === 'install' ? 'Install' : 'Update'} ccusage ${data.latest.version} on ${items.length === 1 ? items[0].name : `${items.length} hosts`}?`,
      detail: `Runs the command below on each host listed, each on its own with a limit of 10 min, then ccusage --version. Which npm command runs is decided on the host. npm downloads the package from the npm registry. ${data.latest.version} is the version npm reported at the last Check for updates.` };
  };
  const calls = (window.calls = []);
  window.orca = { plugin: { request: async (name, input) => {
    calls.push([name, input]);
    if (name === 'settings.get') return { ...settings, latest, consent, running: false, loadLimitMs: 1800000 };
    if (name === 'settings.set') {
      const { legend, ranges, ...rest } = input;
      Object.assign(settings, rest, { legend: { ...settings.legend, ...legend }, ranges: { ...settings.ranges, ...ranges } });
      return { ok: true, settings: { ...settings } };
    }
    if (name === 'consent.get') {
      if (!latest || !(shot.consentNeeded || input.all)) return { ok: true, needed: false };
      const items = data.hosts.filter((h) => h.status !== 'unreachable' && h.status !== 'missing').map((h) => ({
        key: h.key, name: h.name, allowed: true, command: data.command }));
      return { ok: true, needed: true, token: 'c1', version: latest.version, items, everyHours: 6 };
    }
    if (name === 'consent.save') {
      consent = { decided: input.allowed, allowed: input.allowed };
      shot.consentNeeded = false;
      return { ok: true, consent };
    }
    if (name === 'refresh') {
      job = { job: 1, kind: 'load' };
      if (shot.cache === 'loading') {
        const at = Date.now();
        return view('load', lines({ 'local:local': {}, 'environment:demo-pc-2': { state: 'running', startedAt: at - 9_000, parts: 0 }, 'environment:demo-pc-3': { state: 'running', startedAt: at - 41_000, parts: 0 }, 'environment:demo-pc-6': { state: 'waiting', parts: 0 } }), true);
      }
      return view('load', lines(), false);
    }
    if (name === 'cache.info') {
      return { hosts: data.hosts.filter((h) => data.caches[h.key] && h.state === 'ok').map((h) => ({ host: h.key, name: h.name, state: 'ok', ...data.caches[h.key], fetchedAt: data.now - 4_000, fullAt: data.now - 9 * 86_400_000, ccusage: h.version || '20.1.3', approx: h.key === 'local:local' ? 2 : 0 })), rules: { overlapDays: 3, fullMaxAgeDays: 30, maxDays: 1830, maxSessions: 20000 } };
    }
    if (name === 'cache.clear') return { ok: true, cleared: [] };
    if (name === 'check') {
      latest = data.latest;
      job = { job: 2, kind: 'check', done: false };
      setTimeout(() => { job.done = true; }, shot.checkMs ?? 500);
      return view('check', lines(Object.fromEntries(data.hosts.map((h) => [h.key, { state: 'running', startedAt: Date.now() - 1000 }]))), true);
    }
    if (name === 'status') {
      if (shot.cache === 'loading') return view('load', lines({ 'environment:demo-pc-2': { state: 'running', startedAt: Date.now() - 9_000, parts: 0 }, 'environment:demo-pc-3': { state: 'running', startedAt: Date.now() - 41_000, parts: 0 }, 'environment:demo-pc-6': { state: 'waiting', parts: 0 } }), true);
      if (job.kind === 'check') return view('check', job.done ? lines() : lines(Object.fromEntries(data.hosts.map((h) => [h.key, { state: 'running', startedAt: Date.now() - 1000 }]))), !job.done);
      if (job.kind === 'update') return view('update', batch(), true);
      return view('load', lines(), false);
    }
    if (name === 'take') {
      const report = data.reports[input.host];
      // shot.approx: two sessions of this machine ran across the start of the last Refresh's days.
      const marked = shot.approx && (shot.approx === 'every-host' || input.host === 'local:local')
        ? { ...report, sessions: report.sessions.map((row, i) => (i === (shot.approx === 'every-host' ? 0 : 1) || i === (shot.approx === 'every-host' ? 2 : 4) ? { ...row, approx: true } : row)) } : report;
      return { part: 0, parts: 1, text: JSON.stringify(marked) };
    }
    if (name === 'cancel') return view(job.kind, [], false);
    if (name === 'preview') return confirmFor(input.kind, input.hosts);
    if (name === 'run') { job = { job: 3, kind: 'update' }; return view('update', batch(), true); }
    if (name === 'config.get') {
      const stored = data.configs[input.host];
      return stored ?? data.configs['environment:demo-pc-3'];
    }
    if (name === 'config.preview' && shot.previewUrl) {
      // The tests answer this with the real worker, so the preview on the page is the real one.
      return (await fetch(shot.previewUrl, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: JSON.stringify(input) })).json();
    }
    if (name === 'config.preview') return { ok: true, errors: {}, config: input.config, preview: data.configs[input.host]?.preview ?? data.configs['environment:demo-pc-3'].preview };
    if (name === 'config.save') return { ok: true, saved: [] };
    return null;
  } } };
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const all = (selector) => [...document.querySelectorAll(selector)];
  const button = (text) => all('button').find((b) => b.textContent.trim().startsWith(text));
  const rowOf = (selector, name) => all(selector).find((li) => li.querySelector('.name')?.textContent === name);
  window.addEventListener('load', async () => {
    await wait(30);
    for (const step of shot.steps ?? []) {
      if (step.btn) button(step.btn).click();
      else if (step.click) document.querySelector(step.click).click();
      else if (step.item) {
        const name = all('.legend .name').find((b) => b.textContent.trim().startsWith(step.item));
        name.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: Boolean(step.ctrl) }));
      } else if (step.hostbox) document.querySelector(`.hf-list input[aria-label="${step.hostbox}"]`).click();
      else if (step.tick) rowOf('.servers .host', step.tick).querySelector('input').click();
      else if (step.tickrow) document.querySelector(`.versions tr[data-host="${step.tickrow}"] input`).click();
      else if (step.type) {
        const [selector, value] = step.type;
        const el = document.querySelector(selector);
        el.value = value;
        el.dispatchEvent(new Event(step.event ?? 'input', { bubbles: true }));
      } else if (step.tab) all('.tabs button').find((b) => b.textContent === step.tab).click();
      else if (step.hover != null) {
        const columns = document.querySelectorAll('.bars .col');
        columns[Math.min(step.hover, columns.length - 1)].dispatchEvent(new MouseEvent('mouseenter'));
      } else if (step.focus) document.querySelector(step.focus).focus();
      else if (step.run) new Function(step.run)();
      await wait(step.wait ?? 80);
    }
  });
}

export const stubScript = (data, shot) => `<script>(${standIn.toString()})(${JSON.stringify(data).replace(/</g, '\\u003c')}, ${JSON.stringify(shot).replace(/</g, '\\u003c')});</script>`;

function render(chrome, html, out, [width, height]) {
  const dir = mkdtempSync(join(tmpdir(), 'ccusage-watch-shot-'));
  try {
    const file = join(dir, 'page.html');
    writeFileSync(file, html);
    execFileSync(chrome, [
      // No sandbox: this machine blocks the user namespaces it needs, and the page is our own file.
      '--headless', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--force-device-scale-factor=1',
      `--window-size=${width},${height}`, '--virtual-time-budget=9000', `--screenshot=${out}`, `file://${file}`,
    ], { stdio: 'ignore', timeout: 90_000 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const REFRESH = [{ btn: 'Refresh', wait: 400 }];
const CHECK = [{ btn: 'Updates', wait: 200 }, { btn: 'Check for updates', wait: 1500 }];
const MODEL = { settings: { by: 'model' } };

// Each entry is drawn in both themes: name, size, settings, whether the Check was done, and steps.
export const SHOTS = [
  { name: 'chart-legend', size: [1280, 1500], checked: true, settings: { by: 'model' },
    steps: [...REFRESH, { item: 'claude-sonnet-4-5' }, { item: 'gpt-5-codex', ctrl: true }, { item: 'gemini-2.5-flash', ctrl: true }, { hover: 14 }] },
  { name: 'hosts-select', size: [1280, 900], checked: true,
    steps: [...REFRESH, { click: '.hf-trigger' }, { hostbox: 'pc-3' }, { hostbox: 'pc-5' }, { type: ['.hf-search', 'pc-'] }] },
  { name: 'range', size: [1280, 900], checked: true, steps: [...REFRESH, { click: '.rangepick .btn' },
    { type: ['.rp-custom input[aria-label="From date"]', '2026-11-01'], event: 'change' }, { type: ['.rp-custom input[aria-label="To date"]', '2026-11-30'], event: 'change' }] },
  { name: 'updates-check', size: [1280, 1000], consentNeeded: false, steps: [...REFRESH, ...CHECK] },
  { name: 'updates-confirm', size: [1280, 1000], steps: [...REFRESH, ...CHECK, { btn: 'Update all outdated', wait: 300 }] },
  { name: 'updates-running', size: [1280, 1000], steps: [...REFRESH, ...CHECK, { btn: 'Update all outdated', wait: 300 }, { btn: 'Confirm', wait: 500 }] },
  { name: 'outdated-note', size: [1280, 1500], checked: true, settings: { by: 'model' }, steps: [...REFRESH, { click: '.hf-trigger' }, { hostbox: 'pc-1' }, { hostbox: 'pc-3' }, { click: '.top h1' }, { hover: 20 }] },
  { name: 'consent', size: [1280, 900], checked: true, consentNeeded: true, steps: [...REFRESH, { wait: 300 }] },
  { name: 'config', size: [1280, 1500], checked: true, steps: [...REFRESH, { tick: 'pc-1' }, { btn: 'Config', wait: 500 }] },
  { name: 'harnesses', size: [1280, 1500], checked: true, steps: [...REFRESH, { tick: 'pc-2' }, { btn: 'Config', wait: 500 }] },
  { name: 'harnesses-unsupported', size: [1280, 1500], checked: true, steps: [...REFRESH, { tick: 'pc-3' }, { btn: 'Config', wait: 500 }] },
  { name: 'models-merged', size: [1280, 1500], checked: true, ...MODEL, steps: [...REFRESH, { tab: 'Weekly' }, { hover: 9 }] },
  { name: 'cache-menu', size: [1280, 900], cache: 'incremental', steps: [...REFRESH, { click: '.split .caret', wait: 200 }] },
  { name: 'cache-failed', size: [1280, 900], cache: 'failed', steps: REFRESH },
  { name: 'cache-config', size: [1280, 1100], cache: 'incremental', steps: [...REFRESH, { btn: 'Config', wait: 400 }] },
  { name: 'models-raw', size: [1280, 1500], checked: true, settings: { by: 'model', modelNames: 'raw' }, steps: [...REFRESH, { tab: 'Weekly' }, { hover: 9 }] },
].map((shot) => ({ cache: 'incremental', ...shot }));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const given = process.argv.indexOf('--out');
  const outDir = given > 0 ? process.argv[given + 1] : join(ROOT, 'images');
  const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : null;
  mkdirSync(outDir, { recursive: true });
  const chrome = findChrome();
  const data = demoState();
  const base = page();
  for (const shot of SHOTS.filter((s) => !only || s.name === only)) {
    for (const theme of ['light', 'dark']) {
      const html = base.replace('<head>', `<head>\n${stubScript(data, { ...shot, theme })}`);
      const out = join(outDir, `${shot.name}-${theme}.png`);
      render(chrome, html, out, shot.size);
      console.log(out);
    }
  }
}
