// A host whose load takes long: a computer with a very large history. The fake ccusage answers after a
// delay, and the limits are cut to match, so no test waits for minutes. The shipped limits are tested
// too, on a clock the test moves, so a short injected limit cannot hide a short default.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { getPriority } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { EMPTY } from '../lib/config.js';
import { addDays, dayOf } from '../lib/history.js';
import { runOnHost } from '../lib/remote.js';
import { loadScript, typed } from '../lib/scripts.js';
import { createService } from '../lib/service.js';
import { fakeBin } from './fake-bin.js';
import { session } from './replay.js';
import { ORCA_VALUE_MAX, hostOf, scratch, terminals, worker } from './helpers.js';

const LOCAL = 'local:local';
const FARM = 'environment:env-farm';
// The limit of 1.5.0, and what a load on the slow host of the report took.
const OLD_LIMIT_MS = 180_000;
const SEEN_MS = 220_000;
const ago = (n) => addDays(dayOf(Date.now()), -n);
const ev = (...list) => Object.fromEntries(list.map(([day, k]) => [day, [k, 2 * k, 3 * k, 100 * k, k / 4]]));

// Time runs 120 times faster here: the shipped limit is cut by that much, and so is what a slow load
// takes. A shipped limit that is too short for the slow host fails these tests too.
const FASTER = 120;
const SLOW = Math.round(SEEN_MS / FASTER);
const OLD = OLD_LIMIT_MS / FASTER;
function shippedLimit() {
  const service = createService({ env: { HOME: '/nonexistent', PATH: '' }, orcaBin: null });
  const { timeoutMs } = service.refresh({ host: 'none' });
  service.close();
  return timeoutMs;
}

// Both hosts really run the fake ccusage: this machine as a process, the server in a fake terminal
// that goes on in the background.
async function slowHosts(t, env = {}) {
  const overrides = join(scratch(t), 'by-env.json');
  writeFileSync(overrides, '{}');
  const w = await worker(t, {
    FAKE_BY_ENV_FILE: overrides, FAKE_ASYNC: '1', FAKE_CHILD: '1',
    CCUSAGE_WATCH_TIMEOUT_MS: String(shippedLimit() / FASTER), CCUSAGE_WATCH_START_MS: '10000', ...env,
  });
  const set = {};
  const fake = (name, value) => {
    process.env[name] = value;
    for (const target of ['env-farm', 'local']) set[target] = { ...set[target], [name]: value };
    writeFileSync(overrides, JSON.stringify(set));
  };
  const file = join(w.dir, 'world.json');
  const world = { sessions: [session('old', 'claude', 'model-a', ev([ago(60), 4])), session('new', 'pi', 'model-b', ev([ago(1), 3]))] };
  const save = () => writeFileSync(file, JSON.stringify(world));
  save();
  fake('FAKE_WORLD', file);
  const loads = () => w.calls().filter((c) => c.tool === 'ccusage');
  const refresh = async (mode) => {
    const before = loads().length;
    const started = Date.now();
    w.handlers.refresh({ host: 'all', mode });
    const status = await w.done();
    return { status, calls: loads().slice(before), ms: Date.now() - started };
  };
  const caches = () => JSON.stringify([...w.stored].filter(([key]) => key !== 'attempts').sort());
  return { ...w, world, save, fake, loads, refresh, caches };
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    // A dead process that nobody has waited for yet is not running.
    return !/^\d+ \(.*\) Z/.test(existsSync(`/proc/${pid}/stat`) ? readFileSync(`/proc/${pid}/stat`, 'utf8') : '');
  } catch {
    return false;
  }
};
async function gone(calls) {
  const pids = calls.flatMap((c) => [c.pid, c.child]);
  assert.ok(pids.length && pids.every((pid) => pid > 1), 'each call named its process and its child');
  for (let i = 0; i < 100 && pids.some(alive); i += 1) await sleep(20);
  return pids.filter(alive);
}
async function until(check, what) {
  for (let i = 0; i < 400; i += 1) {
    if (check()) return;
    await sleep(20);
  }
  throw new Error(`never happened: ${what}`);
}

