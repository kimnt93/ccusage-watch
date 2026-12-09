// Renders the built page with a stand-in for Orca's panel bridge and saves PNGs with a headless
// Chrome. `node scripts/shots.js` draws the invented demo data into images/. With --real it runs
// ccusage on every host first and saves to screenshots/, which git ignores: those images show real
// data and are for the owner only. --design draws the demo data in every view and state into
// screenshots/design/ for review. The page file is written to a temporary folder and deleted.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { page } from './build.js';
import { demoState } from './demo.js';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

function findChrome() {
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

async function realState() {
  const { createService } = await import('../lib/service.js');
  const service = createService();
  service.refresh({ host: 'all' });
  while (service.running()) await sleep(1_000);
  const status = service.status();
  const reports = {};
  for (const host of status.hosts) {
    if (host.state !== 'ok') continue;
    let text = '';
    for (let part = 0; part < host.parts; part += 1) {
      text += service.take({ job: status.job, host: host.id, part }).text;
    }
    reports[host.id] = JSON.parse(text);
  }
  service.close();
  return { now: null, hosts: status.hosts, reports };
}

// The stand-in answers refresh, status and take the way the worker does after a finished refresh.
function stub(state, shot) {
  const data = JSON.stringify({ state, shot }).replace(/</g, '\\u003c');
  return `<script>
(() => {
  const { state, shot } = ${data};
  if (state.now) { const at = state.now; Date.now = () => at; }
  document.documentElement.className = shot.theme;
  const ERRORS = { local: 'this machine did not answer in time (600 s)', 'demo-build-box': 'ccusage not installed on build-box', 'ssh-demo-lab': 'lab-laptop is not connected' };
  const hosts = state.hosts.map((h) => {
    if (shot.mode === 'loading') return { ...h, state: 'running', message: '', skipped: [], parts: 0, refreshedAt: null };
    if (shot.mode === 'error') return { ...h, state: 'error', message: ERRORS[h.id] ?? h.message, skipped: [], parts: 0 };
    return { ...h, parts: state.reports[h.id] ? 1 : 0 };
  });
  const running = shot.mode === 'loading';
  const status = { job: 1, running, startedAt: Date.now() - 5000, finishedAt: running ? null : Date.now() - 1000,
    known: hosts.map(({ id, name, kind }) => ({ id, name, kind })), warning: '', hosts };
  window.orca = { plugin: { request: async (name, input) => {
    if (name === 'refresh' || name === 'status') return status;
    if (name === 'take') return { part: 0, parts: 1, text: JSON.stringify(state.reports[input.host]) };
    return null;
  } } };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const pick = (label, value) => {
    const select = [...document.querySelectorAll('label.field')].find((l) => l.textContent.startsWith(label))?.querySelector('select');
    if (!select || value == null) return;
    select.value = value;
    select.dispatchEvent(new Event('change'));
  };
  window.addEventListener('load', async () => {
    if (!shot.refresh) return;
    await wait(20);
    document.querySelector('.btn.primary').click();
    await wait(200);
    pick('Host', shot.host);
    pick('Range', shot.range);
    if (shot.view) [...document.querySelectorAll('.tabs button')].find((b) => b.textContent === shot.view)?.click();
    if (shot.mode === 'picker') {
      const select = document.querySelector('label.field select');
      select.size = select.options.length;
      select.style.height = 'auto';
      select.style.overflow = 'hidden';
      select.focus();
    }
    for (const column of shot.sort ?? []) {
      [...document.querySelectorAll('th .sort')].find((b) => b.textContent.startsWith(column))?.click();
    }
  });
})();
</script>
`;
}

function render(chrome, html, out, [width, height]) {
  const dir = mkdtempSync(join(tmpdir(), 'ccusage-watch-shot-'));
  try {
    const file = join(dir, 'page.html');
    writeFileSync(file, html);
    execFileSync(chrome, [
      // No sandbox: this machine blocks the user namespaces it needs, and the page is our own file.
      '--headless', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--force-device-scale-factor=1',
      `--window-size=${width},${height}`, '--virtual-time-budget=4000', `--screenshot=${out}`, `file://${file}`,
    ], { stdio: 'ignore', timeout: 60_000 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const DEMO_SHOTS = [
  { name: 'cover', size: [1600, 1000], theme: 'dark', refresh: true, host: 'all', range: '365d', view: 'Weekly' },
  { name: 'overview', size: [1280, 800], theme: 'dark', refresh: true, host: 'all', range: '30d', view: 'Daily' },
  { name: 'sessions', size: [1280, 800], theme: 'dark', refresh: true, host: 'local', range: 'all', view: 'Sessions', sort: ['Cost'] },
  { name: 'light', size: [1280, 800], theme: 'light', refresh: true, host: 'all', range: 'all', view: 'Monthly' },
  { name: 'sidebar', size: [380, 900], theme: 'dark', refresh: true, host: 'all', range: '30d', view: 'Daily' },
];

// For the owner's design review: every view, the button's states, the host picker, both themes.
function designShots() {
  const shots = [];
  for (const theme of ['light', 'dark']) {
    for (const view of ['Daily', 'Weekly', 'Monthly', 'Sessions']) {
      const range = view === 'Daily' ? '30d' : view === 'Weekly' ? '365d' : 'all';
      shots.push({ name: `${theme}-${view.toLowerCase()}-wide`, size: [1280, 800], theme, refresh: true, host: 'all', range, view, sort: view === 'Sessions' ? ['Cost'] : null });
      shots.push({ name: `${theme}-${view.toLowerCase()}-sidebar`, size: [380, 1400], theme, refresh: true, host: 'all', range, view });
    }
    shots.push({ name: `${theme}-button-idle`, size: [380, 360], theme, refresh: false });
    shots.push({ name: `${theme}-button-loading`, size: [380, 360], theme, refresh: true, mode: 'loading' });
    shots.push({ name: `${theme}-button-error`, size: [380, 360], theme, refresh: true, mode: 'error' });
    shots.push({ name: `${theme}-host-picker`, size: [380, 360], theme, refresh: true, mode: 'picker' });
  }
  return shots;
}

function realShots(state) {
  const shots = [];
  for (const host of state.hosts) {
    const slug = host.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase();
    for (const theme of ['light', 'dark']) {
      shots.push({ name: `${slug}-${theme}-daily`, size: [1280, 800], theme, refresh: true, host: host.id, range: '30d', view: 'Daily' });
      shots.push({ name: `${slug}-${theme}-sidebar`, size: [380, 900], theme, refresh: true, host: host.id, range: '30d', view: 'Daily' });
    }
  }
  shots.push({ name: 'empty-light', size: [380, 500], theme: 'light', refresh: false });
  shots.push({ name: 'empty-dark', size: [380, 500], theme: 'dark', refresh: false });
  return shots;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const real = process.argv.includes('--real');
  const design = process.argv.includes('--design');
  const outDir = join(ROOT, real ? 'screenshots' : design ? join('screenshots', 'design') : 'images');
  mkdirSync(outDir, { recursive: true });
  const chrome = findChrome();
  const state = real ? await realState() : demoState();
  const base = page();
  for (const shot of real ? realShots(state) : design ? designShots() : DEMO_SHOTS) {
    const html = base.replace('<head>', `<head>\n${stub(state, shot)}`);
    const out = join(outDir, `${shot.name}.png`);
    render(chrome, html, out, shot.size);
    console.log(out);
  }
}
