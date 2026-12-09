// The plugin worker against a fake orca and a fake ccusage, and the built page in a headless
// browser. All data is invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, statSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { page } from '../scripts/build.js';
import { fakeBin } from './fake-bin.js';
import { ccusageOutput } from './fixtures.js';

const PRISTINE = { ...process.env };

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ccusage-watch-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// tools: what the fake remote host has on its PATH besides /usr/bin and /bin.
async function worker(t, env = {}, tools = ['ccusage', 'npm', 'node']) {
  const dir = scratch(t);
  const log = join(dir, 'calls.jsonl');
  const host = join(dir, 'host-bin');
  mkdirSync(host);
  if (tools.includes('ccusage')) fakeBin(host, 'ccusage', 'fake-ccusage.js');
  if (tools.includes('npm')) fakeBin(host, 'npm', 'fake-npm.js');
  if (tools.includes('node')) symlinkSync(process.execPath, join(host, 'node'));
  const home = join(dir, 'home');
  mkdirSync(home);
  Object.assign(process.env, {
    CCUSAGE_WATCH_ORCA: fakeBin(dir, 'orca', 'fake-orca.js'),
    CCUSAGE_WATCH_CCUSAGE: fakeBin(dir, 'ccusage', 'fake-ccusage.js'),
    CCUSAGE_WATCH_POLL_MS: '50',
    CCUSAGE_WATCH_RETRY_MS: '50',
    FAKE_LOG: log,
    FAKE_STATE: join(dir, 'terminal.txt'),
    FAKE_HOST_PATH: `${host}:/usr/bin:/bin`,
    FAKE_HOME: home,
    FAKE_NPM_BIN: host,
    ...env,
  });
  const module = await import(`../worker.js?${Math.random()}`);
  const handlers = {};
  const stored = new Map();
  const storage = { call: async (method, { key, value }) => {
    if (method === 'storage.set') stored.set(key, structuredClone(value));
    return method === 'storage.get' ? { value: stored.get(key) } : {};
  } };
  module.default({ panels: { handle: (name, handler) => { handlers[name] = handler; } }, host: storage });
  t.after(() => {
    module.deactivate();
    process.env = { ...PRISTINE };
  });
  const calls = () => {
    try {
      return readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    } catch {
      return [];
    }
  };
  async function done() {
    for (let i = 0; i < 400; i += 1) {
      const status = handlers.status();
      if (status.job && !status.running) return status;
      await sleep(25);
    }
    throw new Error('refresh never finished');
  }
  function take(status, host) {
    const entry = status.hosts.find((h) => h.id === host);
    let text = '';
    for (let part = 0; part < entry.parts; part += 1) {
      text += handlers.take({ job: status.job, host, part }).text;
    }
    return JSON.parse(text);
  }
  return { module, handlers, calls, done, take, home, stored };
}

const terminals = (calls, verb) => calls.filter((c) => c.tool === 'orca' && c.argv[0] === 'terminal' && c.argv[1] === verb);
const hostOf = (status, id) => status.hosts.find((h) => h.id === id);

test('nothing runs until Refresh: loading, opening and asking status start nothing', async (t) => {
  const { handlers, calls } = await worker(t);
  await sleep(300);
  assert.deepEqual(handlers.status(), { job: null, running: false });
  assert.equal(handlers.take({ job: 1, host: 'local' }), null);
  await sleep(200);
  assert.deepEqual(calls(), []);
});

