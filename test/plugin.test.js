// The plugin worker against a fake orca and a fake ccusage, and the built page in a headless
// browser. All data is invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { page } from '../scripts/build.js';
import { fakeBin } from './fake-bin.js';
import { ccusageOutput } from './fixtures.js';

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ccusage-watch-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function worker(t, env = {}) {
  const dir = scratch(t);
  const log = join(dir, 'calls.jsonl');
  const before = { ...process.env };
  Object.assign(process.env, {
    CCUSAGE_WATCH_ORCA: fakeBin(dir, 'orca', 'fake-orca.js'),
    CCUSAGE_WATCH_CCUSAGE: fakeBin(dir, 'ccusage', 'fake-ccusage.js'),
    CCUSAGE_WATCH_POLL_MS: '50',
    CCUSAGE_WATCH_RETRY_MS: '50',
    FAKE_LOG: log,
    FAKE_STATE: join(dir, 'terminal.txt'),
    ...env,
  });
  const module = await import(`../worker.js?${Math.random()}`);
  const handlers = {};
  module.default({ panels: { handle: (name, handler) => { handlers[name] = handler; } } });
  t.after(() => {
    module.deactivate();
    process.env = before;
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
  return { module, handlers, calls, done, take };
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
  assert.equal(ccusage.length, 1);
  assert.deepEqual(ccusage[0].argv, ['daily', '--json', '--offline', '--sections', 'daily,session', '--by-agent']);
  assert.equal(ccusage[0].mode, 'local');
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
  assert.equal(calls().filter((c) => c.tool === 'ccusage').length, 1);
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
  const missing = await worker(t, { FAKE_REMOTE: 'missing' });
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
