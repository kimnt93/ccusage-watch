// The cache through the worker: a fake orca and a fake ccusage that replays invented history and honours
// --since, on this machine (a direct process) and on a server (a script in an Orca terminal).
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { dayOf, addDays } from '../lib/history.js';
import { normalize } from '../lib/report.js';
import { render, session } from './replay.js';
import { hostOf, scratch, worker } from './helpers.js';

const LOCAL = 'local:local';
const FARM = 'environment:env-farm';
const today = () => dayOf(Date.now());
const ago = (n) => addDays(today(), -n);
const ev = (...list) => Object.fromEntries(list.map(([day, k]) => [day, [k, 2 * k, 3 * k, 100 * k, k / 4]]));
const round = (value) => JSON.parse(JSON.stringify(value, (key, v) => (typeof v === 'number' ? Math.round(v * 1e6) / 1e6 : v)));

function history() {
  return {
    sessions: [
      session('old', 'claude', 'model-a', ev([ago(60), 4], [ago(59), 2])),
      session('long', 'claude', 'model-a', ev([ago(30), 8], [ago(12), 4])),
      session('busy', 'codex', 'model-b', ev([ago(9), 6], [ago(1), 2])),
      session('recent', 'pi', 'model-b', ev([ago(2), 1], [ago(1), 3])),
    ],
  };
}

async function setup(t, env = {}) {
  // The fake orca reads its settings once per call from this file, so a step can change them for the
  // server (and, under 'environment', for the server list) while the worker keeps running.
  const overrides = join(scratch(t), 'by-env.json');
  writeFileSync(overrides, '{}');
  const w = await worker(t, { FAKE_BY_ENV_FILE: overrides, ...env });
  const set = {};
  // Changes a FAKE_ setting for this machine (the process itself) and for the server and orca.
  const fake = (name, value) => {
    process.env[name] = value;
    for (const target of ['env-farm', 'local', 'environment']) set[target] = { ...set[target], [name]: value };
    writeFileSync(overrides, JSON.stringify(set));
  };
  const file = join(w.dir, 'world.json');
  const world = history();
  const save = () => writeFileSync(file, JSON.stringify(world));
  save();
  fake('FAKE_WORLD', file);
  const since = () => w.calls().filter((c) => c.tool === 'ccusage').map((c) => c.argv.includes('--since') ? c.argv[c.argv.indexOf('--since') + 1] : null);
  const refresh = async (mode, host = 'all') => {
    const before = w.calls().filter((c) => c.tool === 'ccusage').length;
    w.handlers.refresh({ host, mode });
    const status = await w.done();
    const calls = w.calls().filter((c) => c.tool === 'ccusage').slice(before);
    return { status, calls, argv: calls.map((c) => c.argv) };
  };
  const caches = () => Object.fromEntries([...w.stored].filter(([key]) => key.startsWith('cache.')));
  const expected = () => normalize(render(world));
  return { ...w, world, save, refresh, since, caches, expected, fake };
}

test('first load calls everything and stores a cache per host; the next Refresh asks only for the newest days', async (t) => {
  const w = await setup(t);
  const first = await w.refresh();
  assert.deepEqual(first.argv.map((a) => a.includes('--since')), [false, false], 'no cache yet: both hosts get the plain call');
  assert.deepEqual(first.status.hosts.map((h) => h.cache.mode), ['full', 'full']);
  assert.match(first.status.hosts[0].cache.text, /First load: ccusage was asked for everything/);
  assert.deepEqual(Object.keys(w.caches()).sort(), ['cache.environment.env-farm', 'cache.local.local']);
  const keep = JSON.stringify(w.caches());

  w.world.sessions.push(session('today', 'claude', 'model-a', ev([today(), 5])));
  w.save();
  const second = await w.refresh();
  const cut = addDays(today(), -4);
  assert.deepEqual(second.argv.map((a) => a[a.indexOf('--since') + 1]), [cut, cut], 'minus the overlap and a day for time zones, on both paths');
  assert.deepEqual(second.status.hosts.map((h) => h.cache.mode), ['incremental', 'incremental']);
  assert.match(second.status.hosts[0].cache.text, /^Refreshed \d+ days? since /);
  assert.notEqual(JSON.stringify(w.caches()), keep, 'the cache was updated');
  for (const key of [LOCAL, FARM]) {
    const report = w.take(second.status, key);
    assert.deepEqual(round(report.days), round(w.expected().days), key);
    assert.equal(report.days.reduce((a, d) => Math.round(a * 100 + d.cost * 100) / 100, 0), Math.round(w.expected().days.reduce((a, d) => a + d.cost, 0) * 100) / 100);
  }
});