test('Refresh loads every host, matches ccusage totals and closes every terminal it opens', async (t) => {
  const { handlers, calls, done, take } = await worker(t);
  handlers.refresh({ host: 'all' });
  const status = await done();
  assert.deepEqual(status.hosts.map((h) => [h.name, h.state]), [
    ['this machine', 'ok'], ['cold-box', 'error'], ['farm', 'ok'],
  ]);
  assert.equal(hostOf(status, 'ssh-1-demo').message, 'cold-box is not connected');
  const raw = ccusageOutput();
  for (const id of ['local', 'env-farm']) {
    const report = take(status, id);
    assert.equal(report.days.reduce((a, d) => a + d.total, 0), raw.totals.totalTokens);
    assert.equal(report.days.reduce((a, d) => a + d.cost, 0), raw.totals.totalCost);
    assert.equal(report.sessionCount, raw.session.length);
  }
  assert.ok(status.hosts.every((h) => h.refreshedAt > 0));
  const log = calls();
  assert.equal(terminals(log, 'create').length, 1);
  assert.equal(terminals(log, 'close').length, 1);
  assert.equal(terminals(log, 'create')[0].argv[terminals(log, 'create')[0].argv.indexOf('--worktree') + 1], 'id:repo-1::/srv/demo/main');
  const ccusage = log.filter((c) => c.tool === 'ccusage');
  assert.equal(ccusage.length, 2, 'once here and once on farm');
  for (const call of ccusage) assert.deepEqual(call.argv, ['daily', '--json', '--offline', '--sections', 'daily,session', '--by-agent']);
  // Nothing more happens once the refresh is over.
  const settled = calls().length;
  await sleep(300);
  assert.equal(calls().length, settled);
});

test('double clicks and other panels join the running refresh instead of starting another', async (t) => {
  const { handlers, calls, done } = await worker(t);
  const first = handlers.refresh({ host: 'all' });
  const second = handlers.refresh({ host: 'all' });
  const third = handlers.refresh({ host: 'local' });
  assert.equal(second.job, first.job);
  assert.equal(third.job, first.job);
  await done();
  assert.equal(calls().filter((c) => c.tool === 'ccusage').length, 2);
  assert.equal(calls().filter((c) => c.argv[0] === 'host').length, 1);
  assert.equal(handlers.refresh({ host: 'local' }).job, first.job + 1, 'a new refresh once it is over');
});

test('a hung host times out with a message and its terminal is still closed', async (t) => {
  const { handlers, calls, done } = await worker(t, { FAKE_REMOTE: 'hang', CCUSAGE_WATCH_TIMEOUT_MS: '600' });
  handlers.refresh({ host: 'env-farm' });
  const status = await done();
  assert.equal(status.hosts.length, 1);
  assert.equal(hostOf(status, 'env-farm').state, 'error');
  assert.match(hostOf(status, 'env-farm').message, /^farm did not answer in time/);
  assert.equal(terminals(calls(), 'create').length, 1);
  assert.equal(terminals(calls(), 'close').length, 1);
});

test('a hung local ccusage is killed at the timeout', async (t) => {
  const { handlers, done } = await worker(t, { FAKE_CCUSAGE: 'hang', CCUSAGE_WATCH_TIMEOUT_MS: '600' });
  handlers.refresh({ host: 'local' });
  const status = await done();
  assert.equal(hostOf(status, 'local').message, 'this machine did not answer in time (1 s)');
});

test('a host with no ccusage, or with no project, says so plainly', async (t) => {
  const missing = await worker(t, {}, ['npm', 'node']);
  missing.handlers.refresh({ host: 'env-farm' });
  const one = await missing.done();
  assert.equal(hostOf(one, 'env-farm').message, 'ccusage not installed on farm');
  assert.equal(hostOf(one, 'env-farm').parts, 0);
  assert.equal(terminals(missing.calls(), 'close').length, 1);
  missing.module.deactivate();

  const empty = await worker(t, { FAKE_REMOTE: 'noproject' });
  empty.handlers.refresh({ host: 'env-farm' });
  const two = await empty.done();
  assert.equal(hostOf(two, 'env-farm').message, 'no project on farm to start a terminal in');
  assert.equal(terminals(empty.calls(), 'create').length, 0);
  empty.module.deactivate();

  const local = await worker(t, { CCUSAGE_WATCH_CCUSAGE: '/nonexistent/ccusage' });
  local.handlers.refresh({ host: 'local' });
  assert.equal(hostOf(await local.done(), 'local').message, 'ccusage not installed on this machine');
});

test('a locked agent database is skipped and named, never shown as zero', async (t) => {
  const { handlers, calls, done, take } = await worker(t, { FAKE_CCUSAGE: 'locked' });
  handlers.refresh({ host: 'local' });
  const status = await done();
  assert.equal(hostOf(status, 'local').state, 'ok');
  assert.deepEqual(hostOf(status, 'local').skipped, [{ agent: 'Antigravity', reason: 'database locked' }]);
  assert.deepEqual(take(status, 'local').skipped, [{ agent: 'Antigravity', reason: 'database locked' }]);
  assert.deepEqual(calls().filter((c) => c.tool === 'ccusage').map((c) => c.skipped), [false, false, true]);
});

