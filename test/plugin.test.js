// The plugin worker against a fake orca and a fake ccusage, and the built page in a headless
// browser. All data is invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { page } from '../scripts/build.js';
import { fakeBin } from './fake-bin.js';
import { ccusageOutput } from './fixtures.js';
import { normalize } from '../lib/report.js';
import { installText } from '../lib/scripts.js';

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
  const prefix = join(dir, 'npm-prefix');
  mkdirSync(prefix);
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
    FAKE_NPM_PREFIX: prefix,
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
    const entry = status.hosts.find((h) => h.key === host);
    let text = '';
    for (let part = 0; part < entry.parts; part += 1) {
      text += handlers.take({ job: status.job, host, part }).text;
    }
    return JSON.parse(text);
  }
  return { module, handlers, calls, done, take, home, stored, prefix, host, dir };
}

const terminals = (calls, verb) => calls.filter((c) => c.tool === 'orca' && c.argv[0] === 'terminal' && c.argv[1] === verb);
const hostOf = (status, key) => status.hosts.find((h) => h.key === key);

test('nothing runs until Refresh: loading, opening and asking status start nothing', async (t) => {
  const { handlers, calls } = await worker(t);
  await sleep(300);
  assert.deepEqual(handlers.status(), { job: null, running: false });
  assert.equal(handlers.take({ job: 1, host: 'local:local' }), null);
  await sleep(200);
  assert.deepEqual(calls(), []);
});