test('Reload all history is a full call that rebuilds the cache and shows an older day that was imported', async (t) => {
  const w = await setup(t);
  await w.refresh();
  w.world.sessions.push(session('imported', 'claude', 'model-a', ev([ago(100), 9])));
  w.save();
  const incremental = await w.refresh();
  assert.ok(incremental.argv.every((a) => a.includes('--since')));
  assert.ok(!w.take(incremental.status, LOCAL).days.some((d) => d.date === ago(100)), 'the older day is not read by an incremental call: by design');
  const reload = await w.refresh('full');
  assert.ok(reload.argv.every((a) => !a.includes('--since')), 'a full call');
  assert.match(reload.status.hosts[0].cache.text, /^All history reloaded/);
  assert.ok(w.take(reload.status, LOCAL).days.some((d) => d.date === ago(100)));
  assert.ok(w.take(reload.status, FARM).days.some((d) => d.date === ago(100)));
  const after = await w.refresh();
  assert.ok(w.take(after.status, LOCAL).days.some((d) => d.date === ago(100)), 'and the next Refresh keeps it');
});

test('Reload all history can rebuild one host and leaves the other host\'s cache alone', async (t) => {
  const w = await setup(t);
  await w.refresh();
  const farm = JSON.stringify(w.caches()['cache.environment.env-farm']);
  w.handlers.refresh({ host: LOCAL, mode: 'full' });
  const status = await w.done();
  assert.deepEqual(status.hosts.map((h) => h.key), [LOCAL]);
  assert.equal(JSON.stringify(w.caches()['cache.environment.env-farm']), farm);
});

test('(f) a change of Config, Offline or the ccusage version rebuilds the cache, and says why', async (t) => {
  const w = await setup(t);
  await w.refresh();
  const plain = await w.refresh();
  assert.ok(plain.argv.every((a) => a.includes('--since')));
  // Config: a time zone changes what ccusage reads.
  await w.handlers['config.save']({ host: LOCAL, config: { options: { timezone: 'UTC' } } });
  const config = await w.refresh();
  assert.equal(config.status.hosts.find((h) => h.key === LOCAL).cache.mode, 'full');
  assert.match(config.status.hosts.find((h) => h.key === LOCAL).cache.text, /Cache rebuilt: its Config or Offline changed/);
  assert.equal(config.status.hosts.find((h) => h.key === FARM).cache.mode, 'incremental', 'the other host is not touched');
  // Offline.
  await w.handlers['settings.set']({ offline: true });
  const offline = await w.refresh();
  assert.ok(offline.argv.every((a) => !a.includes('--since')));
  const again = await w.refresh();
  assert.ok(again.argv.every((a) => a.includes('--since') && a.includes('--offline')));
  // ccusage version: this machine and the server both notice, each in its own way.
  w.fake('FAKE_CCUSAGE_VERSION', '20.2.0');
  const updated = await w.refresh();
  assert.ok(updated.argv.every((a) => !a.includes('--since')), 'a new ccusage reads everything again');
  for (const host of updated.status.hosts) {
    assert.equal(host.cache.mode, 'full');
    assert.match(host.cache.text, /Cache rebuilt: ccusage was updated/);
    assert.equal(host.cache.ccusage, '20.2.0');
  }
  const settled = await w.refresh();
  assert.ok(settled.argv.every((a) => a.includes('--since')), 'and incremental again once the cache is of the new version');
});

test('(g) a corrupt cache is rebuilt by a full call, with a note, and replaced by a good one', async (t) => {
  const w = await setup(t);
  await w.refresh();
  const good = JSON.stringify(w.caches());
  for (const bad of ['garbage', 42, { v: 1, sha: 'x', z: 'AAAA' }, { v: 7, z: 'x', sha: 'y' }, { ...w.stored.get('cache.local.local'), z: '!!' }]) {
    w.stored.set('cache.local.local', bad);
    const run = await w.refresh();
    assert.ok(run.argv[0].every((word) => word !== '--since'), 'this machine: a full call');
    assert.ok(run.argv[1].includes('--since'), 'the server, untouched, stays incremental');
    const row = hostOf(run.status, LOCAL);
    assert.equal(row.state, 'ok');
    assert.match(row.cache.text, /Cache rebuilt: (the cache could not be read|the cache is from another version of this plugin)/);
    assert.deepEqual(round(w.take(run.status, LOCAL).days), round(w.expected().days));
  }
  assert.equal(Object.keys(w.caches()).length, 2);
  assert.ok(good.length > 100);
});