test('a database newer ccusage skipped with a warning is shown, and the run is not repeated', async (t) => {
  const { handlers, calls, done } = await worker(t, { FAKE_CCUSAGE: 'warn' });
  handlers.refresh({ host: 'local' });
  const status = await done();
  assert.deepEqual(hostOf(status, 'local').skipped, [{ agent: 'Antigravity', reason: '1 database locked' }]);
  assert.equal(calls().filter((c) => c.tool === 'ccusage').length, 1);
});

test('results are dropped from the worker after they could be taken, and on close', async (t) => {
  const { module, handlers, done } = await worker(t);
  handlers.refresh({ host: 'local' });
  const status = await done();
  assert.ok(handlers.take({ job: status.job, host: 'local', part: 0 }));
  module.deactivate();
  assert.equal(handlers.take({ job: status.job, host: 'local', part: 0 }), null);
});

test('every answer to a panel stays under 1 MiB', async (t) => {
  const { handlers, done } = await worker(t);
  handlers.refresh({ host: 'local' });
  const status = await done();
  assert.ok(Buffer.byteLength(JSON.stringify(status)) < 1_000_000);
  const part = handlers.take({ job: status.job, host: 'local', part: 0 });
  assert.ok(Buffer.byteLength(JSON.stringify(part)) < 1_000_000);
});

async function refreshed(t, env, tools) {
  const w = await worker(t, env, tools);
  w.handlers.refresh({ host: 'all' });
  await w.done();
  return w;
}
const npmCalls = (calls) => calls.filter((c) => c.tool === 'npm');

test('Update runs only with a confirmation token from the preview, once', async (t) => {
  const { handlers, calls, done } = await worker(t);
  assert.deepEqual(await handlers.preview({ kind: 'update', host: 'env-farm' }), { ok: false, error: 'Refresh first, so the host is known.' });
  handlers.refresh({ host: 'all' });
  await done();
  assert.deepEqual(handlers.run({}), { refused: 'not_confirmed' });
  assert.deepEqual(handlers.run({ token: 'made-up' }), { refused: 'not_confirmed' });
  assert.deepEqual(npmCalls(calls()), [], 'nothing ran without a confirmation');

  const preview = await handlers.preview({ kind: 'update', host: 'env-farm' });
  assert.equal(preview.title, 'Install ccusage 20.0.49 on farm?');
  assert.equal(preview.command, "npm install -g 'ccusage@20.0.49'");
  const before = terminals(calls(), 'create').length;
  assert.equal(handlers.run({ token: preview.token }).kind, 'update');
  const status = await done();
  assert.equal(hostOf(status, 'env-farm').state, 'ok');
  assert.equal(hostOf(status, 'env-farm').message, 'ccusage 20.0.49 installed on farm; ccusage --version says: ccusage 20.0.49');
  assert.deepEqual(npmCalls(calls()).map((c) => c.argv), [['install', '-g', 'ccusage@20.0.49']]);
  assert.equal(terminals(calls(), 'create').length, before + 1);
  assert.equal(terminals(calls(), 'close').length, terminals(calls(), 'create').length, 'every terminal closed');
  assert.deepEqual(handlers.run({ token: preview.token }), { refused: 'not_confirmed' }, 'a token works once');
  assert.equal(npmCalls(calls()).length, 1);
});

test('Update says plainly when npm fails', async (t) => {
  const failing = await refreshed(t, { FAKE_NPM: 'fail' });
  failing.handlers.run({ token: (await failing.handlers.preview({ kind: 'update', host: 'env-farm' })).token });
  assert.equal(hostOf(await failing.done(), 'env-farm').message, 'npm install failed on farm: npm error 404 Not Found - demo');
});

test('Update says plainly when npm is missing', async (t) => {
  const bare = await refreshed(t, { FAKE_HOST_PATH: '/usr/bin:/bin' });
  bare.handlers.run({ token: (await bare.handlers.preview({ kind: 'update', host: 'env-farm' })).token });
  assert.equal(hostOf(await bare.done(), 'env-farm').message, 'npm not found on farm; nothing was installed');
});

