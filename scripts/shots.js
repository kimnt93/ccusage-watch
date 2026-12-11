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
  const lines = (extra = {}) => data.hosts.map((host) => {
    const status = !latest ? '' : host.status === 'missing' || host.status === 'unreachable' ? host.status
      : compare(host.version, latest.version) < 0 ? 'outdated' : 'current';
    const outdated = latest && status === 'outdated' ? data.outdatedNote : data.reports[host.key]?.placeholder ? data.outdatedNote : '';
    return { ...host, status, outdated, parts: data.reports[host.key] ? 1 : 0, ...extra[host.key] };
  });
  let job = { job: 1, kind: 'load', running: false };
  const view = (kind, hosts, running) => ({ job: job.job, kind, running, timeoutMs: kind === 'check' ? 60000 : kind === 'load' ? 180000 : 600000,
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
    if (name === 'settings.get') return { ...settings, latest, consent };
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
    if (name === 'refresh') { job = { job: 1, kind: 'load' }; return view('load', lines(), false); }
    if (name === 'check') {
      latest = data.latest;
      job = { job: 2, kind: 'check', done: false };
      setTimeout(() => { job.done = true; }, shot.checkMs ?? 500);
      return view('check', lines(Object.fromEntries(data.hosts.map((h) => [h.key, { state: 'running', startedAt: Date.now() - 1000 }]))), true);
    }
    if (name === 'status') {
      if (job.kind === 'check') return view('check', job.done ? lines() : lines(Object.fromEntries(data.hosts.map((h) => [h.key, { state: 'running', startedAt: Date.now() - 1000 }]))), !job.done);
      if (job.kind === 'update') return view('update', batch(), true);
      return view('load', lines(), false);
    }
    if (name === 'take') return { part: 0, parts: 1, text: JSON.stringify(data.reports[input.host]) };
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
  { name: 'hosts-select', size: [1280, 760], checked: true,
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
  { name: 'models-raw', size: [1280, 1500], checked: true, settings: { by: 'model', modelNames: 'raw' }, steps: [...REFRESH, { tab: 'Weekly' }, { hover: 9 }] },
];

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