test('(h) a failed, timed-out or cancelled call leaves the cache byte for byte as it was, and the old days stay on screen', async (t) => {
  const w = await setup(t, { CCUSAGE_WATCH_TIMEOUT_MS: '1500' });
  await w.refresh();
  const before = JSON.stringify(w.caches());
  // A failure.
  w.fake('FAKE_CCUSAGE', 'fail');
  const failed = await w.refresh();
  for (const host of failed.status.hosts) {
    assert.equal(host.state, 'error');
    assert.ok(host.cache.stale, 'the old numbers are shown, and labelled');
    assert.match(host.cache.text, /Showing the cache from /);
  }
  assert.equal(JSON.stringify(w.caches()), before);
  assert.deepEqual(round(w.take(failed.status, LOCAL).days), round(w.expected().days));
  // A timeout.
  w.fake('FAKE_CCUSAGE', 'hang');
  const slow = await w.refresh();
  assert.ok(slow.status.hosts.every((h) => h.state === 'error' && h.code === 'timeout'));
  assert.equal(JSON.stringify(w.caches()), before);
  // A cancel.
  w.handlers.refresh({ host: 'all', mode: 'incremental' });
  await sleep(300);
  w.handlers.cancel();
  const cancelled = await w.done();
  assert.ok(cancelled.hosts.every((h) => h.code === 'cancelled'));
  assert.equal(JSON.stringify(w.caches()), before);
  // And a Reload all history that fails keeps it too.
  w.fake('FAKE_CCUSAGE', 'fail');
  const reload = await w.refresh('full');
  assert.ok(reload.status.hosts.every((h) => h.state === 'error'));
  assert.equal(JSON.stringify(w.caches()), before);
  // The failure is over: the next Refresh is incremental from the same cache.
  w.fake('FAKE_CCUSAGE', 'ok');
  const next = await w.refresh();
  assert.ok(next.argv.every((a) => a.includes('--since')));
});