test('(a) (b) a first load that is slower than the old limit finishes and fills the cache; the next Refresh asks with --since', async (t) => {
  const w = await slowHosts(t, { FAKE_CCUSAGE_MS: String(SLOW) });
  w.fake('FAKE_CCUSAGE_MS', String(SLOW));
  const first = await w.refresh();
  assert.ok(first.ms > OLD, `slower than the old limit (${first.ms} ms)`);
  assert.deepEqual(first.status.hosts.map((h) => [h.state, h.cache?.mode, h.message]), [['ok', 'full', ''], ['ok', 'full', '']]);
  assert.deepEqual([...w.stored.keys()].sort(), ['cache.environment.env-farm', 'cache.local.local']);
  const next = await w.refresh();
  assert.deepEqual(next.calls.map((c) => c.argv[c.argv.indexOf('--since') + 1]), [ago(4), ago(4)], 'both hosts asked for the newest days only');
});

test('(c) Reload all history on a slow host finishes and rewrites the cache', async (t) => {
  const w = await slowHosts(t);
  await w.refresh();
  const before = w.caches();
  w.fake('FAKE_CCUSAGE_MS', String(SLOW));
  w.world.sessions.push(session('imported', 'claude', 'model-a', ev([ago(90), 9])));
  w.save();
  const reload = await w.refresh('full');
  assert.ok(reload.ms > OLD);
  assert.ok(reload.calls.every((c) => !c.argv.includes('--since')));
  assert.deepEqual(reload.status.hosts.map((h) => h.state), ['ok', 'ok']);
  assert.notEqual(w.caches(), before);
  for (const key of [LOCAL, FARM]) assert.ok(w.take(reload.status, key).days.some((d) => d.date === ago(90)), key);
});

test('(d) a slow --since answer also finishes and is merged', async (t) => {
  const w = await slowHosts(t);
  await w.refresh();
  w.fake('FAKE_CCUSAGE_MS', String(SLOW));
  w.world.sessions.push(session('today', 'claude', 'model-a', ev([ago(0), 5])));
  w.save();
  const run = await w.refresh();
  assert.ok(run.ms > OLD);
  assert.ok(run.calls.length === 2 && run.calls.every((c) => c.argv.includes('--since')));
  for (const key of [LOCAL, FARM]) {
    assert.equal(hostOf(run.status, key).cache.mode, 'incremental');
    assert.deepEqual(w.take(run.status, key).days.map((d) => d.date), [ago(60), ago(1), ago(0)], 'old days from the cache, the new one from the call');
  }
});

test('(e) Cancel during a slow load ends ccusage and its child on both hosts, and leaves the cache as it was', async (t) => {
  const w = await slowHosts(t);
  await w.refresh();
  const before = w.caches();
  w.fake('FAKE_CCUSAGE_MS', '30000');
  const known = w.loads().length;
  w.handlers.refresh({ host: 'all', mode: 'full' });
  await until(() => w.loads().length === known + 2, 'both slow loads run');
  const calls = w.loads().slice(known);
  assert.deepEqual(calls.flatMap((c) => [alive(c.pid), alive(c.child)]), [true, true, true, true], 'running before the Cancel');
  w.handlers.cancel();
  const status = await w.done();
  assert.deepEqual(status.hosts.map((h) => h.code), ['cancelled', 'cancelled']);
  assert.deepEqual(await gone(calls), [], 'no process is left');
  assert.equal(w.caches(), before);
  assert.ok(status.hosts.every((h) => h.cache.stale && h.parts > 0), 'the old numbers stay on screen');
});

test('(f) a load past the limit is stopped on both hosts and said in plain words; the cache stays, and the host may still be updated', async (t) => {
  const w = await slowHosts(t);
  await w.refresh();
  const before = w.caches();
  w.module.deactivate();
  // The same hosts and the same store, with a limit that the load passes.
  process.env.CCUSAGE_WATCH_TIMEOUT_MS = '2500';
  w.fake('FAKE_CCUSAGE_MS', '30000');
  const known = w.loads().length;
  const run = await w.refresh();
  for (const key of [LOCAL, FARM]) {
    const host = hostOf(run.status, key);
    assert.equal(host.state, 'error');
    assert.match(host.message, /^ccusage was still running on .+ after [23] s, the longest a load may take, so it was stopped$/);
    assert.match(host.cache.text, /^Showing the cache from .*; it was not changed\.$/);
    assert.ok(host.parts > 0);
    assert.equal(host.blocked, '', 'the host did answer: it is not treated as unreachable');
    assert.notEqual(host.status, 'unreachable');
  }
  assert.deepEqual(await gone(w.loads().slice(known)), [], 'no process is left');
  assert.equal(w.caches(), before);
});