// The fake host's PATH ends in /usr/bin:/bin; a real npm or node there would hide a missing one.
const systemHas = (tool) => ['/usr/bin', '/bin'].some((dir) => existsSync(join(dir, tool)));

test('Install is offered only where ccusage is missing and npm and node are there', async (t) => {
  const { handlers, done } = await worker(t, {}, ['npm', 'node']);
  handlers.refresh({ host: 'all' });
  const status = await done();
  assert.equal(hostOf(status, 'env-farm').installable, true);
  assert.equal(hostOf(status, 'local').installable, false, 'loaded fine');
  assert.equal(hostOf(status, 'ssh-1-demo').message, 'cold-box is not connected');
  assert.equal(hostOf(status, 'ssh-1-demo').installable, false, 'offline is not "not installed"');

  const empty = await worker(t, { FAKE_REMOTE: 'noproject' }, ['npm', 'node']);
  empty.handlers.refresh({ host: 'env-farm' });
  const none = hostOf(await empty.done(), 'env-farm');
  assert.equal(none.message, 'no project on farm to start a terminal in');
  assert.equal(none.installable, false);
});

test('Install is not offered when the host has no npm or no node, and the row says which', async (t) => {
  if (systemHas('npm') || systemHas('node')) return t.skip('this machine has npm or node in /usr/bin or /bin');
  for (const [tools, lacks] of [[[], 'npm and node'], [['node'], 'npm'], [['npm'], 'node']]) {
    const w = await worker(t, {}, tools);
    w.handlers.refresh({ host: 'env-farm' });
    const farm = hostOf(await w.done(), 'env-farm');
    assert.equal(farm.message, `ccusage not installed on farm; ${lacks} not found there, so it cannot be installed from here`);
    assert.equal(farm.installable, false);
    w.module.deactivate();
  }
});