test('(i) an incremental answer that fails its checks is not merged; the old cache is shown with a note', async (t) => {
  const w = await setup(t);
  await w.refresh();
  const before = JSON.stringify(w.caches());
  for (const tweak of ['outofrange', 'malformed', 'badtotals', 'negative', 'twice', 'future']) {
    w.fake('FAKE_TWEAK', tweak);
    const run = await w.refresh();
    for (const host of run.status.hosts) {
      assert.equal(host.state, 'ok', tweak);
      assert.equal(host.cache.mode, 'kept', tweak);
      assert.match(host.cache.text, /The new days were not used \(/, tweak);
      assert.match(host.cache.text, /Reload all history/);
    }
    assert.equal(JSON.stringify(w.caches()), before, `${tweak}: the cache is untouched`);
    assert.deepEqual(round(w.take(run.status, LOCAL).days), round(w.expected().days), `${tweak}: the numbers shown are the old, right ones`);
  }
  w.fake('FAKE_TWEAK', '');
  const clean = await w.refresh();
  assert.ok(clean.status.hosts.every((h) => h.cache.mode === 'incremental'));
});

test('an agent that was locked makes an incremental answer incomplete: it is not merged. A locked full load is shown but not cached', async (t) => {
  const w = await setup(t);
  w.fake('FAKE_CCUSAGE', 'warn');
  const first = await w.refresh(undefined, LOCAL);
  const row = hostOf(first.status, LOCAL);
  assert.equal(row.state, 'ok', row.message);
  assert.match(row.cache.warn, /not cached/);
  assert.deepEqual(row.skipped, [{ agent: 'Antigravity', reason: '1 database locked' }], 'and the page still says so');
  assert.deepEqual(w.caches(), {}, 'a load that missed an agent is never kept');
  w.fake('FAKE_CCUSAGE', 'ok');
  await w.refresh(undefined, LOCAL);
  const before = JSON.stringify(w.caches());
  w.fake('FAKE_CCUSAGE', 'warn');
  const second = await w.refresh(undefined, LOCAL);
  const kept = hostOf(second.status, LOCAL);
  assert.equal(kept.cache.mode, 'kept');
  assert.match(kept.cache.text, /Antigravity: 1 database locked/);
  assert.equal(JSON.stringify(w.caches()), before);
  assert.deepEqual(round(w.take(second.status, LOCAL).days), round(w.expected().days));
});

test('(e) a session that spans the cut, through the worker: exact where it can be, marked where it cannot', async (t) => {
  const w = await setup(t);
  await w.refresh();
  w.world.sessions.find((s) => s.id === 'long').events[today()] = [1, 2, 3, 100, 0.5];
  w.world.sessions.find((s) => s.id === 'busy').events[today()] = [3, 6, 9, 300, 0.75];
  w.save();
  const run = await w.refresh();
  const want = new Map(w.expected().sessions.map((s) => [s.id, s]));
  for (const key of [LOCAL, FARM]) {
    const rows = new Map(w.take(run.status, key).sessions.map((s) => [s.id, s]));
    assert.deepEqual(round(rows.get('long')), round(want.get('long')), 'cached last activity 12 days back: added exactly');
    assert.equal(rows.get('busy').approx, true);
    assert.ok(rows.get('busy').cost <= want.get('busy').cost + 1e-9);
    assert.equal(rows.get('old').approx, undefined);
  }
  assert.equal(run.status.hosts[0].cache.approx, 1);
  const reload = await w.refresh('full');
  assert.deepEqual(round(w.take(reload.status, LOCAL).sessions), round(w.expected().sessions));
});

test('Clear cache removes one host or all, and the next Refresh calls everything again; the info shows sizes and no data', async (t) => {
  const w = await setup(t);
  await w.refresh();
  const info = await w.handlers['cache.info']();
  assert.deepEqual(info.hosts.map((h) => h.key ?? h.host).sort(), [FARM, LOCAL]);
  for (const host of info.hosts) {
    assert.ok(host.bytes > 500 && host.days > 0 && host.sessions === 4 && host.ccusage === '20.1.3');
    assert.equal(JSON.stringify(host).includes('/work/demo'), false, 'only counts, never the rows');
  }
  assert.equal(info.rules.overlapDays, 3);
  assert.deepEqual(await w.handlers['cache.clear']({ host: FARM }), { ok: true, cleared: [FARM] });
  assert.deepEqual(Object.keys(w.caches()), ['cache.local.local']);
  const run = await w.refresh();
  assert.deepEqual(run.argv.map((a) => a.includes('--since')), [true, false]);
  assert.match(hostOf(run.status, FARM).cache.text, /First load/);
  assert.deepEqual((await w.handlers['cache.clear']({ host: 'all' })).cleared.sort(), [FARM, LOCAL]);
  assert.deepEqual(w.caches(), {});
  await assert.rejects(async () => w.handlers['cache.clear']({ host: 'nonsense' }), /bad host/);
  // Not while a load runs.
  w.fake('FAKE_CCUSAGE', 'hang');
  w.handlers.refresh({ host: 'all' });
  assert.deepEqual(await w.handlers['cache.clear']({ host: 'all' }), { ok: false, refused: 'busy' });
  w.handlers.cancel();
  await w.done();
});

test('a server that is removed from Orca takes its cache with it, but a failed server list never empties any cache', async (t) => {
  const w = await setup(t);
  await w.refresh();
  assert.equal(Object.keys(w.caches()).length, 2);
  w.fake('FAKE_LIST_FAIL', '1');
  w.handlers.refresh({ host: 'all' });
  await w.done();
  assert.equal(Object.keys(w.caches()).length, 2, 'the server list failed: nothing was dropped');
  w.fake('FAKE_LIST_FAIL', '0');
  w.fake('FAKE_ENVIRONMENTS', '[]');
  await w.refresh();
  assert.deepEqual(Object.keys(w.caches()), ['cache.local.local']);
});

test('nothing outside the plugin\'s own storage is written, and no cache call reaches a host', async (t) => {
  const w = await setup(t);
  await w.refresh();
  await w.refresh();
  const log = w.calls();
  assert.ok(log.every((c) => c.tool === 'ccusage' || c.tool === 'orca'), 'only ccusage and orca ran');
  assert.ok(log.filter((c) => c.tool === 'orca').every((c) => ['environment', 'status', 'host', 'worktree', 'terminal'].includes(c.argv[0])));
  assert.deepEqual([...w.stored.keys()].sort(), ['cache.environment.env-farm', 'cache.local.local']);
});