test('(g) ccusage runs at low CPU priority on both hosts, full and with --since', async (t) => {
  const w = await slowHosts(t);
  const wanted = Math.min(19, getPriority() + 10);
  const first = await w.refresh();
  const second = await w.refresh();
  assert.ok(second.calls.every((c) => c.argv.includes('--since')));
  assert.deepEqual([...first.calls, ...second.calls].map((c) => c.nice), [wanted, wanted, wanted, wanted]);
});

// A folder with every program the host script needs except nice.
function withoutNice(t) {
  const dir = join(scratch(t), 'bin');
  mkdirSync(dir);
  for (const tool of ['bash', 'sh', 'env', 'gzip', 'base64', 'tr', 'fold', 'head', 'sed', 'grep', 'sleep', 'true']) {
    symlinkSync(existsSync(`/usr/bin/${tool}`) ? `/usr/bin/${tool}` : `/bin/${tool}`, join(dir, tool));
  }
  fakeBin(dir, 'ccusage', 'fake-ccusage.js');
  return dir;
}

test('(g) a host with no nice still loads, at normal priority, in the script and on this machine', async (t) => {
  const path = withoutNice(t);
  const w = await slowHosts(t, { CCUSAGE_WATCH_NICE: '', FAKE_HOST_PATH: path });
  const first = await w.refresh();
  const second = await w.refresh();
  assert.deepEqual([...first.status.hosts, ...second.status.hosts].map((h) => h.state), ['ok', 'ok', 'ok', 'ok']);
  const own = getPriority();
  assert.deepEqual([...first.calls, ...second.calls].map((c) => c.nice), [own, own, own, own]);
  assert.ok(second.calls.every((c) => c.argv.includes('--since')));
});

test('(g) low priority changes neither the exit code nor the output of ccusage', (t) => {
  const path = withoutNice(t);
  const run = (PATH, body) => {
    writeFileSync(join(path, 'ccusage'), `#!/bin/sh\n[ "$1" = --version ] && { echo 'ccusage 20.1.3'; exit 0; }\n${body}\n`, { mode: 0o755 });
    return execFileSync('/bin/bash', ['-c', typed(loadScript({ ...EMPTY }))], { env: { PATH, HOME: path }, encoding: 'utf8' });
  };
  for (const body of ['echo \'{"daily":[]}\'; echo "WARN one" >&2', 'echo boom >&2; exit 3', 'kill -9 $$']) {
    assert.equal(run(`${path}:/usr/bin:/bin`, body), run(path, body), body);
  }
  assert.match(run(`${path}:/usr/bin:/bin`, 'exit 3'), /CW_EXIT_3/);
});

test('(h) the shipped limit is far over the old one, and the page is told the limit that is used', async (t) => {
  const w = await worker(t, { FAKE_CCUSAGE: 'hang' });
  delete process.env.CCUSAGE_WATCH_TIMEOUT_MS;
  w.handlers.refresh({ host: LOCAL });
  const { timeoutMs } = w.handlers.status();
  assert.equal(timeoutMs, 30 * 60_000);
  assert.ok(timeoutMs > 5 * SEEN_MS && Number.isFinite(timeoutMs));
  assert.equal((await w.handlers['settings.get']()).loadLimitMs, timeoutMs);
  w.handlers.cancel();
  await w.done();
  // The short calls keep their short limits.
  w.handlers.check();
  assert.equal(w.handlers.status().timeoutMs, 60_000);
  w.handlers.cancel();
  await w.done();
});