test('Refresh loads every host, matches ccusage totals and closes every terminal it opens', async (t) => {
  const { handlers, calls, done, take } = await worker(t);
  handlers.refresh({ host: 'all' });
  const status = await done();
  assert.deepEqual(status.hosts.map((h) => [h.name, h.state]), [['this machine', 'ok'], ['farm', 'ok']]);
  assert.ok(!calls().some((c) => c.tool === 'orca' && c.argv[0] === 'host' && c.argv[1] === 'list'), 'SSH targets are never read');
  const raw = ccusageOutput();
  for (const id of ['local:local', 'environment:env-farm']) {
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
  for (const call of ccusage) assert.deepEqual(call.argv, ['daily', '--json', '--sections', 'daily,session', '--by-agent']);
  // Nothing more happens once the refresh is over.
  const settled = calls().length;
  await sleep(300);
  assert.equal(calls().length, settled);
});

test('double clicks and other panels join the running refresh instead of starting another', async (t) => {
  const { handlers, calls, done } = await worker(t);
  const first = handlers.refresh({ host: 'all' });
  const second = handlers.refresh({ host: 'all' });
  const third = handlers.refresh({ host: 'local:local' });
  assert.equal(second.job, first.job);
  assert.equal(third.job, first.job);
  await done();
  assert.equal(calls().filter((c) => c.tool === 'ccusage').length, 2);
  assert.equal(calls().filter((c) => c.argv[0] === 'host').length, 1);
  assert.equal(handlers.refresh({ host: 'local:local' }).job, first.job + 1, 'a new refresh once it is over');
});

test('a hung host times out with a message and its terminal is still closed', async (t) => {
  const { handlers, calls, done } = await worker(t, { FAKE_REMOTE: 'hang', CCUSAGE_WATCH_TIMEOUT_MS: '600' });
  handlers.refresh({ host: 'environment:env-farm' });
  const status = await done();
  assert.equal(status.hosts.length, 1);
  assert.equal(hostOf(status, 'environment:env-farm').state, 'error');
  assert.match(hostOf(status, 'environment:env-farm').message, /^farm did not answer in time/);
  assert.equal(terminals(calls(), 'create').length, 1);
  assert.equal(terminals(calls(), 'close').length, 1);
});

test('a hung local ccusage is killed at the timeout', async (t) => {
  const { handlers, done } = await worker(t, { FAKE_CCUSAGE: 'hang', CCUSAGE_WATCH_TIMEOUT_MS: '600' });
  handlers.refresh({ host: 'local:local' });
  const status = await done();
  assert.equal(hostOf(status, 'local:local').message, 'this machine did not answer in time (1 s)');
});

test('a host with no ccusage, or with no project, says so plainly', async (t) => {
  const missing = await worker(t, {}, ['npm', 'node']);
  missing.handlers.refresh({ host: 'environment:env-farm' });
  const one = await missing.done();
  assert.equal(hostOf(one, 'environment:env-farm').message, 'ccusage not installed on farm');
  assert.equal(hostOf(one, 'environment:env-farm').parts, 0);
  assert.equal(terminals(missing.calls(), 'close').length, 1);
  missing.module.deactivate();

  const empty = await worker(t, { FAKE_REMOTE: 'noproject' });
  empty.handlers.refresh({ host: 'environment:env-farm' });
  const two = await empty.done();
  assert.equal(hostOf(two, 'environment:env-farm').message, 'no project on farm to start a terminal in');
  assert.equal(terminals(empty.calls(), 'create').length, 0);
  empty.module.deactivate();

  const local = await worker(t, { CCUSAGE_WATCH_CCUSAGE: '/nonexistent/ccusage' });
  local.handlers.refresh({ host: 'local:local' });
  assert.equal(hostOf(await local.done(), 'local:local').message, 'ccusage not installed on this machine');
});

test('a locked agent database is skipped and named, never shown as zero', async (t) => {
  const { handlers, calls, done, take } = await worker(t, { FAKE_CCUSAGE: 'locked' });
  handlers.refresh({ host: 'local:local' });
  const status = await done();
  assert.equal(hostOf(status, 'local:local').state, 'ok');
  assert.deepEqual(hostOf(status, 'local:local').skipped, [{ agent: 'Antigravity', reason: 'database locked' }]);
  assert.deepEqual(take(status, 'local:local').skipped, [{ agent: 'Antigravity', reason: 'database locked' }]);
  assert.deepEqual(calls().filter((c) => c.tool === 'ccusage').map((c) => c.skipped), [false, false, true]);
});

test('a database newer ccusage skipped with a warning is shown, and the run is not repeated', async (t) => {
  const { handlers, calls, done } = await worker(t, { FAKE_CCUSAGE: 'warn' });
  handlers.refresh({ host: 'local:local' });
  const status = await done();
  assert.deepEqual(hostOf(status, 'local:local').skipped, [{ agent: 'Antigravity', reason: '1 database locked' }]);
  assert.equal(calls().filter((c) => c.tool === 'ccusage').length, 1);
});

test('results are dropped from the worker after they could be taken, and on close', async (t) => {
  const { module, handlers, done } = await worker(t);
  handlers.refresh({ host: 'local:local' });
  const status = await done();
  assert.ok(handlers.take({ job: status.job, host: 'local:local', part: 0 }));
  module.deactivate();
  assert.equal(handlers.take({ job: status.job, host: 'local:local', part: 0 }), null);
});

test('every answer to a panel stays under 1 MiB', async (t) => {
  const { handlers, done } = await worker(t);
  handlers.refresh({ host: 'local:local' });
  const status = await done();
  assert.ok(Buffer.byteLength(JSON.stringify(status)) < 1_000_000);
  const part = handlers.take({ job: status.job, host: 'local:local', part: 0 });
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
  const { handlers, calls, done, prefix } = await worker(t);
  assert.deepEqual(await handlers.preview({ kind: 'update', host: 'environment:env-farm' }), { ok: false, error: 'Refresh first, so the host is known.' });
  handlers.refresh({ host: 'all' });
  await done();
  assert.deepEqual(handlers.run({}), { refused: 'not_confirmed' });
  assert.deepEqual(handlers.run({ token: 'made-up' }), { refused: 'not_confirmed' });
  assert.deepEqual(npmCalls(calls()), [], 'nothing ran without a confirmation');

  const preview = await handlers.preview({ kind: 'update', host: 'environment:env-farm' });
  assert.equal(preview.title, 'Install ccusage 20.0.49 on farm?');
  assert.deepEqual(preview.items.map((i) => i.key), ['environment:env-farm']);
  assert.equal(preview.items[0].command, installText({ ccusage: '' }));
  assert.deepEqual(preview.skipped, []);
  const before = terminals(calls(), 'create').length;
  assert.equal(handlers.run({ token: preview.token }).kind, 'update');
  const status = await done();
  assert.equal(hostOf(status, 'environment:env-farm').state, 'ok');
  assert.equal(hostOf(status, 'environment:env-farm').message, `ccusage 20.0.49 installed on farm: npm prefix ${prefix} is writable, installed with npm install -g; ccusage --version says: ccusage 20.0.49`);
  assert.deepEqual(npmCalls(calls()).map((c) => c.argv), [['prefix', '-g'], ['install', '-g', 'ccusage@20.0.49']]);
  assert.equal(terminals(calls(), 'create').length, before + 1);
  assert.equal(terminals(calls(), 'close').length, terminals(calls(), 'create').length, 'every terminal closed');
  assert.deepEqual(handlers.run({ token: preview.token }), { refused: 'not_confirmed' }, 'a token works once');
  assert.equal(npmCalls(calls()).length, 2);
});

test('Update says plainly when npm fails', async (t) => {
  const failing = await refreshed(t, { FAKE_NPM: 'fail' });
  failing.handlers.run({ token: (await failing.handlers.preview({ kind: 'update', host: 'environment:env-farm' })).token });
  assert.equal(hostOf(await failing.done(), 'environment:env-farm').message, `npm install failed on farm (npm prefix ${failing.prefix} is writable, used npm install -g): code E404 \u00b7 404 Not Found - demo`);
});

test('Update says plainly when npm is missing', async (t) => {
  const bare = await refreshed(t, { FAKE_HOST_PATH: '/usr/bin:/bin' });
  bare.handlers.run({ token: (await bare.handlers.preview({ kind: 'update', host: 'environment:env-farm' })).token });
  assert.equal(hostOf(await bare.done(), 'environment:env-farm').message, 'npm not found on farm; nothing was installed');
});

// The fake host's PATH ends in /usr/bin:/bin; a real npm or node there would hide a missing one.
const systemHas = (tool) => ['/usr/bin', '/bin'].some((dir) => existsSync(join(dir, tool)));

test('Install is offered only where ccusage is missing and npm and node are there', async (t) => {
  const { handlers, done } = await worker(t, {}, ['npm', 'node']);
  handlers.refresh({ host: 'all' });
  const status = await done();
  assert.equal(hostOf(status, 'environment:env-farm').installable, true);
  assert.equal(hostOf(status, 'local:local').installable, false, 'loaded fine');

  const empty = await worker(t, { FAKE_REMOTE: 'noproject' }, ['npm', 'node']);
  empty.handlers.refresh({ host: 'environment:env-farm' });
  const none = hostOf(await empty.done(), 'environment:env-farm');
  assert.equal(none.message, 'no project on farm to start a terminal in');
  assert.equal(none.installable, false);
});

test('Install is not offered when the host has no npm or no node, and the row says which', async (t) => {
  if (systemHas('npm') || systemHas('node')) return t.skip('this machine has npm or node in /usr/bin or /bin');
  for (const [tools, lacks] of [[[], 'npm and node'], [['node'], 'npm'], [['npm'], 'node']]) {
    const w = await worker(t, {}, tools);
    w.handlers.refresh({ host: 'environment:env-farm' });
    const farm = hostOf(await w.done(), 'environment:env-farm');
    assert.equal(farm.message, `ccusage not installed on farm; ${lacks} not found there, so it cannot be installed from here`);
    assert.equal(farm.installable, false);
    w.module.deactivate();
  }
});

test('Install runs the confirmed npm install once, shows the version and loads that host once', async (t) => {
  const { handlers, calls, done, take, prefix } = await refreshed(t, {}, ['npm', 'node']);
  assert.deepEqual(handlers.run({ token: 'made-up' }), { refused: 'not_confirmed' });
  const preview = await handlers.preview({ kind: 'install', host: 'environment:env-farm' });
  assert.equal(preview.title, 'Install ccusage 20.0.49 on farm?');
  assert.equal(preview.items[0].command, installText({ ccusage: '' }));
  assert.match(preview.detail, /then loads each host's usage once/);
  assert.deepEqual(npmCalls(calls()), [], 'nothing ran before the confirmation');
  const loadsBefore = calls().filter((c) => c.tool === 'ccusage' && c.argv[0] === 'daily').length;

  const started = handlers.run({ token: preview.token });
  assert.equal(started.kind, 'install');
  assert.equal(handlers.refresh({ host: 'all' }).refused, 'busy', 'one job at a time');
  const status = await done();
  assert.equal(status.kind, 'install');
  assert.equal(status.hosts.length, 1);
  const farm = hostOf(status, 'environment:env-farm');
  assert.equal(farm.state, 'ok');
  assert.equal(farm.note, `ccusage 20.0.49 installed on farm: npm prefix ${prefix} is writable, installed with npm install -g; ccusage --version says: ccusage 20.0.49`);
  assert.equal(take(status, 'environment:env-farm').sessionCount, ccusageOutput().session.length);
  assert.deepEqual(npmCalls(calls()).map((c) => c.argv), [['prefix', '-g'], ['install', '-g', 'ccusage@20.0.49']]);
  assert.equal(calls().filter((c) => c.tool === 'ccusage' && c.argv[0] === 'daily').length, loadsBefore + 1, 'loaded once');
  assert.equal(terminals(calls(), 'close').length, terminals(calls(), 'create').length, 'every terminal closed');
  assert.deepEqual(handlers.run({ token: preview.token }), { refused: 'not_confirmed' }, 'a token works once');
  assert.equal(npmCalls(calls()).length, 2);
});

test('a failed Install says so and loads nothing', async (t) => {
  const { handlers, calls, done, prefix } = await refreshed(t, { FAKE_NPM: 'fail' }, ['npm', 'node']);
  const loadsBefore = calls().filter((c) => c.tool === 'ccusage').length;
  handlers.run({ token: (await handlers.preview({ kind: 'install', host: 'environment:env-farm' })).token });
  const farm = hostOf(await done(), 'environment:env-farm');
  assert.equal(farm.state, 'error');
  assert.equal(farm.message, `npm install failed on farm (npm prefix ${prefix} is writable, used npm install -g): code E404 \u00b7 404 Not Found - demo`);
  assert.equal(farm.note, '');
  assert.equal(calls().filter((c) => c.tool === 'ccusage').length, loadsBefore);
});

test('Update and Install are refused while a refresh runs, and a refresh while they run', async (t) => {
  const { handlers, calls, done } = await refreshed(t, {});
  const update = await handlers.preview({ kind: 'update', host: 'environment:env-farm' });
  const load = handlers.refresh({ host: 'environment:env-farm' });
  assert.equal(handlers.run({ token: update.token }).refused, 'busy');
  await done();
  assert.deepEqual(npmCalls(calls()), []);
  const write = handlers.run({ token: update.token });
  assert.equal(write.kind, 'update', 'the token was kept while refused as busy');
  assert.notEqual(write.job, load.job);
  assert.equal(handlers.refresh({ host: 'all' }).refused, 'busy');
  await done();
});

// ---- Install when npm's global folder is not writable ----

const asRoot = process.getuid?.() === 0;

// A folder this user cannot write, put back to normal when the test ends.
function locked(t, dir) {
  mkdirSync(dir, { recursive: true });
  chmodSync(dir, 0o555);
  t.after(() => { try { chmodSync(dir, 0o755); } catch { /* removed already */ } });
  return dir;
}

async function installOn(w, key = 'environment:env-farm', kind = 'install') {
  const preview = await w.handlers.preview({ kind, hosts: [key] });
  assert.equal(preview.ok, true, JSON.stringify(preview));
  w.handlers.run({ token: preview.token });
  return hostOf(await w.done(), key);
}

test('Install into ~/.local when npm prefix is not writable: the rule, the command, the result line, the next load', async (t) => {
  if (asRoot) return t.skip('root can write anywhere');
  const w = await worker(t, {}, ['npm', 'node']);
  const prefix = locked(t, join(w.dir, 'ro-prefix'));
  Object.assign(process.env, { FAKE_NPM_PREFIX: prefix });
  w.handlers.refresh({ host: 'all' });
  await w.done();
  const farm = await installOn(w);
  assert.equal(farm.state, 'ok');
  assert.equal(farm.fix, 'local');
  assert.equal(farm.note, `ccusage 20.0.49 installed on farm: npm prefix ${prefix} is not writable, installed to ~/.local instead; ccusage --version says: ccusage 20.0.49`);
  assert.deepEqual(npmCalls(w.calls()).map((c) => c.argv), [
    ['prefix', '-g'], ['install', '-g', '--prefix', `${w.home}/.local`, 'ccusage@20.0.49'],
  ]);
  assert.ok(existsSync(join(w.home, '.local', 'bin', 'ccusage')), 'installed under the user home only');
  assert.ok(!existsSync(join(prefix, 'lib')), 'nothing was written to the read-only prefix');
  // The install loaded the host through the same PATH: ccusage was found in ~/.local/bin.
  assert.equal(farm.parts > 0, true);
  w.handlers.refresh({ host: 'environment:env-farm' });
  assert.equal(hostOf(await w.done(), 'environment:env-farm').state, 'ok', 'the next load finds it too');
  assert.ok(!w.calls().some((c) => c.argv?.includes('sudo')));
});

test('npm global folder: each part the rule checks (prefix, lib/node_modules, bin) decides', async (t) => {
  if (asRoot) return t.skip('root can write anywhere');
  const cases = {
    'prefix itself': (dir) => { locked(t, dir); },
    'lib/node_modules': (dir) => { locked(t, join(dir, 'lib', 'node_modules')); },
    bin: (dir) => { locked(t, join(dir, 'bin')); },
  };
  for (const [what, setup] of Object.entries(cases)) {
    const w = await worker(t, {}, ['npm', 'node']);
    const prefix = join(w.dir, 'case-prefix');
    setup(prefix);
    Object.assign(process.env, { FAKE_NPM_PREFIX: prefix });
    w.handlers.refresh({ host: 'environment:env-farm' });
    await w.done();
    const farm = await installOn(w);
    assert.equal(farm.fix, 'local', `${what} not writable`);
    assert.equal(farm.state, 'ok', `${what}: ${farm.message}`);
    w.module.deactivate();
  }
});

test('Install uses npm install -g when the npm prefix is writable, and says so', async (t) => {
  const w = await worker(t, {}, ['npm', 'node']);
  w.handlers.refresh({ host: 'environment:env-farm' });
  await w.done();
  const farm = await installOn(w);
  assert.equal(farm.fix, 'global');
  assert.deepEqual(npmCalls(w.calls()).map((c) => c.argv).at(-1), ['install', '-g', 'ccusage@20.0.49']);
  assert.ok(!existsSync(join(w.home, '.local')), 'nothing under ~/.local');
});

test('a failing Install shows npm\'s real error, trimmed, and never a secret', async (t) => {
  const w = await worker(t, { FAKE_NPM: 'secret' }, ['npm', 'node']);
  w.handlers.refresh({ host: 'environment:env-farm' });
  await w.done();
  const farm = await installOn(w);
  assert.equal(farm.state, 'error');
  assert.match(farm.message, /^npm install failed on farm \(npm prefix .* is writable, used npm install -g\): code E401 · Unable to authenticate/);
  assert.match(farm.message, /_authToken=\*\*\*/);
  assert.match(farm.message, /https:\/\/\*\*\*@registry\.example/);
  for (const secret of ['npm_0123456789', 'hunter2', 'demo:']) assert.ok(!farm.message.includes(secret), `no ${secret}`);
  assert.ok(farm.message.length < 400);
  assert.equal(farm.note, '');
});

test('an EACCES that npm prints is shown as it is, with the fix that was tried', async (t) => {
  if (asRoot) return t.skip('root can write anywhere');
  // The prefix looks writable to the check but npm still fails (here: the fake is told to fail).
  const w = await worker(t, { FAKE_NPM: 'fail' }, ['npm', 'node']);
  const prefix = locked(t, join(w.dir, 'ro-prefix'));
  Object.assign(process.env, { FAKE_NPM_PREFIX: prefix });
  w.handlers.refresh({ host: 'environment:env-farm' });
  await w.done();
  const farm = await installOn(w);
  assert.equal(farm.message, `npm install failed on farm (npm prefix ${prefix} is not writable, so it tried ~/.local): code E404 · 404 Not Found - demo`);
});

test('without the fix a read-only prefix really fails with EACCES, which the message would show', async (t) => {
  if (asRoot) return t.skip('root can write anywhere');
  const dir = scratch(t);
  const prefix = locked(t, join(dir, 'ro'));
  const bin = fakeBin(dir, 'npm', 'fake-npm.js');
  const result = (() => {
    try {
      execFileSync(bin, ['install', '-g', 'ccusage@20.0.49'], { env: { ...process.env, FAKE_NPM_PREFIX: prefix }, stdio: 'pipe' });
      return '';
    } catch (error) {
      return String(error.stderr);
    }
  })();
  assert.match(result, /npm error code EACCES/);
  assert.match(result, /npm error Error: EACCES: permission denied, mkdir/);
});

// ---- Several servers at once ----

// One fake server of its own: its tools, home and npm prefix.
function server(dir, name, { tools = ['npm', 'node'], ccusage = false, ...more } = {}) {
  const base = join(dir, name);
  const bin = join(base, 'bin');
  mkdirSync(bin, { recursive: true });
  mkdirSync(join(base, 'home'));
  mkdirSync(join(base, 'prefix'));
  if (ccusage) fakeBin(bin, 'ccusage', 'fake-ccusage.js');
  if (tools.includes('npm')) fakeBin(bin, 'npm', 'fake-npm.js');
  if (tools.includes('node')) symlinkSync(process.execPath, join(bin, 'node'));
  return {
    FAKE_HOST_PATH: `${bin}:/usr/bin:/bin`, FAKE_HOME: join(base, 'home'), FAKE_NPM_BIN: bin, FAKE_NPM_PREFIX: join(base, 'prefix'),
    ...more,
  };
}

const ENVS = JSON.stringify([
  { id: 'env-farm', name: 'farm', runtimeId: 'rt-farm' },
  { id: 'env-lab', name: 'lab', runtimeId: 'rt-lab' },
  { id: 'env-cold', name: 'cold-box', runtimeId: 'rt-cold' },
  { id: 'env-slow', name: 'slow-box', runtimeId: 'rt-slow' },
]);

async function fleet(t, byEnv, env = {}) {
  const w = await worker(t, { FAKE_ENVIRONMENTS: ENVS, ...env }, ['npm', 'node']);
  const servers = Object.fromEntries(Object.entries(byEnv).map(([id, options]) => [id, server(w.dir, id, options)]));
  const file = join(w.dir, 'by-env.json');
  process.env.FAKE_BY_ENV_FILE = file;
  const save = () => writeFileSync(file, JSON.stringify(servers));
  save();
  const set = (id, change) => {
    servers[id] = { ...servers[id], ...change };
    save();
  };
  return { ...w, servers, set };
}

test('a batch: one confirmation lists every host and its command; unreachable hosts are skipped with the reason', async (t) => {
  const f = await fleet(t, {
    'env-farm': {}, 'env-lab': { FAKE_NPM: 'fail' }, 'env-cold': { FAKE_REMOTE: 'noproject' },
    'env-slow': { FAKE_REMOTE: 'hang' },
  }, { CCUSAGE_WATCH_TIMEOUT_MS: '1500' });
  f.handlers.refresh({ host: 'all' });
  const loaded = await f.done();
  assert.deepEqual(['env-farm', 'env-lab', 'env-cold', 'env-slow'].map((id) => hostOf(loaded, `environment:${id}`).blocked), [
    '', '', 'no project folder to start a terminal in', 'did not answer at the last Refresh',
  ]);
  assert.equal(hostOf(loaded, 'local:local').blocked, '');

  const preview = await f.handlers.preview({ kind: 'update', hosts: 'all' });
  assert.deepEqual(preview.items.map((i) => i.name), ['this machine', 'farm', 'lab']);
  assert.deepEqual(preview.skipped, [
    { key: 'environment:env-cold', name: 'cold-box', reason: 'no project folder to start a terminal in' },
    { key: 'environment:env-slow', name: 'slow-box', reason: 'did not answer at the last Refresh' },
  ]);
  assert.equal(preview.title, 'Install ccusage 20.0.49 on 3 hosts?');
  for (const item of preview.items) assert.equal(item.command, installText({ ccusage: '' }));
  assert.deepEqual(npmCalls(f.calls()), [], 'nothing ran before the confirmation');
  assert.equal(terminals(f.calls(), 'create').length, 3, 'only the load opened terminals (farm, lab, slow-box; this machine runs directly)');

  const started = f.handlers.run({ token: preview.token });
  assert.equal(started.kind, 'update');
  assert.equal(f.handlers.refresh({ host: 'all' }).refused, 'busy', 'the one-job guard holds for the whole batch');
  assert.equal(f.handlers.run({ token: (await f.handlers.preview({ kind: 'update', hosts: ['local:local'] })).token }).refused, 'busy');
  const status = await f.done();
  const by = Object.fromEntries(status.hosts.map((h) => [h.name, [h.state, h.message]]));
  assert.equal(by['this machine'][0], 'ok');
  assert.equal(by.farm[0], 'ok');
  assert.equal(by.lab[0], 'error');
  assert.match(by.lab[1], /^npm install failed on lab \(.*\): code E404/);
  assert.deepEqual(by['cold-box'], ['skipped', 'no project folder to start a terminal in']);
  assert.deepEqual(by['slow-box'], ['skipped', 'did not answer at the last Refresh']);
  assert.equal(npmCalls(f.calls()).filter((c) => c.argv[0] === 'install').length, 3, 'one install per touched host');
  assert.equal(terminals(f.calls(), 'close').length, terminals(f.calls(), 'create').length, 'every terminal closed');
});

test('Install in a batch only touches hosts where ccusage is missing and npm and node are there', async (t) => {
  const f = await fleet(t, {
    'env-farm': {}, 'env-lab': { ccusage: true }, 'env-cold': { tools: [] }, 'env-slow': {},
  });
  f.handlers.refresh({ host: 'all' });
  await f.done();
  const none = await f.handlers.preview({ kind: 'install', hosts: ['environment:env-lab'] });
  assert.equal(none.ok, false);
  assert.match(none.error, /lab \(ccusage is already there; use Update ccusage in Config\)/);
  const preview = await f.handlers.preview({ kind: 'install', hosts: 'all' });
  assert.deepEqual(preview.items.map((i) => i.name), ['farm', 'slow-box']);
  assert.deepEqual(preview.skipped.map((s) => [s.name, s.reason]), [
    ['this machine', 'ccusage is already there; use Update ccusage in Config'],
    ['lab', 'ccusage is already there; use Update ccusage in Config'],
    ['cold-box', 'npm or node was not found there, so it cannot be installed from here'],
  ]);
  f.handlers.run({ token: preview.token });
  const status = await f.done();
  assert.deepEqual(status.hosts.map((h) => [h.name, h.state]), [
    ['farm', 'ok'], ['slow-box', 'ok'], ['this machine', 'skipped'], ['lab', 'skipped'], ['cold-box', 'skipped'],
  ]);
  for (const name of ['farm', 'slow-box']) {
    const host = status.hosts.find((h) => h.name === name);
    assert.ok(host.note.startsWith(`ccusage 20.0.49 installed on ${name}`), 'the install result is kept as the note');
    assert.ok(host.parts > 0, 'and each host was loaded once');
  }
});

test('a slow host in a batch never holds the others, and has its own limit', async (t) => {
  const f = await fleet(t, { 'env-farm': {}, 'env-lab': {}, 'env-cold': {}, 'env-slow': {} },
    { CCUSAGE_WATCH_WRITE_TIMEOUT_MS: '2500' });
  f.handlers.refresh({ host: 'all' });
  await f.done();
  f.set('env-slow', { FAKE_REMOTE: 'hang' });
  const preview = await f.handlers.preview({ kind: 'update', hosts: ['environment:env-farm', 'environment:env-slow', 'environment:env-lab'] });
  f.handlers.run({ token: preview.token });
  const started = Date.now();
  let early = null;
  while (!early) {
    const status = f.handlers.status();
    if (hostOf(status, 'environment:env-farm')?.state === 'ok' && hostOf(status, 'environment:env-lab')?.state === 'ok') early = status;
    await sleep(25);
  }
  assert.ok(Date.now() - started < 2000, 'the good hosts finish while the slow one still waits');
  assert.equal(hostOf(early, 'environment:env-slow').state, 'running');
  assert.equal(early.running, true);
  const status = await f.done();
  assert.equal(hostOf(status, 'environment:env-slow').state, 'error');
  assert.equal(hostOf(status, 'environment:env-slow').message, 'slow-box did not answer in time (3 s)');
  assert.equal(hostOf(status, 'environment:env-farm').state, 'ok');
  assert.equal(terminals(f.calls(), 'close').length, terminals(f.calls(), 'create').length);
});

test('Cancel stops a running batch: the hosts still working end as cancelled, the finished ones stay done', async (t) => {
  const f = await fleet(t, { 'env-farm': {}, 'env-lab': {}, 'env-cold': {}, 'env-slow': {} });
  f.handlers.refresh({ host: 'all' });
  await f.done();
  f.set('env-slow', { FAKE_REMOTE: 'hang' });
  const preview = await f.handlers.preview({ kind: 'update', hosts: ['environment:env-farm', 'environment:env-slow'] });
  f.handlers.run({ token: preview.token });
  while (hostOf(f.handlers.status(), 'environment:env-farm')?.state !== 'ok') await sleep(25);
  assert.equal(f.handlers.cancel().cancelling, true);
  const status = await f.done();
  assert.equal(hostOf(status, 'environment:env-farm').state, 'ok');
  assert.equal(hostOf(status, 'environment:env-slow').state, 'error');
  assert.equal(hostOf(status, 'environment:env-slow').message, 'slow-box: cancelled');
  assert.equal(hostOf(status, 'environment:env-slow').code, 'cancelled');
  assert.equal(terminals(f.calls(), 'close').length, terminals(f.calls(), 'create').length);
});

test('a batch refuses hosts that are not listed, bad keys and anything unconfirmed', async (t) => {
  const f = await fleet(t, { 'env-farm': {}, 'env-lab': {}, 'env-cold': {}, 'env-slow': {} });
  assert.deepEqual(await f.handlers.preview({ kind: 'update', hosts: 'all' }), { ok: false, error: 'Refresh first, so the host is known.' });
  f.handlers.refresh({ host: 'all' });
  await f.done();
  await assert.rejects(f.handlers.preview({ kind: 'update', hosts: ['environment:x; rm -rf /'] }), /bad host/);
  await assert.rejects(f.handlers.preview({ kind: 'update', hosts: [] }), /bad host/);
  const gone = await f.handlers.preview({ kind: 'update', hosts: ['environment:env-nothing'] });
  assert.equal(gone.ok, false);
  assert.match(gone.error, /Orca does not list it now/);
  assert.deepEqual(f.handlers.run({ token: 'made-up' }), { refused: 'not_confirmed' });
  assert.deepEqual(npmCalls(f.calls()), []);
});

test('Config saved for several hosts is stored once under each host key, all or none', async (t) => {
  const f = await fleet(t, { 'env-farm': {}, 'env-lab': {}, 'env-cold': {}, 'env-slow': {} });
  f.handlers.refresh({ host: 'all' });
  await f.done();
  const items = [
    { host: 'environment:env-farm', config: { ccusage: 'ccusage', folder: '', skip: ['pi'] } },
    { host: 'environment:env-lab', config: { ccusage: '/opt/demo/ccusage', folder: '', skip: [] } },
  ];
  const bad = await f.handlers['config.save']({ items: [...items, { host: 'environment:env-cold', config: { ccusage: '`id`' } }] });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /^cold-box: ccusage command/);
  assert.equal((await f.handlers['config.get']({ host: 'environment:env-farm' })).config.ccusage, '', 'nothing was stored');
  const saved = await f.handlers['config.save']({ items });
  assert.deepEqual(saved.saved, ['environment:env-farm', 'environment:env-lab']);
  assert.deepEqual((await f.handlers['config.get']({ host: 'environment:env-farm' })).config.skip, ['pi']);
  assert.equal((await f.handlers['config.get']({ host: 'environment:env-lab' })).config.ccusage, '/opt/demo/ccusage');
  assert.deepEqual((await f.handlers['config.get']({ host: 'environment:env-cold' })).config.skip, [], 'a host not in the batch is untouched');
  assert.deepEqual(f.stored.get('hosts')['environment:env-farm'], { ccusage: 'ccusage', folder: '', skip: ['pi'] });
});

test('Config is checked before it is stored, and a skipped agent is left out of the load', async (t) => {
  const { handlers, calls, done, take, stored } = await worker(t);
  for (const config of [{ folder: '/srv/$(id)' }, { skip: ['nope'] }, { ccusage: '`id`' }]) {
    assert.equal((await handlers['config.save']({ host: 'local:local', config })).ok, false, JSON.stringify(config));
  }
  assert.equal(stored.size, 0);
  await assert.rejects(() => handlers['config.save']({ host: '--x', config: {} }));
  assert.equal((await handlers['config.save']({ host: 'local:local', config: { skip: ['antigravity'], tz: 'UTC', env: { PATH: '/tmp' } } })).ok, true);
  assert.deepEqual(stored.get('hosts'), { 'local:local': { ccusage: '', folder: '', skip: ['antigravity'] } }, 'fields 1.0.1 no longer has are not stored');
  const got = await handlers['config.get']({ host: 'local:local' });
  assert.deepEqual(got.config.skip, ['antigravity']);
  assert.equal(got.version, '20.0.49');
  handlers.refresh({ host: 'local:local' });
  const status = await done();
  assert.deepEqual(take(status, 'local:local').skipped, [{ agent: 'antigravity', reason: 'left out in Config' }]);
  assert.deepEqual(calls().filter((c) => c.tool === 'ccusage').map((c) => c.skipped), [true]);
});

test('Offline adds --offline to the next load on every host; off (the default) leaves it out', async (t) => {
  const { handlers, calls, done, stored } = await worker(t);
  assert.deepEqual(await handlers['settings.get'](), { offline: false, metric: 'cost', by: 'machine' }, 'the defaults');
  assert.deepEqual(await handlers['settings.set']({ offline: true }), { ok: true, settings: { offline: true, metric: 'cost', by: 'machine' } });
  assert.deepEqual(stored.get('settings'), { offline: true, metric: 'cost', by: 'machine' });
  handlers.refresh({ host: 'all' });
  assert.equal((await done()).offline, true);
  const on = calls().filter((c) => c.tool === 'ccusage');
  assert.equal(on.length, 2);
  for (const call of on) assert.equal(call.argv.at(-1), '--offline');

  assert.equal((await handlers['settings.set']({ offline: false })).ok, true);
  handlers.refresh({ host: 'all' });
  assert.equal((await done()).offline, false);
  const off = calls().filter((c) => c.tool === 'ccusage').slice(2);
  assert.equal(off.length, 2);
  for (const call of off) assert.ok(!call.argv.includes('--offline'));
});

test('settings take only known values, Offline cannot change while a job runs, and a failed read means the defaults', async (t) => {
  const { handlers, done, stored } = await worker(t);
  for (const bad of [{ offline: 'true' }, { offline: 1 }, { offline: null }, { metric: 'tokens ' }, { by: 'host' }, { metric: {} }]) {
    await assert.rejects(() => handlers['settings.set'](bad), /must be/, JSON.stringify(bad));
  }
  assert.equal(stored.has('settings'), false);
  assert.deepEqual(await handlers['settings.set']({ metric: 'tokens', by: 'model' }), { ok: true, settings: { offline: false, metric: 'tokens', by: 'model' } });
  handlers.refresh({ host: 'local:local' });
  assert.deepEqual(await handlers['settings.set']({ offline: true }), { ok: false, refused: 'busy', settings: { offline: false, metric: 'tokens', by: 'model' } });
  assert.equal((await handlers['settings.set']({ by: 'harness' })).ok, true, 'the chart switches still work during a load');
  await done();
  assert.equal(stored.get('settings').offline, false);
  stored.set('settings', { offline: 'yes', metric: 'bytes', by: 'harness' });
  assert.deepEqual(await handlers['settings.get'](), { offline: false, metric: 'cost', by: 'harness' }, 'anything unexpected is the default');

  const { createService } = await import('../lib/service.js');
  const broken = createService({ storage: { get: async () => { throw new Error('storage down'); }, set: async () => {} } });
  t.after(() => broken.close());
  assert.deepEqual(await broken.settingsGet(), { offline: false, metric: 'cost', by: 'machine' });
  await assert.rejects(() => broken.settingsSet({ colour: 'red' }), /unknown setting/);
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
  handlers.refresh({ host: 'local:local' });
  const status = await done();
  let text = '';
  for (let part = 0; part < status.hosts[0].parts; part += 1) text += handlers.take({ job: status.job, host: 'local:local', part }).text;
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

test('the page only reads the stored switches on open, and disables Refresh and Offline while one runs', async (t) => {
  const chrome = findChrome();
  if (!chrome) return t.skip('no headless Chrome');
  const bridge = `<script>
let calls = [];
let sent = null;
window.orca = { plugin: { request: async (name, input) => {
  calls.push(name);
  if (name === 'settings.get') return { offline: true, metric: 'cost', by: 'machine' };
  if (name === 'settings.set') { sent = input; return { ok: true, settings: { offline: input.offline, metric: 'cost', by: 'machine' } }; }
  return { job: 1, running: true, startedAt: 1, hosts: [{ key: 'local:local', id: 'local', name: 'this machine', state: 'running', parts: 0 }], known: [] };
} } };
const offline = () => document.querySelector('.switch input');
addEventListener('load', () => setTimeout(() => {
  document.body.dataset.before = calls.join(',');
  document.body.dataset.stored = String(offline().checked);
  offline().click();
}, 500));
addEventListener('load', () => setTimeout(() => {
  document.body.dataset.sent = JSON.stringify(sent);
  document.body.dataset.after = String(offline().checked);
  const button = document.querySelector('.btn.primary');
  button.click();
  button.click();
  setTimeout(() => {
    const now = document.querySelector('.btn.primary');
    document.body.dataset.refreshes = String(calls.filter((c) => c === 'refresh').length);
    document.body.dataset.disabled = String(now.disabled);
    document.body.dataset.label = now.textContent;
    document.body.dataset.spin = String(!!now.querySelector('.spin'));
    document.body.dataset.switch = String(offline().disabled);
  }, 300);
}, 700));
</script>`;
  const dir = scratch(t);
  const file = join(dir, 'page.html');
  writeFileSync(file, page().replace('<head>', `<head>\n${bridge}`));
  const dom = execFileSync(chrome, ['--headless', '--no-sandbox', '--disable-gpu', '--virtual-time-budget=2000', '--dump-dom', `file://${file}`], { encoding: 'utf8', timeout: 60_000 });
  assert.match(dom, /data-before="settings.get"/, 'nothing but the stored switches is read on open');
  assert.match(dom, /data-stored="true"/);
  assert.match(dom, /data-sent="\{&quot;offline&quot;:false\}"/);
  assert.match(dom, /data-after="false"/);
  assert.match(dom, /data-switch="true"/, 'Offline is disabled while a load runs');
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
  for (const host of ['local:local', 'environment:env-farm']) {
    texts[host] = '';
    for (let part = 0; part < hostOf(status, host).parts; part += 1) texts[host] += handlers.take({ job: status.job, host, part }).text;
  }
  const config = await handlers['config.get']({ host: 'environment:env-farm' });
  const preview = {
    ok: true, token: 't1', kind: 'update', title: 'Install ccusage 20.0.49 on farm?', detail: 'demo', skipped: [],
    items: [{ key: 'environment:env-farm', name: 'farm', command: 'npm install -g \'ccusage@20.0.49\' <img src=x onerror="window.pwned=1">' }],
  };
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
  if (name === 'settings.set') { calls.push(JSON.stringify(input)); return { ok: true, settings: { offline: false, metric: 'cost', by: 'machine', ...input } }; }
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
    mark('pressed', [...document.querySelectorAll('.seg button[aria-pressed="true"]')].map((b) => b.textContent).join('/'));
    button('Tokens').click();
    button('Harness').click();
    mark('harness', document.querySelector('.legend')?.textContent ?? 'none');
    mark('label2', document.querySelector('.chart-head .label')?.textContent);
    mark('saved', calls.filter((c) => c.startsWith('{')).join(' '));
    document.querySelector('.bars .col').dispatchEvent(new MouseEvent('mouseenter'));
    const tip = document.querySelector('.tooltip:not([hidden])');
    mark('htip', tip?.textContent ?? 'none');
    const plot = document.querySelector('.plot').getBoundingClientRect();
    const box = tip.getBoundingClientRect();
    mark('inside', box.left >= plot.left - 0.5 && box.right <= plot.right + 0.5);
    button('Cost').click();
    button('Machine').click();
    const [hostSelect, rangeSelect] = document.querySelectorAll('.controls select');
    rangeSelect.value = '30d'; rangeSelect.dispatchEvent(new Event('change'));
    tab('Sessions').click();
    const [h2, r2] = document.querySelectorAll('.controls select');
    mark('sessions', h2.value + '/' + r2.value);
    h2.value = 'environment:env-farm'; h2.dispatchEvent(new Event('change'));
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
  assert.match(data('tip'), /^Nov 2026Cost \$8\.50Tokens 3\.0kMachineInputOutputCache writeCache readTokensCost(farm|this machine)/);
  assert.doesNotMatch(data('tip'), /null|undefined|NaN/);
  assert.match(data('tip'), /Tokens include 14 that ccusage counts in the total but in no kind/);
  assert.equal(data('pressed'), 'Cost/Machine', 'the defaults');
  assert.match(data('harness'), /claude.*codex/s);
  assert.equal(data('label2'), 'Tokens by harness');
  assert.equal(data('saved'), '{&quot;metric&quot;:&quot;tokens&quot;} {&quot;by&quot;:&quot;harness&quot;}');
  assert.match(data('htip'), /Harness.*claude/s);
  assert.equal(data('inside'), 'true', 'the tooltip stays inside the chart');
  assert.deepEqual(data('legend').match(/farm|this machine/g).sort(), ['farm', 'this machine']);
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
    { key: 'environment:env-farm', id: 'env-farm', name: 'farm', kind: 'environment', state: 'error', message: 'ccusage not installed on farm', installable: true, skipped: [], parts: 0, refreshedAt: 1 },
    { key: 'environment:env-cold', id: 'env-cold', name: 'cold-box', kind: 'environment', state: 'error', message: 'cold-box did not answer in time (180 s)', installable: false, skipped: [], parts: 0, refreshedAt: 1 },
    { key: 'environment:env-bare', id: 'env-bare', name: 'bare', kind: 'environment', state: 'error', message: 'ccusage not installed on bare; npm not found there, so it cannot be installed from here', installable: false, skipped: [], parts: 0, refreshedAt: 1 },
  ];
  const status = { job: 1, kind: 'load', running: false, startedAt: 1, finishedAt: 2, known: hosts.map(({ key, id, name, kind }) => ({ key, id, name, kind })), hosts };
  const preview = {
    ok: true, token: 't1', kind: 'install', title: 'Install ccusage 20.0.49 on farm?', detail: 'demo', skipped: [],
    items: [{ key: 'environment:env-farm', name: 'farm', command: "npm install -g 'ccusage@20.0.49'" }],
  };
  const installing = { job: 2, kind: 'install', running: true, startedAt: 3, finishedAt: null, known: status.known, timeoutMs: 600000, hosts: [{ ...hosts[0], state: 'running', startedAt: Date.now(), message: '', installable: false }] };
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
    mark('ticks', document.querySelectorAll('.host input[type=checkbox]').length);
    mark('early', calls.filter(([n]) => n === 'run').length);
    [...document.querySelectorAll('.dialog button')].find((b) => b.textContent === 'Confirm').click();
  }, 600);
  setTimeout(() => {
    mark('run', JSON.stringify(calls.find(([n]) => n === 'run')?.[1]));
    mark('row', document.querySelector('.batch')?.textContent ?? 'none');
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
  assert.equal(data('cold'), 'none', 'a host that did not answer: no button');
  assert.equal(data('bare'), 'none', 'no npm: no button');
  assert.equal(data('dialog'), 'Install ccusage 20.0.49 on farm?');
  assert.equal(data('code'), "npm install -g 'ccusage@20.0.49'");
  assert.equal(data('asked'), '{&quot;kind&quot;:&quot;install&quot;,&quot;hosts&quot;:[&quot;environment:env-farm&quot;]}');
  assert.equal(data('early'), '0', 'nothing runs before Confirm');
  assert.equal(data('run'), '{&quot;token&quot;:&quot;t1&quot;}');
  assert.match(data('row'), /Install ccusage · 1 host · running.*farm.*running.*installing… \d+ s of 600 s/);
  assert.equal(data('refresh'), 'true', 'Refresh is disabled while the install runs');
});

test('the page acts on several servers: All and per-server boxes, one batch confirmation, per-host results, nothing clickable while it runs', async (t) => {
  const chrome = findChrome();
  if (!chrome) return t.skip('no headless Chrome');
  const row = (key, name, extra = {}) => ({
    key, id: key.split(':')[1], name, kind: key.startsWith('local') ? 'local' : 'environment', state: 'ok', code: 'ok', message: '',
    blocked: '', installable: false, skipped: [], parts: 0, startedAt: 1, refreshedAt: 2, ...extra,
  });
  const hosts = [
    row('local:local', 'this machine'),
    row('environment:env-farm', 'farm'),
    row('environment:env-lab', 'lab', { state: 'error', code: 'missing', message: 'ccusage not installed on lab', installable: true }),
    row('environment:env-cold', 'cold-box', { state: 'error', code: 'no_project', message: 'no project on cold-box to start a terminal in', blocked: 'no project folder to start a terminal in' }),
  ];
  const known = hosts.map(({ key, id, name, kind }) => ({ key, id, name, kind, also: [] }));
  const load = { job: 1, kind: 'load', running: false, startedAt: 1, finishedAt: 2, timeoutMs: 180000, known, warning: '', hosts };
  const items = hosts.slice(0, 3).map(({ key, name }) => ({ key, name, command: installText({ ccusage: '' }) }));
  const preview = {
    ok: true, token: 't9', kind: 'update', title: 'Install ccusage 20.0.49 on 3 hosts?', detail: 'demo', items,
    skipped: [{ key: hosts[3].key, name: 'cold-box', reason: hosts[3].blocked }],
  };
  const results = [
    { ...hosts[0], state: 'ok', message: 'ccusage 20.0.49 installed on this machine: npm prefix /usr is writable, installed with npm install -g; ccusage --version says: ccusage 20.0.49' },
    { ...hosts[1], state: 'error', code: 'failed', message: 'npm install failed on farm (npm prefix /usr is not writable, so it tried ~/.local): code E404 · 404 Not Found' },
    { ...hosts[2], state: 'running', code: '', message: '', startedAt: Date.now() - 4000 },
    { ...hosts[3], state: 'skipped', code: 'skipped', message: hosts[3].blocked },
  ];
  const running = { job: 2, kind: 'update', running: true, startedAt: 3, finishedAt: null, timeoutMs: 600000, known, warning: '', hosts: results };
  const configs = {
    'local:local': { host: 'local:local', config: { ccusage: 'ccusage', folder: '', skip: ['pi'] }, detected: { ccusage: 'ccusage', folders: ['/srv/demo/a'] } },
    'environment:env-farm': { host: 'environment:env-farm', config: { ccusage: 'ccusage', folder: '', skip: [] }, detected: { ccusage: 'ccusage', folders: ['/srv/demo/b'] } },
    'environment:env-lab': { host: 'environment:env-lab', config: { ccusage: '/opt/demo/ccusage', folder: '', skip: ['pi'] }, detected: { ccusage: 'ccusage', folders: [] } },
  };
  for (const c of Object.values(configs)) Object.assign(c, { agents: ['claude', 'codex', 'pi'], version: '20.0.49' });
  const answers = JSON.stringify({ load, running, preview, configs }).replace(/</g, '\\u003c');
  const bridge = `<script>
const { load, running, preview, configs } = ${answers};
const calls = [];
let now = load;
window.orca = { plugin: { request: async (name, input) => {
  calls.push([name, input]);
  if (name === 'config.get') return configs[input.host];
  if (name === 'config.save') return { ok: true, config: input.items[0].config, saved: input.items.map((i) => i.host) };
  if (name === 'preview') return preview;
  if (name === 'run') { now = running; return running; }
  if (name === 'settings.get') return { offline: false, metric: 'cost', by: 'machine' };
  return now;
} } };
const mark = (k, v) => { document.body.dataset[k] = String(v); };
const button = (text) => [...document.querySelectorAll('button')].find((b) => b.textContent.startsWith(text));
const boxes = () => [...document.querySelectorAll('.servers input[type=checkbox]')];
const rowBox = (name) => [...document.querySelectorAll('.servers .host')].find((li) => li.querySelector('.name').textContent === name).querySelector('input');
const click = (el) => el.click();
addEventListener('load', () => {
  button('Refresh').click();
  setTimeout(() => {
    mark('boxes', boxes().length);
    mark('colddisabled', rowBox('cold-box').disabled);
    mark('coldtitle', rowBox('cold-box').title);
    mark('skipbadge', [...document.querySelectorAll('.badge')].map((b) => b.textContent).find((x) => x.startsWith('skipped for changes')) ?? 'none');
    mark('before', document.querySelector('.picker .muted').textContent);
    click(rowBox('farm'));
  }, 300);
  setTimeout(() => {
    mark('one', document.querySelector('.picker .muted').textContent);
    mark('allindeterminate', boxes()[0].indeterminate);
    click(boxes()[0]);
  }, 500);
  setTimeout(() => {
    mark('all', document.querySelector('.picker .muted').textContent);
    mark('allchecked', boxes()[0].checked + '/' + boxes()[0].indeterminate);
    mark('coldstill', rowBox('cold-box').checked);
    button('Config').click();
  }, 700);
  setTimeout(() => {
    mark('cfgtitle', document.querySelector('.config h2').textContent);
    mark('cfggets', calls.filter(([n]) => n === 'config.get').map(([, i]) => i.host).join(','));
    const ccusage = document.querySelector('input[name=ccusage]');
    mark('mixedplaceholder', ccusage.placeholder + '/' + ccusage.value + '/' + ccusage.dataset.mixed);
    mark('agents', ['claude', 'codex', 'pi'].map((a) => { const b = document.querySelector('input[name="agent:' + a + '"]'); return b.checked + ':' + b.indeterminate; }).join(' '));
    const folder = document.querySelector('input[name=folder]');
    folder.value = '/srv/demo/shared';
    document.querySelector('input[name="agent:claude"]').checked = false;
    document.querySelector('.cgrid').dispatchEvent(new Event('submit', { cancelable: true }));
  }, 1000);
  setTimeout(() => {
    mark('saved', JSON.stringify(calls.find(([n]) => n === 'config.save')?.[1].items.map((i) => [i.host, i.config.ccusage, i.config.folder, i.config.skip.join('+')])));
    mark('note', document.querySelector('.config .note')?.textContent ?? 'none');
    button('Update ccusage').click();
  }, 1300);
  setTimeout(() => {
    mark('asked', JSON.stringify(calls.find(([n]) => n === 'preview')?.[1]));
    mark('dtitle', document.querySelector('.dialog .dtitle').textContent);
    mark('dhosts', [...document.querySelectorAll('.dialog .dhost .name')].map((n) => n.textContent).join('|'));
    mark('dcmds', document.querySelectorAll('.dialog .dhost pre').length);
    mark('dskipped', document.querySelector('.dialog .dskipped')?.textContent ?? 'none');
    mark('early', calls.filter(([n]) => n === 'run').length);
    button('Confirm').click();
  }, 1600);
  setTimeout(() => {
    mark('runs', JSON.stringify(calls.filter(([n]) => n === 'run').map(([, i]) => i)));
    mark('lines', [...document.querySelectorAll('.batch .result')].map((li) => li.querySelector('.name').textContent + '=' + li.querySelector('.badge').textContent).join('|'));
    mark('failedline', document.querySelector('.batch .result[data-state=error] .msg').textContent);
    mark('runningline', document.querySelector('.batch .result[data-state=running] .msg').textContent);
    mark('skippedline', document.querySelector('.batch .result[data-state=skipped] .msg').textContent);
    mark('title', document.querySelector('.batch h2').textContent);
    mark('disabled', [...boxes(), button('Refresh') ?? button('Refreshing'), button('Install ccusage on selected'), button('Update ccusage'), button('Save')].map((e) => e?.disabled).join(','));
    mark('cancel', button('Cancel')?.textContent ?? 'none');
  }, 1900);
});
</script>`;
  const dir = scratch(t);
  const file = join(dir, 'page.html');
  writeFileSync(file, page().replace('<head>', `<head>\n${bridge}`));
  const dom = execFileSync(chrome, ['--headless', '--no-sandbox', '--disable-gpu', '--virtual-time-budget=5000', '--dump-dom', `file://${file}`], { encoding: 'utf8', timeout: 60_000 });
  const data = (k) => dom.match(new RegExp(`data-${k}="([^"]*)"`))?.[1]?.replaceAll('&quot;', '"').replaceAll('&amp;', '&');
  assert.equal(data('boxes'), '5', 'All plus one box per server');
  assert.equal(data('colddisabled'), 'true', 'a server with no project folder cannot be ticked');
  assert.match(data('coldtitle'), /Not selectable: no project folder/);
  assert.equal(data('skipbadge'), 'skipped for changes: no project folder to start a terminal in');
  assert.equal(data('before'), '0 of 3 selected');
  assert.equal(data('one'), '1 of 3 selected');
  assert.equal(data('allindeterminate'), 'true');
  assert.equal(data('all'), '3 of 3 selected');
  assert.equal(data('allchecked'), 'true/false');
  assert.equal(data('coldstill'), 'false', 'All never ticks a server that cannot be changed');
  assert.equal(data('cfgtitle'), 'Config for 3 servers: this machine, farm, lab');
  assert.equal(data('cfggets'), 'local:local,environment:env-farm,environment:env-lab');
  assert.equal(data('mixedplaceholder'), 'differs//1');
  assert.equal(data('agents'), 'true:false true:false false:true', 'pi is left out on some servers only');
  assert.deepEqual(JSON.parse(data('saved')), [
    ['local:local', 'ccusage', '/srv/demo/shared', 'claude+pi'],
    ['environment:env-farm', 'ccusage', '/srv/demo/shared', 'claude'],
    ['environment:env-lab', '/opt/demo/ccusage', '/srv/demo/shared', 'claude+pi'],
  ]);
  assert.equal(data('note'), 'Saved for 3 servers. It is used from the next Refresh, Install or Update.');
  assert.equal(data('asked'), '{"kind":"update","hosts":"all"}', 'with every selectable server ticked the worker lists the rest as skipped');
  assert.equal(data('dtitle'), 'Install ccusage 20.0.49 on 3 hosts?');
  assert.equal(data('dhosts'), 'this machine|farm|lab');
  assert.equal(data('dcmds'), '3', 'the command of every host');
  assert.match(data('dskipped'), /Skipped, not touched \(1\)cold-box: no project folder to start a terminal in/);
  assert.equal(data('early'), '0', 'nothing runs before Confirm');
  assert.equal(data('runs'), '[{"token":"t9"}]', 'one confirmation for the batch');
  assert.equal(data('lines'), 'this machine=done|farm=failed|lab=running|cold-box=skipped');
  assert.match(data('failedline'), /^npm install failed on farm \(npm prefix \/usr is not writable, so it tried ~\/\.local\): code E404/);
  assert.match(data('runningline'), /^updating… \d+ s of 600 s$/);
  assert.equal(data('skippedline'), 'no project folder to start a terminal in');
  assert.equal(data('title'), 'Update ccusage · 3 hosts · running');
  assert.equal(data('disabled'), 'true,true,true,true,true,true,true,true,true', 'every box and button is disabled while the batch runs');
  assert.equal(data('cancel'), 'Cancel');
});

test('a slow host never holds the others: each loads on its own, within its own time limit', async (t) => {
  const { handlers, calls, done, take } = await worker(t, { FAKE_REMOTE: 'hang', CCUSAGE_WATCH_TIMEOUT_MS: '1500' });
  const started = Date.now();
  handlers.refresh({ host: 'all' });
  let partial = null;
  for (let i = 0; i < 200 && !partial; i += 1) {
    const status = handlers.status();
    if (status.running && hostOf(status, 'local:local')?.state === 'ok') partial = status;
    else await sleep(20);
  }
  assert.ok(partial, 'this machine is done while the hung server still loads');
  assert.equal(hostOf(partial, 'environment:env-farm').state, 'running');
  assert.ok(hostOf(partial, 'environment:env-farm').startedAt > 0);
  assert.equal(partial.timeoutMs, 1500);
  assert.equal(take(partial, 'local:local').sessionCount, ccusageOutput().session.length, 'its result can be taken already');
  const status = await done();
  const elapsed = Date.now() - started;
  assert.match(hostOf(status, 'environment:env-farm').message, /^farm did not answer in time \([12] s\)$/);
  assert.ok(elapsed < 1500 + 3000, `the whole Refresh ends soon after one host's limit (${elapsed} ms)`);
  assert.equal(terminals(calls(), 'create').length, 1);
  assert.equal(terminals(calls(), 'close').length, 1, 'the timed-out terminal is closed');
});

test('Cancel stops a running load, closes its terminal and keeps what already came in', async (t) => {
  const { handlers, calls, done } = await worker(t, { FAKE_REMOTE: 'hang', CCUSAGE_WATCH_TIMEOUT_MS: '60000' });
  assert.equal(handlers.cancel().running, false, 'nothing to cancel before a Refresh');
  handlers.refresh({ host: 'all' });
  for (let i = 0; i < 200 && !terminals(calls(), 'create').length; i += 1) await sleep(20);
  for (let i = 0; i < 200 && hostOf(handlers.status(), 'local:local')?.state !== 'ok'; i += 1) await sleep(20);
  const started = Date.now();
  assert.equal(handlers.cancel().cancelling, true);
  const status = await done();
  assert.ok(Date.now() - started < 3000, 'a cancel ends the load at once');
  assert.equal(hostOf(status, 'environment:env-farm').message, 'farm: cancelled');
  assert.equal(hostOf(status, 'local:local').state, 'ok', 'a host already in is kept');
  assert.equal(terminals(calls(), 'close').length, 1, 'the cancelled terminal is closed');
  assert.equal(handlers.cancel().refused, 'nothing_to_cancel', 'nothing left to cancel');
  assert.equal(handlers.refresh({ host: 'all' }).job, status.job + 1, 'Refresh works again');
});

test('a hung local ccusage is killed by Cancel', async (t) => {
  const { handlers, done } = await worker(t, { FAKE_CCUSAGE: 'hang', CCUSAGE_WATCH_TIMEOUT_MS: '60000' });
  handlers.refresh({ host: 'local:local' });
  await sleep(300);
  handlers.cancel();
  const status = await done();
  assert.equal(hostOf(status, 'local:local').message, 'this machine: cancelled');
});

test('the nodes are this machine and the saved Orca servers, each once, never the SSH targets', async (t) => {
  const environments = [
    { id: 'env-a', name: 'farm', runtimeId: 'rt-farm' },
    { id: 'env-a', name: 'farm', runtimeId: 'rt-farm' },
    { id: 'env-b', name: 'farm-again', runtimeId: 'rt-farm' },
    { id: 'env-me', name: 'me-as-server', runtimeId: 'rt-self' },
    { id: 'env-lab', name: 'farm', runtimeId: 'rt-lab' },
  ];
  const { handlers, calls, done } = await worker(t, {
    FAKE_ENVIRONMENTS: JSON.stringify(environments), FAKE_SELF: 'rt-self', FAKE_MACHINE: 'dev-box',
  });
  handlers.refresh({ host: 'all' });
  const status = await done();
  assert.deepEqual(status.known.map((h) => [h.key, h.name, h.also]), [
    ['local:local', 'dev-box', ['me-as-server']],
    ['environment:env-a', 'farm', ['farm-again']],
    ['environment:env-lab', 'farm (2)', []],
  ]);
  assert.deepEqual(status.hosts.map((h) => h.key), status.known.map((h) => h.key));
  assert.equal(terminals(calls(), 'create').length, 2, 'each server is read once, and this machine is not read again as a server');
  assert.ok(!calls().some((c) => c.tool === 'orca' && c.argv.join(' ').startsWith('host list')));
});

test('the page shows each host once, drops hosts no longer listed, shows partial results and can cancel', async (t) => {
  const chrome = findChrome();
  if (!chrome) return t.skip('no headless Chrome');
  const text = JSON.stringify({ ...normalize(ccusageOutput()), skipped: [] });
  const row = (key, name, kind, state = 'ok') => ({
    key, id: key.split(':')[1], name, kind, state, message: state === 'error' ? `${name} did not answer in time (180 s)` : '',
    skipped: [], parts: state === 'ok' ? 1 : 0, startedAt: 1, refreshedAt: state === 'running' ? null : 2,
  });
  const status = (job, running, hosts) => ({
    job, kind: 'load', running, cancelling: false, startedAt: 1, finishedAt: running ? null : 3, timeoutMs: 180000,
    known: hosts.map(({ key, id, name, kind }) => ({ key, id, name, kind, also: [] })), warning: '', hosts,
  });
  const first = status(1, false, [row('local:local', 'this machine', 'local'), row('environment:env-old', 'box', 'environment'), row('environment:env-1', 'server', 'environment')]);
  // A server was removed and paired again (a new id), and a second server has the same name.
  const loading = status(2, true, [row('local:local', 'this machine', 'local'), row('environment:env-new', 'box', 'environment', 'error'),
    row('environment:env-1', 'server', 'environment', 'running'), row('environment:env-2', 'server (2)', 'environment', 'running')]);
  const answers = JSON.stringify({ first, loading, text }).replace(/</g, '\\u003c');
  const bridge = `<script>
const { first, loading, text } = ${answers};
const calls = [];
let now = first;
window.orca = { plugin: { request: async (name) => {
  calls.push(name);
  if (name === 'take') return { part: 0, parts: 1, text };
  if (name === 'settings.get') return { offline: false, metric: 'cost', by: 'machine' };
  if (name === 'cancel') { now = { ...loading, cancelling: true }; return now; }
  return now;
} } };
const mark = (k, v) => { document.body.dataset[k] = String(v); };
const names = () => [...document.querySelectorAll('.host .name')].map((n) => n.textContent).join('|');
const cancel = () => [...document.querySelectorAll('button')].find((b) => b.textContent.startsWith('Cancel'));
addEventListener('load', () => {
  document.querySelector('.btn.primary').click();
  setTimeout(() => {
    mark('before', names());
    mark('nocancel', String(!cancel()));
    now = loading;
    document.querySelector('.btn.primary').click();
  }, 300);
  setTimeout(() => {
    mark('rows', names());
    mark('options', [...document.querySelector('label.field select').options].map((o) => o.value).join('|'));
    mark('legend', [...document.querySelectorAll('.legend .item')].map((n) => n.textContent).join('|'));
    mark('loadingrow', document.querySelectorAll('.host')[2]?.textContent ?? 'none');
    mark('chart', String(Boolean(document.querySelector('.bars'))));
    cancel().click();
  }, 600);
  setTimeout(() => {
    mark('cancelled', calls.filter((c) => c === 'cancel').length);
    mark('cancelbutton', cancel()?.textContent + '/' + cancel()?.disabled);
  }, 900);
});
</script>`;
  const dir = scratch(t);
  const file = join(dir, 'page.html');
  writeFileSync(file, page().replace('<head>', `<head>\n${bridge}`));
  const dom = execFileSync(chrome, ['--headless', '--no-sandbox', '--disable-gpu', '--virtual-time-budget=3000', '--dump-dom', `file://${file}`], { encoding: 'utf8', timeout: 60_000 });
  const data = (k) => dom.match(new RegExp(`data-${k}="([^"]*)"`))?.[1];
  assert.equal(data('before'), 'this machine|box|server');
  assert.equal(data('nocancel'), 'true', 'no Cancel when nothing loads');
  assert.equal(data('rows'), 'this machine|box|server|server (2)', 'the removed server is gone and no row repeats');
  assert.equal(data('options'), 'all|local:local|environment:env-new|environment:env-1|environment:env-2');
  assert.equal(data('legend'), 'server|this machine', 'the removed host\'s data is dropped; a host still loading keeps its last result');
  assert.match(data('loadingrow'), /loading… \d+ s of 180 s/);
  assert.equal(data('chart'), 'true', 'what came in is shown while others still load');
  assert.equal(data('cancelled'), '1');
  assert.equal(data('cancelbutton'), 'Cancelling…/true');
});
