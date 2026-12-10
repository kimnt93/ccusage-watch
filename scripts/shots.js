// Renders the built page with a stand-in for Orca's panel bridge and saves PNGs with a headless
// Chrome. `node scripts/shots.js` draws the invented demo data into images/ (--out <dir> writes
// elsewhere; --batch draws the several-servers states instead). With --real it runs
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
      text += service.take({ job: status.job, host: host.key, part }).text;
    }
    reports[host.key] = JSON.parse(text);
  }
  // Config and the confirmation text are read only: a preview writes nothing and its token is
  // dropped with the service.
  const configs = {};
  const previews = {};
  for (const host of status.hosts) {
    configs[host.key] = await service.configGet({ host: host.key });
    previews[host.key] = {
      update: await service.preview({ kind: 'update', hosts: [host.key] }),
      install: await service.preview({ kind: 'install', hosts: [host.key] }),
    };
  }
  service.close();
  return { now: null, hosts: status.hosts, reports, configs, previews };
}

// The stand-in answers refresh, status and take the way the worker does after a finished refresh.
function stub(state, shot) {
  const data = JSON.stringify({ state, shot }).replace(/</g, '\\u003c');
  return `<script>
(() => {
  const { state, shot } = ${data};
  if (state.now) { const at = state.now; Date.now = () => at; }
  document.documentElement.className = shot.theme;
  const ERRORS = { 'local:local': 'studio-mac did not answer in time (180 s)', 'environment:demo-build-box': 'ccusage not installed on build-box', 'environment:demo-lab': 'no project on lab-server to start a terminal in' };
  const listed = shot.multi ? [...state.hosts, state.missing, state.cold]
    : shot.missing && state.missing ? [...state.hosts, state.missing] : state.hosts;
  const hosts = listed.map((h) => {
    if (shot.mode === 'loading') return { ...h, state: 'running', message: '', skipped: [], parts: 0, startedAt: Date.now() - 4000, refreshedAt: null };
    // Partial: this machine is in, one server still loads, another has failed.
    if (shot.mode === 'partial' && h.state === 'ok' && h.kind !== 'local') return { ...h, state: 'running', parts: 0, startedAt: Date.now() - 12000, refreshedAt: null };
    if (shot.mode === 'error') return { ...h, state: 'error', message: ERRORS[h.key] ?? h.message, skipped: [], parts: 0 };
    return { ...h, blocked: h.blocked ?? '', parts: state.reports[h.key] ? 1 : 0 };
  });
  // Several-servers images: a batch that is running with mixed results, or an install that finished.
  const at = Date.now();
  const line = (key, extra) => ({ ...hosts.find((h) => h.key === key), skipped: [], parts: 0, startedAt: at - 6000, refreshedAt: at, note: '', ...extra });
  const batches = {
    running: { job: 2, kind: 'update', running: true, timeoutMs: 600000, startedAt: at - 6000, finishedAt: null, hosts: [
      line('local:local', { state: 'ok', code: 'ok', fix: 'global', message: 'ccusage 20.0.49 installed on studio-mac: npm prefix /opt/demo/npm is writable, installed with npm install -g; ccusage --version says: ccusage 20.0.49' }),
      line('environment:demo-build-box', { state: 'error', code: 'failed', fix: 'local', message: 'npm install failed on build-box (npm prefix /usr is not writable, so it tried ~/.local): code E404 \u00b7 404 Not Found - GET https://registry.example/ccusage - demo' }),
      line('environment:demo-spare-box', { state: 'running', code: '', message: '' }),
      line('environment:demo-lab', { state: 'skipped', code: 'skipped', message: 'did not answer at the last Refresh' }),
      line('environment:demo-cold-box', { state: 'skipped', code: 'skipped', message: 'no project folder to start a terminal in' }),
    ] },
    fix: { job: 2, kind: 'install', running: false, timeoutMs: 600000, startedAt: at - 40000, finishedAt: at - 2000, hosts: [
      line('environment:demo-spare-box', { state: 'ok', code: 'ok', fix: 'local', message: '', refreshedAt: at - 2000,
        note: 'ccusage 20.0.49 installed on spare-box: npm prefix /usr is not writable, installed to ~/.local instead; ccusage --version says: ccusage 20.0.49' }),
      line('environment:demo-build-box', { state: 'skipped', code: 'skipped', message: 'ccusage is already there; use Update ccusage in Config' }),
    ] },
  };
  let current = null;
  const demoPreview = ({ kind, hosts: asked }) => {
    const keys = asked === 'all' ? listed.map((h) => h.key) : asked;
    const why = (h) => h.blocked || (kind === 'install' && h.state === 'ok' ? 'ccusage is already there; use Update ccusage in Config' : '');
    const picked = keys.map((k) => listed.find((h) => h.key === k));
    const items = picked.filter((h) => !why(h)).map((h) => ({ key: h.key, name: h.name, command: state.command }));
    return { ok: true, token: 'demo', kind, items, skipped: picked.filter(why).map((h) => ({ key: h.key, name: h.name, reason: why(h) })),
      title: 'Install ccusage 20.0.49 on ' + (items.length === 1 ? items[0].name : items.length + ' hosts') + '?',
      detail: 'Runs the command below on ' + (items.length === 1 ? 'that host' : 'each host listed, each on its own with a limit of 10 min') + ', then ccusage --version' + (kind === 'install' ? ", then loads each host's usage once" : '') + '. Which npm command runs is decided on the host. npm downloads the package from the npm registry.' };
  };
  const running = shot.mode === 'loading' || shot.mode === 'partial';
  const status = { job: 1, kind: 'load', running, timeoutMs: 180000, startedAt: Date.now() - 5000, finishedAt: running ? null : Date.now() - 1000,
    known: hosts.map(({ key, id, name, kind }) => ({ key, id, name, kind })), warning: '', hosts };
  window.orca = { plugin: { request: async (name, input) => {
    if (name === 'run') { current = batches[shot.batch]; return { ...current, known: status.known, warning: '' }; }
    if (current && name === 'status') return { ...current, known: status.known, warning: '' };
    if (name === 'refresh' || name === 'status') return status;
    if (name === 'take') return { part: 0, parts: 1, text: JSON.stringify(state.reports[input.host]) };
    if (name === 'config.get') {
      const stored = state.configs[input.host];
      return stored ?? { host: input.host, config: { ccusage: '', folder: '', skip: [] }, detected: { ccusage: 'ccusage', folders: [] },
        agents: state.configs['local:local'].agents, version: state.configs['local:local'].version };
    }
    if (name === 'preview') return state.previews ? state.previews[input.hosts[0]][input.kind] : demoPreview(input);
    if (name === 'settings.get') return { offline: Boolean(shot.offline), metric: shot.metric ?? 'cost', by: shot.by ?? 'machine' };
    if (name === 'settings.set') return { ok: true, settings: { offline: Boolean(shot.offline), metric: shot.metric ?? 'cost', by: shot.by ?? 'machine', ...input } };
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
    const button = (text) => [...document.querySelectorAll('button')].find((b) => b.textContent.startsWith(text));
    if (shot.pick) {
      const boxes = [...document.querySelectorAll('.servers .host')];
      if (shot.pick === 'all') document.querySelector('.picker input').click();
      else for (const name of shot.pick) boxes.find((li) => li.querySelector('.name').textContent === name)?.querySelector('input').click();
      await wait(200);
    }
    if (shot.flow === 'update' || shot.flow === 'update-run') {
      button('Config').click();
      await wait(300);
      button('Update ccusage').click();
      await wait(200);
    }
    if (shot.flow === 'install' || shot.flow === 'install-run') {
      button('Install ccusage on selected').click();
      await wait(200);
    }
    if (shot.flow?.endsWith('-run')) {
      button('Confirm').click();
      await wait(400);
    }
    if (shot.config) {
      button('Config').click();
      await wait(200);
      if (shot.confirm) {
        button('Update ccusage').click();
        await wait(200);
      }
    }
    if (shot.install) {
      [...document.querySelectorAll('.host button')].find((b) => b.textContent === 'Install ccusage').click();
      await wait(200);
    }
    if (shot.hover != null) {
      const columns = document.querySelector('.bars')?.querySelectorAll('.col') ?? [];
      columns[Math.min(shot.hover, columns.length - 1)]?.dispatchEvent(new MouseEvent('mouseenter'));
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

// The several-servers states, for the owner's review: both themes, written wherever --out says.
function batchShots() {
  const base = { size: [1280, 1000], refresh: true, host: 'all', range: '30d', view: 'Daily', multi: true };
  const shots = [];
  for (const theme of ['light', 'dark']) {
    shots.push({ ...base, name: `${theme}-multi-select`, theme, pick: 'all', config: false });
    shots.push({ ...base, name: `${theme}-multi-confirm`, theme, pick: 'all', flow: 'update', batch: 'running' });
    shots.push({ ...base, name: `${theme}-multi-running`, theme, pick: 'all', flow: 'update-run', batch: 'running' });
    shots.push({ ...base, name: `${theme}-install-fix`, theme, pick: ['spare-box'], flow: 'install-run', batch: 'fix' });
  }
  return shots;
}

const DEMO_SHOTS = [
  { name: 'cover', size: [1600, 1000], theme: 'dark', refresh: true, host: 'all', range: '365d', view: 'Weekly', hover: 40 },
  { name: 'overview', size: [1280, 900], theme: 'dark', refresh: true, host: 'all', range: '30d', view: 'Daily', by: 'harness', metric: 'tokens', hover: 24 },
  { name: 'models', size: [1280, 900], theme: 'dark', refresh: true, host: 'all', range: '90d', view: 'Weekly', by: 'model', hover: 11 },
  { name: 'sessions', size: [1280, 800], theme: 'dark', refresh: true, view: 'Sessions', sort: ['Cost'] },
  { name: 'light', size: [1280, 900], theme: 'light', refresh: true, host: 'all', range: 'all', view: 'Monthly', hover: 9 },
  { name: 'config', size: [1280, 800], theme: 'dark', refresh: true, host: 'environment:demo-build-box', range: '30d', view: 'Daily', config: true },
  { name: 'install', size: [1280, 800], theme: 'dark', refresh: true, host: 'all', range: '30d', view: 'Daily', missing: true },
  { name: 'loading', size: [1280, 800], theme: 'dark', refresh: true, host: 'all', range: '30d', view: 'Daily', mode: 'partial' },
  { name: 'confirm', size: [1280, 800], theme: 'dark', refresh: true, host: 'all', range: '30d', view: 'Daily', missing: true, install: true },
  { name: 'servers', size: [1280, 1000], theme: 'dark', refresh: true, host: 'all', range: '30d', view: 'Daily', multi: true, pick: 'all', flow: 'update-run', batch: 'running' },
  { name: 'confirm-batch', size: [1280, 1000], theme: 'light', refresh: true, host: 'all', range: '30d', view: 'Daily', multi: true, pick: 'all', flow: 'update', batch: 'running' },
  { name: 'install-fix', size: [1280, 800], theme: 'dark', refresh: true, host: 'all', range: '30d', view: 'Daily', multi: true, pick: ['spare-box'], flow: 'install-run', batch: 'fix' },
];

// For the owner's review: every view in both themes, the tooltip, Config, the Update and Install
// confirmations, the Install row, Offline and the button's states.
function designShots() {
  const shots = [];
  for (const theme of ['light', 'dark']) {
    for (const view of ['Daily', 'Weekly', 'Monthly', 'Sessions']) {
      const range = view === 'Daily' ? '30d' : view === 'Weekly' ? '365d' : 'all';
      shots.push({ name: `${theme}-${view.toLowerCase()}`, size: [1280, 800], theme, refresh: true, host: 'all', range, view, sort: view === 'Sessions' ? ['Cost'] : null, hover: view === 'Sessions' ? null : 6 });
    }
    for (const by of ['machine', 'harness', 'model']) {
      for (const metric of ['cost', 'tokens']) {
        shots.push({ name: `${theme}-chart-${by}-${metric}`, size: [1280, 900], theme, refresh: true, host: 'all', range: '30d', view: 'Daily', by, metric, hover: 24 });
      }
    }
    shots.push({ name: `${theme}-chart-one-host`, size: [1280, 900], theme, refresh: true, host: 'environment:demo-build-box', range: '30d', view: 'Daily', hover: 24 });
    shots.push({ name: `${theme}-config`, size: [1280, 900], theme, refresh: true, host: 'local:local', range: '30d', view: 'Daily', config: true });
    shots.push({ name: `${theme}-confirm-update`, size: [1280, 800], theme, refresh: true, host: 'environment:demo-build-box', view: 'Daily', config: true, confirm: 'update' });
    shots.push({ name: `${theme}-install-row`, size: [1280, 800], theme, refresh: true, host: 'all', range: '30d', view: 'Daily', missing: true });
    shots.push({ name: `${theme}-install-confirm`, size: [1280, 800], theme, refresh: true, host: 'all', range: '30d', view: 'Daily', missing: true, install: true });
    shots.push({ name: `${theme}-offline-on`, size: [1280, 400], theme, refresh: false, offline: true });
    shots.push({ name: `${theme}-button-idle`, size: [1280, 400], theme, refresh: false });
    shots.push({ name: `${theme}-button-loading`, size: [1280, 400], theme, refresh: true, mode: 'loading' });
    shots.push({ name: `${theme}-button-error`, size: [1280, 400], theme, refresh: true, mode: 'error' });
  }
  return shots;
}

function realShots(state) {
  const shots = [];
  for (const theme of ['light', 'dark']) {
    shots.push({ name: `all-${theme}-daily-tooltip`, size: [1280, 800], theme, refresh: true, host: 'all', range: '30d', view: 'Daily', hover: 29 });
    shots.push({ name: `all-${theme}-monthly-tooltip`, size: [1280, 800], theme, refresh: true, host: 'all', range: 'all', view: 'Monthly', hover: 99, metric: 'tokens', by: 'model' });
  }
  for (const host of state.hosts) {
    if (!state.reports[host.key]) continue;
    const slug = host.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase();
    shots.push({ name: `${slug}-config`, size: [1280, 900], theme: 'dark', refresh: true, host: host.key, range: '30d', view: 'Daily', config: true });
  }
  shots.push({ name: 'sessions-dark', size: [1280, 800], theme: 'dark', refresh: true, view: 'Sessions' });
  return shots;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const real = process.argv.includes('--real');
  const design = process.argv.includes('--design');
  const batch = process.argv.includes('--batch');
  const given = process.argv.indexOf('--out');
  const outDir = given > 0 ? process.argv[given + 1] : join(ROOT, real ? 'screenshots' : design ? join('screenshots', 'design') : 'images');
  mkdirSync(outDir, { recursive: true });
  const chrome = findChrome();
  const state = real ? await realState() : demoState();
  const base = page();
  for (const shot of real ? realShots(state) : batch ? batchShots() : design ? designShots() : DEMO_SHOTS) {
    const html = base.replace('<head>', `<head>\n${stub(state, shot)}`);
    const out = join(outDir, `${shot.name}.png`);
    render(chrome, html, out, shot.size);
    console.log(out);
  }
}