test('(h) this machine, shipped limits: ccusage is left alone past the old limit and stopped at the new one', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const turn = () => new Promise((resolve) => setImmediate(resolve));
  const dir = scratch(t);
  const log = join(dir, 'calls.jsonl');
  const service = createService({
    env: {
      ...process.env, FAKE_LOG: log, FAKE_CCUSAGE: 'hang', CCUSAGE_WATCH_CCUSAGE: fakeBin(dir, 'ccusage', 'fake-ccusage.js'),
      CCUSAGE_WATCH_ORCA: fakeBin(dir, 'orca', 'fake-orca.js'),
    },
  });
  t.after(() => service.close());
  service.refresh({ host: LOCAL });
  while (!existsSync(log) || !readFileSync(log, 'utf8').includes('"tool":"ccusage"')) await turn();
  const host = () => service.status().hosts[0];
  // A stopped process is only noticed a moment later, in real time.
  const settle = async () => { for (const from = performance.now(); performance.now() - from < 400;) await turn(); };
  t.mock.timers.tick(SEEN_MS);
  await settle();
  assert.equal(host().state, 'running', 'still loading after the time the old limit stopped it');
  t.mock.timers.tick(25 * 60_000);
  await settle();
  assert.equal(host().state, 'running');
  t.mock.timers.tick(5 * 60_000);
  while (service.status().running) await turn();
  assert.match(host().message, /^ccusage was still running on this machine after 30 min, the longest a load may take, so it was stopped$/);
});

// One run on a server, on a clock that only the waits move. steps: what the terminal shows from which
// second on; failing(seconds) says whether a read fails then.
async function onClock({ steps, failing = () => false, ...options }) {
  let clock = 0;
  const verbs = [];
  const orca = async (argv) => {
    const verb = argv.slice(0, 2).join(' ');
    verbs.push(verb);
    if (verb === 'worktree ps') return { worktrees: [{ worktreeId: 'w', path: '/w', hostId: 'local', isMainWorktree: true }] };
    if (verb === 'terminal create') return { terminal: { handle: 'h' } };
    if (verb === 'terminal close') return {};
    if (failing(clock / 1000)) throw Object.assign(new Error('connection lost'), { code: 'runtime_unavailable' });
    const all = steps.filter(([at]) => clock / 1000 >= at).map(([, line]) => line);
    const from = Number(argv[argv.indexOf('--cursor') + 1]);
    return { terminal: { status: 'running', tail: all.slice(from), nextCursor: String(all.length), latestCursor: String(all.length) } };
  };
  const result = await runOnHost({
    orca, target: 'env', hostId: 'local', script: 'true', sleep: async (ms) => { clock += Math.max(ms, 1); }, now: () => clock, ...options,
  }).then((block) => ({ block }), (error) => ({ error }));
  return { ...result, seconds: Math.round(clock / 1000), verbs };
}
const shipped = async () => {
  const { LIMITS } = await import('../lib/limits.js');
  return { timeoutMs: LIMITS.loadMs, startMs: LIMITS.startMs, graceMs: LIMITS.graceMs };
};

test('(h) a server, shipped limits: an answer after the old limit is read, one that never ends is stopped at the new limit', async () => {
  const limits = await shipped();
  const answer = (at) => [[2, 'CW_BEGIN'], [at, 'CW_EXIT_0'], [at, 'CW_END']];
  for (const at of [SEEN_MS / 1000, 25 * 60]) {
    const run = await onClock({ steps: answer(at), ...limits });
    assert.equal(run.block?.exit, 0, `${run.error?.message} after ${run.seconds} s`);
    assert.equal(run.verbs.at(-1), 'terminal close');
  }
  const endless = await onClock({ steps: [[2, 'CW_BEGIN']], ...limits });
  assert.equal(endless.error.code, 'timeout');
  assert.ok(endless.error.ranMs === limits.timeoutMs && endless.seconds >= 1800 && endless.seconds < 1810, `${endless.seconds} s`);
  assert.equal(endless.verbs.at(-1), 'terminal close', 'the terminal is closed, which ends ccusage');
  // A terminal that never even starts the script is not given half an hour.
  const dead = await onClock({ steps: [], ...limits });
  assert.equal(dead.error.code, 'timeout');
  assert.equal(dead.error.ranMs, undefined);
  assert.ok(dead.seconds >= OLD_LIMIT_MS / 1000 && dead.seconds < OLD_LIMIT_MS / 1000 + 10, `${dead.seconds} s`);
});

test('a long load survives reads that fail for a while, and ends when the server stays away', async () => {
  const limits = await shipped();
  const steps = [[2, 'CW_BEGIN'], [600, 'CW_EXIT_0'], [600, 'CW_END']];
  const blip = await onClock({ steps, failing: (s) => s > 100 && s < 200, ...limits });
  assert.equal(blip.block?.exit, 0, blip.error?.message);
  const away = await onClock({ steps, failing: (s) => s > 100, ...limits });
  assert.equal(away.error.message, 'connection lost');
  assert.ok(away.seconds >= 220 && away.seconds < 240, `${away.seconds} s`);
  // Without a grace (Check, Install, Update) the first failed read ends the run, as before.
  const short = await onClock({ steps, failing: (s) => s > 100, timeoutMs: 600_000 });
  assert.ok(short.seconds < 110);
});