test('Install runs the confirmed npm install once, shows the version and loads that host once', async (t) => {
  const { handlers, calls, done, take } = await refreshed(t, {}, ['npm', 'node']);
  assert.deepEqual(handlers.run({ token: 'made-up' }), { refused: 'not_confirmed' });
  const preview = await handlers.preview({ kind: 'install', host: 'env-farm' });
  assert.equal(preview.title, 'Install ccusage 20.0.49 on farm?');
  assert.equal(preview.command, "npm install -g 'ccusage@20.0.49'");
  assert.match(preview.detail, /then loads farm's usage once/);
  assert.deepEqual(npmCalls(calls()), [], 'nothing ran before the confirmation');
  const loadsBefore = calls().filter((c) => c.tool === 'ccusage' && c.argv[0] === 'daily').length;

  const started = handlers.run({ token: preview.token });
  assert.equal(started.kind, 'install');
  assert.equal(handlers.refresh({ host: 'all' }).refused, 'busy', 'one job at a time');
  const status = await done();
  assert.equal(status.kind, 'install');
  assert.equal(status.hosts.length, 1);
  const farm = hostOf(status, 'env-farm');
  assert.equal(farm.state, 'ok');
  assert.equal(farm.note, 'ccusage 20.0.49 installed on farm; ccusage --version says: ccusage 20.0.49');
  assert.equal(take(status, 'env-farm').sessionCount, ccusageOutput().session.length);
  assert.deepEqual(npmCalls(calls()).map((c) => c.argv), [['install', '-g', 'ccusage@20.0.49']]);
  assert.equal(calls().filter((c) => c.tool === 'ccusage' && c.argv[0] === 'daily').length, loadsBefore + 1, 'loaded once');
  assert.equal(terminals(calls(), 'close').length, terminals(calls(), 'create').length, 'every terminal closed');
  assert.deepEqual(handlers.run({ token: preview.token }), { refused: 'not_confirmed' }, 'a token works once');
  assert.equal(npmCalls(calls()).length, 1);
});

test('a failed Install says so and loads nothing', async (t) => {
  const { handlers, calls, done } = await refreshed(t, { FAKE_NPM: 'fail' }, ['npm', 'node']);
  const loadsBefore = calls().filter((c) => c.tool === 'ccusage').length;
  handlers.run({ token: (await handlers.preview({ kind: 'install', host: 'env-farm' })).token });
  const farm = hostOf(await done(), 'env-farm');
  assert.equal(farm.state, 'error');
  assert.equal(farm.message, 'npm install failed on farm: npm error 404 Not Found - demo');
  assert.equal(farm.note, '');
  assert.equal(calls().filter((c) => c.tool === 'ccusage').length, loadsBefore);
});

test('Update and Set up are refused while a refresh runs, and a refresh while they run', async (t) => {
  const { handlers, calls, done } = await refreshed(t, {});
  const update = await handlers.preview({ kind: 'update', host: 'env-farm' });
  const load = handlers.refresh({ host: 'env-farm' });
  assert.equal(handlers.run({ token: update.token }).refused, 'busy');
  await done();
  assert.deepEqual(npmCalls(calls()), []);
  const write = handlers.run({ token: update.token });
  assert.equal(write.kind, 'update', 'the token was kept while refused as busy');
  assert.notEqual(write.job, load.job);
  assert.equal(handlers.refresh({ host: 'all' }).refused, 'busy');
  await done();
});

test('Set up writes exactly the wrapper shown in the confirmation, and leaves a foreign file alone', async (t) => {
  const { handlers, done, home } = await refreshed(t, {});
  const saved = await handlers['config.save']({ host: 'env-farm', config: { tz: 'Europe/Berlin', env: { PI_AGENT_DIR: '$HOME/.pi/agent' } } });
  assert.equal(saved.ok, true);
  const preview = await handlers.preview({ kind: 'setup', host: 'env-farm' });
  assert.equal(preview.title, 'Write the ccusage wrapper on farm?');
  assert.match(preview.command, /^export TZ="\$\{TZ:-Europe\/Berlin\}"$/m);
  handlers.run({ token: preview.token });
  const status = await done();
  assert.match(hostOf(status, 'env-farm').message, /^wrapper written to ~\/\.local\/bin\/ccusage on farm/);
  const dest = join(home, '.local', 'bin', 'ccusage');
  assert.equal(readFileSync(dest, 'utf8'), preview.command);
  assert.equal(statSync(dest).mode & 0o777, 0o755);

  writeFileSync(dest, '#!/bin/sh\necho mine\n');
  handlers.run({ token: (await handlers.preview({ kind: 'setup', host: 'env-farm' })).token });
  assert.equal(hostOf(await done(), 'env-farm').message, 'farm already has ~/.local/bin/ccusage, not written by ccusage-watch; it was left as it is');
  assert.equal(readFileSync(dest, 'utf8'), '#!/bin/sh\necho mine\n');
});

test('Config is checked before it is stored, and a skipped agent is left out of the load', async (t) => {
  const { handlers, calls, done, take, stored } = await worker(t);
  for (const config of [{ tz: 'UTC; reboot' }, { folder: '/srv/$(id)' }, { env: { PATH: '/tmp' } }, { skip: ['nope'] }, { ccusage: '`id`' }]) {
    assert.equal((await handlers['config.save']({ host: 'local', config })).ok, false, JSON.stringify(config));
  }
  assert.equal(stored.size, 0);
  await assert.rejects(() => handlers['config.save']({ host: '--x', config: {} }));
  assert.equal((await handlers['config.save']({ host: 'local', config: { skip: ['antigravity'] } })).ok, true);
  assert.deepEqual(stored.get('hosts'), { local: { ccusage: '', folder: '', env: {}, tz: '', skip: ['antigravity'] } });
  const got = await handlers['config.get']({ host: 'local' });
  assert.deepEqual(got.config.skip, ['antigravity']);
  assert.equal(got.version, '20.0.49');
  handlers.refresh({ host: 'local' });
  const status = await done();
  assert.deepEqual(take(status, 'local').skipped, [{ agent: 'antigravity', reason: 'left out in Config' }]);
  assert.deepEqual(calls().filter((c) => c.tool === 'ccusage').map((c) => c.skipped), [true]);
});

function findChrome() {
  if (process.env.CHROME) return process.env.CHROME;
  const base = join(homedir(), '.cache', 'ms-playwright');
  for (const dir of existsSync(base) ? readdirSync(base) : []) {
    if (!dir.startsWith('chromium_headless_shell-')) continue;
    for (const sub of readdirSync(join(base, dir))) {
      const bin = join(base, dir, sub, 'chrome-headless-shell');
      if (existsSync(bin)) return bin;
    }
  }
  return null;
}

test('HTML inside ccusage output is shown as text, never run', async (t) => {
  const chrome = findChrome();
  if (!chrome) return t.skip('no headless Chrome');
  const { handlers, done } = await worker(t, { FAKE_CCUSAGE: 'evil' });
  handlers.refresh({ host: 'local' });
  const status = await done();
  let text = '';
  for (let part = 0; part < status.hosts[0].parts; part += 1) text += handlers.take({ job: status.job, host: 'local', part }).text;
  const answers = JSON.stringify({ status, text }).replace(/</g, '\\u003c');
  const bridge = `<script>
const { status, text } = ${answers};
window.orca = { plugin: { request: async (name) => name === 'take' ? { part: 0, parts: 1, text } : status } };
addEventListener('load', () => {
  document.querySelector('.btn.primary').click();
  setTimeout(() => [...document.querySelectorAll('.tabs button')].find((b) => b.textContent === 'Sessions').click(), 300);
  setTimeout(() => { document.body.dataset.pwned = String(window.pwned === 1); document.body.dataset.bold = String(!!document.getElementById('bold')); }, 600);
});
</script>`;
  const dir = scratch(t);
  const file = join(dir, 'page.html');
  writeFileSync(file, page().replace('<head>', `<head>\n${bridge}`));
  const dom = execFileSync(chrome, ['--headless', '--no-sandbox', '--disable-gpu', '--virtual-time-budget=3000', '--dump-dom', `file://${file}`], { encoding: 'utf8', timeout: 60_000 });
  assert.match(dom, /data-pwned="false"/);
  assert.match(dom, /data-bold="false"/);
  assert.match(dom, /&lt;b id="bold"&gt;model&lt;\/b&gt;/, 'the model name is on screen as text');
  assert.doesNotMatch(dom, /<img/);
});

test('the page asks the worker nothing on open, and disables Refresh while one runs', async (t) => {
  const chrome = findChrome();
  if (!chrome) return t.skip('no headless Chrome');
  const bridge = `<script>
let calls = [];
window.orca = { plugin: { request: async (name) => { calls.push(name); return { job: 1, running: true, startedAt: 1, hosts: [{ id: 'local', name: 'this machine', state: 'running', parts: 0 }], known: [] }; } } };
addEventListener('load', () => setTimeout(() => {
  document.body.dataset.before = String(calls.length);
  const button = document.querySelector('.btn.primary');
  button.click();
  button.click();
  setTimeout(() => {
    const now = document.querySelector('.btn.primary');
    document.body.dataset.refreshes = String(calls.filter((c) => c === 'refresh').length);
    document.body.dataset.disabled = String(now.disabled);
    document.body.dataset.label = now.textContent;
    document.body.dataset.spin = String(!!now.querySelector('.spin'));
  }, 300);
}, 500));
</script>`;
  const dir = scratch(t);
  const file = join(dir, 'page.html');
  writeFileSync(file, page().replace('<head>', `<head>\n${bridge}`));
  const dom = execFileSync(chrome, ['--headless', '--no-sandbox', '--disable-gpu', '--virtual-time-budget=2000', '--dump-dom', `file://${file}`], { encoding: 'utf8', timeout: 60_000 });
  assert.match(dom, /data-before="0"/);
  assert.match(dom, /data-refreshes="1"/);
  assert.match(dom, /data-disabled="true"/);
  assert.match(dom, /data-label="Refreshing"/);
  assert.match(dom, /data-spin="true"/);
  assert.match(dom, /refreshing…/);
});

test('bars show a per-host tooltip, Sessions opens on all hosts and all time, and Update waits for Confirm', async (t) => {
  const chrome = findChrome();
  if (!chrome) return t.skip('no headless Chrome');
  const { handlers, done } = await worker(t);
  handlers.refresh({ host: 'all' });
  const status = await done();
  const texts = {};
  for (const host of ['local', 'env-farm']) {
    texts[host] = '';
    for (let part = 0; part < hostOf(status, host).parts; part += 1) texts[host] += handlers.take({ job: status.job, host, part }).text;
  }
  const config = await handlers['config.get']({ host: 'env-farm' });
  const preview = { ok: true, token: 't1', title: 'Install ccusage 20.0.49 on farm?', detail: 'demo', command: 'npm install -g \'ccusage@20.0.49\' <img src=x onerror="window.pwned=1">' };
  const answers = JSON.stringify({ status, texts, config, preview }).replace(/</g, '\\u003c');
  const bridge = `<script>
const { status, texts, config, preview } = ${answers};
const calls = [];
window.orca = { plugin: { request: async (name, input) => {
  calls.push(name);
  if (name === 'take') return { part: 0, parts: 1, text: texts[input.host] };
  if (name === 'config.get') return config;
  if (name === 'preview') return preview;
  if (name === 'run') return { refused: 'not_confirmed' };
  return status;
} } };
const mark = (k, v) => { document.body.dataset[k] = String(v); };
const tab = (text) => [...document.querySelectorAll('.tabs button')].find((b) => b.textContent === text);
const button = (text) => [...document.querySelectorAll('button')].find((b) => b.textContent.startsWith(text));
addEventListener('load', () => {
  document.querySelector('.btn.primary').click();
  setTimeout(() => {
    tab('Monthly').click();
    const col = document.querySelector('.bars .col');
    col.dispatchEvent(new MouseEvent('mouseenter'));
    mark('tip', document.querySelector('.tooltip:not([hidden])')?.textContent ?? 'none');
    mark('legend', document.querySelector('.legend')?.textContent ?? 'none');
    mark('segments', col.querySelectorAll('rect:not(.hit)').length);
    const [hostSelect, rangeSelect] = document.querySelectorAll('.controls select');
    rangeSelect.value = '30d'; rangeSelect.dispatchEvent(new Event('change'));
    tab('Sessions').click();
    const [h2, r2] = document.querySelectorAll('.controls select');
    mark('sessions', h2.value + '/' + r2.value);
    h2.value = 'env-farm'; h2.dispatchEvent(new Event('change'));
  }, 400);
  setTimeout(() => button('Config').click(), 700);
  setTimeout(() => button('Update ccusage').click(), 1000);
  setTimeout(() => {
    mark('dialog', document.querySelector('.dialog .dtitle')?.textContent ?? 'none');
    mark('code', document.querySelector('.dialog pre')?.textContent ?? 'none');
    mark('runs', calls.filter((c) => c === 'run').length);
    button('Cancel').click();
    mark('closed', !document.querySelector('.dialog'));
    mark('pwned', window.pwned === 1);
  }, 1300);
});
</script>`;
  const dir = scratch(t);
  const file = join(dir, 'page.html');
  writeFileSync(file, page().replace('<head>', `<head>\n${bridge}`));
  const dom = execFileSync(chrome, ['--headless', '--no-sandbox', '--disable-gpu', '--virtual-time-budget=4000', '--dump-dom', `file://${file}`], { encoding: 'utf8', timeout: 60_000 });
  const data = (k) => dom.match(new RegExp(`data-${k}="([^"]*)"`))?.[1];
  assert.match(data('tip'), /this machine.*farm.*Total/s);
  assert.match(data('legend'), /this machine.*farm/);
  assert.equal(data('segments'), '2');
  assert.equal(data('sessions'), 'all/all');
  assert.equal(data('dialog'), 'Install ccusage 20.0.49 on farm?');
  assert.equal(data('code'), 'npm install -g \'ccusage@20.0.49\' &lt;img src=x onerror=&quot;window.pwned=1&quot;&gt;');
  assert.equal(data('runs'), '0', 'nothing runs before Confirm');
  assert.equal(data('closed'), 'true');
  assert.equal(data('pwned'), 'false');
});

test('a host without ccusage gets an Install button on its row; an offline host does not', async (t) => {
  const chrome = findChrome();
  if (!chrome) return t.skip('no headless Chrome');
  const hosts = [
    { id: 'env-farm', name: 'farm', kind: 'environment', state: 'error', message: 'ccusage not installed on farm', installable: true, skipped: [], parts: 0, refreshedAt: 1 },
    { id: 'ssh-1-demo', name: 'cold-box', kind: 'ssh', state: 'error', message: 'cold-box is not connected', installable: false, skipped: [], parts: 0, refreshedAt: 1 },
    { id: 'env-bare', name: 'bare', kind: 'environment', state: 'error', message: 'ccusage not installed on bare; npm not found there, so it cannot be installed from here', installable: false, skipped: [], parts: 0, refreshedAt: 1 },
  ];
  const status = { job: 1, kind: 'load', running: false, startedAt: 1, finishedAt: 2, known: hosts.map(({ id, name, kind }) => ({ id, name, kind })), hosts };
  const preview = { ok: true, token: 't1', kind: 'install', host: 'env-farm', title: 'Install ccusage 20.0.49 on farm?', detail: 'demo', command: "npm install -g 'ccusage@20.0.49'" };
  const installing = { job: 2, kind: 'install', running: true, startedAt: 3, finishedAt: null, known: status.known, hosts: [{ ...hosts[0], state: 'running', message: '', installable: false }] };
  const answers = JSON.stringify({ status, preview, installing });
  const bridge = `<script>
const { status, preview, installing } = ${answers};
const calls = [];
let now = status;
window.orca = { plugin: { request: async (name, input) => {
  calls.push([name, input]);
  if (name === 'preview') return preview;
  if (name === 'run') { now = installing; return installing; }
  return now;
} } };
const mark = (k, v) => { document.body.dataset[k] = String(v); };
const rowOf = (name) => [...document.querySelectorAll('.host')].find((li) => li.querySelector('.name')?.textContent === name);
const install = (name) => rowOf(name)?.querySelector('button');
addEventListener('load', () => {
  document.querySelector('.btn.primary').click();
  setTimeout(() => {
    mark('farm', install('farm')?.textContent ?? 'none');
    mark('cold', install('cold-box')?.textContent ?? 'none');
    mark('bare', install('bare')?.textContent ?? 'none');
    install('farm').click();
  }, 300);
  setTimeout(() => {
    mark('dialog', document.querySelector('.dialog .dtitle')?.textContent ?? 'none');
    mark('code', document.querySelector('.dialog pre')?.textContent ?? 'none');
    mark('asked', JSON.stringify(calls.find(([n]) => n === 'preview')?.[1]));
    mark('early', calls.filter(([n]) => n === 'run').length);
    [...document.querySelectorAll('.dialog button')].find((b) => b.textContent === 'Confirm').click();
  }, 600);
  setTimeout(() => {
    mark('run', JSON.stringify(calls.find(([n]) => n === 'run')?.[1]));
    mark('row', rowOf('farm')?.textContent ?? 'none');
    mark('refresh', String(document.querySelector('.btn.primary').disabled));
  }, 900);
});
</script>`;
  const dir = scratch(t);
  const file = join(dir, 'page.html');
  writeFileSync(file, page().replace('<head>', `<head>\n${bridge}`));
  const dom = execFileSync(chrome, ['--headless', '--no-sandbox', '--disable-gpu', '--virtual-time-budget=3000', '--dump-dom', `file://${file}`], { encoding: 'utf8', timeout: 60_000 });
  const data = (k) => dom.match(new RegExp(`data-${k}="([^"]*)"`))?.[1];
  assert.equal(data('farm'), 'Install ccusage');
  assert.equal(data('cold'), 'none', 'offline: no button');
  assert.equal(data('bare'), 'none', 'no npm: no button');
  assert.equal(data('dialog'), 'Install ccusage 20.0.49 on farm?');
  assert.equal(data('code'), "npm install -g 'ccusage@20.0.49'");
  assert.equal(data('asked'), '{&quot;kind&quot;:&quot;install&quot;,&quot;host&quot;:&quot;env-farm&quot;}');
  assert.equal(data('early'), '0', 'nothing runs before Confirm');
  assert.equal(data('run'), '{&quot;token&quot;:&quot;t1&quot;}');
  assert.match(data('row'), /installing ccusage…/);
  assert.equal(data('refresh'), 'true', 'Refresh is disabled while the install runs');
});