test('Cancel ends ccusage on a server also when the first tries to close its terminal fail', async (t) => {
  const w = await slowHosts(t, { FAKE_CCUSAGE_MS: '30000', FAKE_CLOSE_FAILS: '2' });
  w.fake('FAKE_CCUSAGE_MS', '30000');
  w.handlers.refresh({ host: FARM });
  await until(() => w.loads().length === 1, 'the slow load runs');
  w.handlers.cancel();
  await w.done();
  assert.equal(terminals(w.calls(), 'close').length, 3);
  assert.deepEqual(await gone(w.loads()), []);
});

test('a Refresh while a slow load runs, from any panel, joins it: no host is loaded twice', async (t) => {
  const w = await slowHosts(t, { FAKE_CCUSAGE_MS: String(SLOW) });
  w.fake('FAKE_CCUSAGE_MS', String(SLOW));
  assert.equal((await w.handlers['settings.get']()).running, false);
  const { job } = w.handlers.refresh({ host: 'all' });
  await until(() => w.loads().length === 2, 'both loads run');
  assert.equal((await w.handlers['settings.get']()).running, true, 'a panel that opens now learns that a load runs');
  for (const mode of ['incremental', 'full']) assert.equal(w.handlers.refresh({ host: 'all', mode }).job, job);
  await w.done();
  assert.equal(w.loads().length, 2);
});

test('while a job runs the worker calls Orca now and then, so Orca does not stop it as idle; after it, never', async (t) => {
  const w = await slowHosts(t, { FAKE_CCUSAGE_MS: '1500', CCUSAGE_WATCH_BEAT_MS: '100' });
  w.fake('FAKE_CCUSAGE_MS', '1500');
  const beats = () => w.hostCalls.filter((c) => c.method === 'storage.keys').length;
  await w.refresh();
  const during = beats();
  assert.ok(during >= 8, `${during} calls in a load of over 1.5 s`);
  await sleep(400);
  assert.equal(beats(), during, 'nothing runs between refreshes');
  // Orca stops a worker after 5 minutes without a call in either direction.
  const { LIMITS } = await import('../lib/limits.js');
  assert.ok(LIMITS.beatMs <= 120_000);
});

// Project names that barely compress: the figures of a computer with a very large history.
const largeWorld = (count) => ({
  sessions: Array.from({ length: count }, (_, i) => session(
    `${randomBytes(16).toString('hex')}`, 'claude', 'model-a', ev([ago(i % 200), 1 + (i % 7)]), `/work/demo/${randomBytes(8).toString('hex')}`,
  )),
});

test('a very large history is cached too: no value is over what Orca stores, and the next Refresh asks with --since', async (t) => {
  const w = await slowHosts(t, { FAKE_CHILD: '0' });
  Object.assign(w.world, largeWorld(9_000));
  w.save();
  const first = await w.handlers.refresh({ host: LOCAL }) && await w.done();
  assert.equal(hostOf(first, LOCAL).state, 'ok', hostOf(first, LOCAL).message);
  assert.equal(hostOf(first, LOCAL).cache.warn, '', 'cached');
  const sizes = [...w.stored.values()].map((v) => Buffer.byteLength(JSON.stringify(v)));
  assert.ok(sizes.reduce((a, b) => a + b, 0) > ORCA_VALUE_MAX, 'more than one value can hold');
  assert.ok(sizes.every((size) => size <= ORCA_VALUE_MAX));
  assert.equal(w.take(first, LOCAL).sessions.length, 9_000);
  const known = w.loads().length;
  w.handlers.refresh({ host: LOCAL });
  const second = await w.done();
  assert.ok(w.loads()[known].argv.includes('--since'));
  assert.equal(hostOf(second, LOCAL).cache.mode, 'incremental', hostOf(second, LOCAL).cache.text);
  assert.equal(w.take(second, LOCAL).sessions.length, 9_000);
  assert.deepEqual(await w.handlers['cache.clear']({ host: 'all' }), { ok: true, cleared: [LOCAL] });
  assert.deepEqual([...w.stored.keys()], [], 'Clear cache leaves no part behind');
});
