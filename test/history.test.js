// The history cache, without a host: a replay of ccusage over invented history is read in full, then
// refreshed with `--since`, and the merged cache is compared with a full call to the cent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { EMPTY } from '../lib/config.js';
import {
  FULL_MAX_AGE_DAYS, HistoryError, MAX_DAYS, addDays, checkIncremental, cleanRecord, configHash, createHistory, dayOf,
  decode, encode, fromFull, mergeIncremental, plan, storageKey, toReport,
} from '../lib/history.js';
import { normalize } from '../lib/report.js';
import { render, session } from './replay.js';

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 11, 20, 10, 0);
const HOST = 'environment:pc-1';
const base = { host: HOST, config: EMPTY, offline: false, version: '20.1.3' };

// events helper: [[day, cost]] -> tokens that follow from the cost, so figures are easy to read.
const ev = (...list) => Object.fromEntries(list.map(([day, k]) => [day, [k, 2 * k, 3 * k, 100 * k, k / 4]]));

function world() {
  return {
    sessions: [
      session('old-1', 'claude', 'model-a', ev(['2026-10-01', 4], ['2026-10-02', 2])),
      session('span-exact', 'claude', 'model-a', ev(['2026-12-05', 8], ['2026-12-12', 4])),
      session('span-approx', 'codex', 'model-b', ev(['2026-12-10', 6], ['2026-12-18', 2])),
      session('inside', 'pi', 'model-b', ev(['2026-12-17', 1], ['2026-12-19', 3])),
      session('quiet', 'claude', 'model-a', ev(['2026-12-18', 5])),
    ],
  };
}

const full = (w, now = T0) => fromFull(normalize(render(w)), { ...base, now });
const fresh = (w) => toReport(full(w));

// What a Refresh at `now` does with the cache `record` over the world `w`.
function refresh(record, w, now, { config = EMPTY, offline = false } = {}) {
  const decision = plan({ read: { record }, config, offline, now });
  assert.equal(decision.mode, 'incremental', decision.why);
  const raw = render(w, { since: decision.since });
  checkIncremental(raw, { since: decision.since, today: dayOf(now) });
  return { ...mergeIncremental(record, normalize(raw), { since: decision.since, ...base, now }), since: decision.since };
}

// Costs are floats added in different orders: compare to a millionth of a cent, everything else exactly.
const round = (value) => JSON.parse(JSON.stringify(value, (key, v) => (typeof v === 'number' ? Math.round(v * 1e6) / 1e6 : v)));
const cents = (days) => days.reduce((a, d) => a + Math.round(d.cost * 100), 0);

test('--since window: a day is the cache day minus the safety overlap, and a Config floor wins when later', () => {
  const record = full(world());
  assert.equal(record.meta.through, '2026-12-20');
  assert.deepEqual(plan({ read: { record }, config: EMPTY, offline: false, now: T0 }), { mode: 'incremental', since: '2026-12-16' });
  const floored = plan({ read: { record }, config: EMPTY, offline: false, now: T0, since: '2026-12-18' });
  assert.equal(floored.since, '2026-12-18');
  const lower = plan({ read: { record }, config: EMPTY, offline: false, now: T0, since: '2026-10-01' });
  assert.equal(lower.since, '2026-12-16', 'a floor older than the window changes nothing');
});

test('(a) a normal new day is appended and the totals equal a full call to the cent', () => {
  const w = world();
  const record = full(w);
  w.sessions.push(session('today', 'claude', 'model-a', ev(['2026-12-21', 7])));
  w.sessions.find((s) => s.id === 'quiet').events['2026-12-21'] = [1, 2, 3, 100, 0.25];
  const next = refresh(record, w, T0 + DAY);
  const want = fresh(w);
  assert.deepEqual(round(next.record.days), round(want.days));
  assert.equal(cents(next.record.days), cents(want.days));
  assert.equal(next.refreshed, fresh(w).days.filter((d) => d.date >= '2026-12-16').length, 'every day with usage from the 16th on');
  assert.equal(next.since, '2026-12-16');
  assert.deepEqual(round(toReport(next.record).totals), round(want.totals));
  assert.equal(next.record.meta.through, '2026-12-21');
  assert.equal(next.record.meta.fullAt, T0, 'the last full load stays the last full load');
});

test('(b) an overlap day whose numbers changed is replaced, not added', () => {
  const w = world();
  const record = full(w);
  w.sessions.find((s) => s.id === 'quiet').events['2026-12-18'] = [50, 100, 150, 5000, 12.5];
  const next = refresh(record, w, T0 + DAY);
  assert.deepEqual(round(next.record.days), round(fresh(w).days));
  const day = next.record.days.find((d) => d.date === '2026-12-18');
  assert.equal(day.input, fresh(w).days.find((d) => d.date === '2026-12-18').input, 'the new figure, not the old one plus the new');
  assert.ok(day.input > 50 && day.input < 60);
});

test('(c) a day deleted inside the overlap is gone, with the session that only lived on it', () => {
  const w = world();
  const record = full(w);
  assert.ok(record.days.some((d) => d.date === '2026-12-18'));
  w.sessions = w.sessions.filter((s) => s.id !== 'quiet');
  delete w.sessions.find((s) => s.id === 'span-approx').events['2026-12-18'];
  const next = refresh(record, w, T0 + DAY);
  assert.deepEqual(round(next.record.days), round(fresh(w).days));
  assert.ok(!next.record.days.some((d) => d.date === '2026-12-18'));
  assert.ok(!next.record.sessions.some((s) => s.id === 'quiet'));
});

test('(d) an older day that was imported appears only after Reload all history', () => {
  const w = world();
  const record = full(w);
  w.sessions.push(session('imported', 'claude', 'model-a', ev(['2026-09-15', 9])));
  const next = refresh(record, w, T0 + DAY);
  const want = fresh(w);
  assert.ok(!next.record.days.some((d) => d.date === '2026-09-15'), 'incremental does not see it: by design');
  assert.ok(want.days.some((d) => d.date === '2026-09-15'));
  assert.deepEqual(round(next.record.days), round(want.days.filter((d) => d.date !== '2026-09-15')));
  // Reload all history is a full call: plan(force) says so, and the result is the whole truth.
  assert.deepEqual(plan({ read: { record: next.record }, force: true, config: EMPTY, offline: false, now: T0 }), { mode: 'full', why: 'requested' });
  const reloaded = full(w, T0 + DAY);
  assert.deepEqual(round(reloaded.days), round(want.days));
  assert.equal(reloaded.meta.fullAt, T0 + DAY);
});

test('(e) a session that spans the cut: exact where the cache shows it, a marked lower bound where it cannot', () => {
  const w = world();
  const record = full(w);
  // The cache was made on the 20th, so the next call starts on the 16th. Grow two sessions and start one.
  w.sessions.find((s) => s.id === 'span-exact').events['2026-12-21'] = [1, 2, 3, 100, 0.5];
  w.sessions.find((s) => s.id === 'span-approx').events['2026-12-21'] = [3, 6, 9, 300, 0.75];
  w.sessions.push(session('born', 'pi', 'model-b', ev(['2026-12-21', 2])));
  const next = refresh(record, w, T0 + DAY);
  assert.equal(next.since, '2026-12-16');
  const want = new Map(fresh(w).sessions.map((s) => [s.id, s]));
  const got = new Map(next.record.sessions.map((s) => [s.id, s]));
  // span-exact: cached last activity is the 12th, more than two days before the cut (the 16th): cached row + new row, exact.
  assert.deepEqual(round({ ...got.get('span-exact'), approx: undefined }), round({ ...want.get('span-exact'), approx: undefined }));
  assert.equal(got.get('span-exact').approx, undefined);
  // born: new in the call, whole.
  assert.deepEqual(round(got.get('born')), round(want.get('born')));
  // quiet and inside: listed by the call, last activity unchanged or whole in the call: kept as they were.
  for (const id of ['quiet', 'inside', 'old-1']) assert.deepEqual(round(got.get(id)), round(want.get(id)), id);
  // span-approx: active on the 18th (inside the range) and again on the 21st; the part before the cut is not known.
  const a = got.get('span-approx');
  const truth = want.get('span-approx');
  assert.equal(a.approx, true, 'marked');
  assert.equal(a.last, truth.last);
  for (const key of ['input', 'output', 'cacheWrite', 'cacheRead', 'total', 'cost']) {
    assert.ok(a[key] <= truth[key] + 1e-9, `${key} never over the true figure`);
    assert.ok(a[key] >= record.sessions.find((s) => s.id === 'span-approx')[key], `${key} never under the cached figure`);
  }
  assert.ok(a.cost < truth.cost, 'it is a lower bound here, and says so');
  assert.equal(next.approx, 1);
  // The days are exact all the same, and Reload all history makes the session exact again.
  assert.deepEqual(round(next.record.days), round(fresh(w).days));
  assert.equal(full(w, T0 + DAY).sessions.find((s) => s.id === 'span-approx').approx, undefined);
});

test('a session that stays marked is still marked after more quiet refreshes, and exact once it is old enough', () => {
  const w = world();
  let record = full(w);
  w.sessions.find((s) => s.id === 'span-approx').events['2026-12-21'] = [3, 6, 9, 300, 0.75];
  record = refresh(record, w, T0 + DAY).record;
  assert.equal(record.sessions.find((s) => s.id === 'span-approx').approx, true);
  record = refresh(record, w, T0 + 2 * DAY).record;
  assert.equal(record.sessions.find((s) => s.id === 'span-approx').approx, true, 'unchanged last activity: the cached row stays, mark and all');
  w.sessions.find((s) => s.id === 'span-approx').events['2026-12-30'] = [1, 1, 1, 1, 0.5];
  record = refresh(record, w, T0 + 10 * DAY).record;
  const row = record.sessions.find((s) => s.id === 'span-approx');
  assert.equal(row.approx, true, 'its cached row was already a lower bound: adding to it keeps it one');
  assert.ok(row.cost <= fresh(w).sessions.find((s) => s.id === 'span-approx').cost + 1e-9);
});

test('random histories: every day equals a full call, every unmarked session equals it, every marked one is a lower bound', () => {
  let seed = 7;
  const random = () => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed / 2_147_483_648;
  };
  for (let round_ = 0; round_ < 25; round_ += 1) {
    const w = { sessions: [] };
    const date = (offset) => addDays('2026-12-20', offset);
    for (let i = 0; i < 12; i += 1) {
      const events = {};
      const start = -Math.floor(random() * 40);
      const length = 1 + Math.floor(random() * 8);
      for (let d = 0; d < length; d += 1) if (start + d <= 0 && random() < 0.7) events[date(start + d)] = [1 + Math.floor(random() * 9), 2, 3, 100, Math.round(random() * 400) / 100];
      if (Object.keys(events).length) w.sessions.push(session(`s${round_}-${i}`, ['claude', 'codex', 'pi'][i % 3], `m${i % 4}`, events));
    }
    let record = full(w);
    let now = T0;
    for (let step = 0; step < 6; step += 1) {
      now += Math.floor(random() * 4) * DAY + 3_600_000;
      const today = dayOf(now);
      for (const s of w.sessions) {
        if (random() >= 0.4) continue;
        const more = [2, 2, 2, 200, Math.round(random() * 300) / 100];
        s.events[today] = (s.events[today] ?? [0, 0, 0, 0, 0]).map((value, i) => value + more[i]);
      }
      if (random() < 0.3) w.sessions.push(session(`n${round_}-${step}`, 'claude', 'm1', { [today]: [1, 1, 1, 100, 1.25] }));
      // A day that grows later than the session's last one: more usage, as a real session gets it.
      const day = addDays(today, -Math.floor(random() * 3));
      if (random() < 0.3 && w.sessions.length) {
        const s = w.sessions[Math.floor(random() * w.sessions.length)];
        if (day > Object.keys(s.events).sort().at(-1)) s.events[day] = [5, 5, 5, 500, 2.5];
      }
      record = refresh(record, w, now).record;
      const want = fresh(w);
      assert.deepEqual(round(record.days), round(want.days), `round ${round_} step ${step}`);
      const wantSessions = new Map(want.sessions.map((s) => [s.id, s]));
      assert.deepEqual([...record.sessions.map((s) => s.id)].sort(), [...wantSessions.keys()].sort(), 'same sessions');
      for (const row of record.sessions) {
        const truth = wantSessions.get(row.id);
        if (row.approx) {
          for (const key of ['input', 'output', 'cacheWrite', 'cacheRead', 'total', 'cost']) assert.ok(row[key] <= truth[key] + 1e-9, `${row.id} ${key}`);
        } else {
          assert.deepEqual(round({ ...row }), round({ ...truth }), `${row.id}`);
        }
      }
    }
  }
});

test('(f) a change of what ccusage reads, a new ccusage version, an age or a missing cache all mean a full load', () => {
  const record = full(world());
  const ok = { read: { record }, config: EMPTY, offline: false, now: T0 };
  assert.equal(plan(ok).mode, 'incremental');
  assert.deepEqual(plan({ ...ok, offline: true }), { mode: 'full', why: 'config' });
  for (const options of [{ timezone: 'UTC' }, { since: '2026-01-01' }, { until: '2026-12-01' }, { mode: 'calculate' }, { config: '/etc/x.json' }]) {
    assert.deepEqual(plan({ ...ok, config: { ...EMPTY, options } }), { mode: 'full', why: 'config' }, JSON.stringify(options));
  }
  assert.deepEqual(plan({ ...ok, config: { ...EMPTY, skip: ['pi'] } }), { mode: 'full', why: 'config' });
  assert.deepEqual(plan({ ...ok, config: { ...EMPTY, dirs: { claude: '/srv/x' } } }), { mode: 'full', why: 'config' });
  assert.deepEqual(plan({ ...ok, config: { ...EMPTY, folder: '/srv/y' } }), { mode: 'full', why: 'config' });
  assert.equal(plan({ ...ok, config: { ...EMPTY, ccusage: '/opt/ccusage' } }).why, 'config');
  // What does not change the numbers does not rebuild the cache.
  assert.equal(plan({ ...ok, config: { ...EMPTY, options: { order: 'desc', singleThread: true, telemetryOff: true, logLevel: '0' } } }).mode, 'incremental');
  assert.equal(configHash(EMPTY, false), configHash({ ...EMPTY, options: { order: 'desc' } }, false));
  assert.deepEqual(plan({ ...ok, now: T0 + (FULL_MAX_AGE_DAYS + 1) * DAY }), { mode: 'full', why: 'old' });
  assert.equal(plan({ ...ok, now: T0 + (FULL_MAX_AGE_DAYS - 1) * DAY }).mode, 'incremental');
  assert.deepEqual(plan({ ...ok, now: T0 - 5 * DAY }), { mode: 'full', why: 'clock' });
  assert.deepEqual(plan({ read: { record: null, why: 'missing' }, config: EMPTY, offline: false, now: T0 }), { mode: 'full', why: 'missing' });
  assert.deepEqual(plan({ read: { record: null, why: 'unreadable' }, config: EMPTY, offline: false, now: T0 }), { mode: 'full', why: 'unreadable' });
  assert.deepEqual(plan({ read: { record: null, why: 'schema' }, config: EMPTY, offline: false, now: T0 }), { mode: 'full', why: 'schema' });
});

test('(g) a corrupt, foreign or hostile cache value reads as unreadable and never throws', () => {
  const stored = encode(full(world()));
  assert.ok(decode(stored, HOST).record, 'the good one reads');
  assert.equal(decode(null, HOST).why, 'missing');
  for (const bad of [
    'text', 42, [], {}, { v: 1 }, { ...stored, z: stored.z.slice(0, -40) }, { ...stored, sha: '0'.repeat(64) },
    { ...stored, z: `${stored.z.slice(0, 100)}!!!${stored.z.slice(100)}` }, { ...stored, z: 7 },
  ]) assert.equal(decode(bad, HOST).record, null, JSON.stringify(bad)?.slice(0, 60));
  assert.equal(decode({ ...stored, v: 2 }, HOST).why, 'schema', 'another schema version');
  assert.equal(decode(stored, 'environment:pc-2').record, null, 'a cache of another host is refused');
  const sign = (text) => {
    const z = gzipSync(Buffer.from(text)).toString('base64');
    return { v: 1, bytes: text.length, sha: createHash('sha256').update(z).digest('hex'), z };
  };
  const good = JSON.parse(JSON.stringify(full(world())));
  const attacks = [
    '{"schema":1', 'null', '[]', '{"__proto__":{"polluted":1}}',
    JSON.stringify({ ...good, days: [{ ...good.days[0], cost: -1 }] }),
    JSON.stringify({ ...good, days: [{ ...good.days[0], cost: 'NaN' }] }),
    JSON.stringify({ ...good, days: [{ ...good.days[0], date: '2026-02-31' }] }),
    JSON.stringify({ ...good, days: [{ ...good.days[0], models: { 'a': [1] } }] }),
    JSON.stringify({ ...good, days: [{ ...good.days[0], models: JSON.parse('{"__proto__":[1,2]}') }] }),
    JSON.stringify({ ...good, days: [good.days[0], good.days[0]] }),
    JSON.stringify({ ...good, sessions: [{ ...good.sessions[0], id: '' }] }),
    JSON.stringify({ ...good, sessions: [{ ...good.sessions[0], project: 'x'.repeat(301) }] }),
    JSON.stringify({ ...good, sessions: [{ ...good.sessions[0], agents: ['__proto__'] }] }),
    JSON.stringify({ ...good, meta: { ...good.meta, config: 'zz' } }),
    JSON.stringify({ ...good, meta: { ...good.meta, fullAt: good.meta.fetchedAt + 1 } }),
    JSON.stringify({ ...good, meta: { ...good.meta, ccusage: '$(id)' } }),
    JSON.stringify({ ...good, key: 'local:local' }),
    JSON.stringify({ ...good, days: Array.from({ length: MAX_DAYS + 1 }, (_, i) => ({ ...good.days[0], date: addDays('2000-01-01', i) })) }),
    JSON.stringify({ ...good, sessionCount: -1 }),
  ];
  for (const text of attacks) assert.equal(decode(sign(text), HOST).record, null, text.slice(0, 80));
  assert.equal(({}).polluted, undefined, 'nothing reached Object.prototype');
  // A gzip bomb is cut at the size limit instead of filling memory.
  const bomb = gzipSync(Buffer.alloc(120 * 1024 * 1024, 32)).toString('base64');
  assert.equal(decode({ v: 1, bytes: 1, sha: createHash('sha256').update(bomb).digest('hex'), z: bomb }, HOST).record, null);
  // The strict reader rebuilds objects: an unknown field does not survive.
  const extra = { ...good, sneaky: { run: 'x' }, days: [{ ...good.days[0], evil: 1 }] };
  const clean = cleanRecord(extra, HOST);
  assert.equal(clean.sneaky, undefined);
  assert.equal(clean.days[0].evil, undefined);
});

test('(i) an incremental answer with a day out of range or malformed is refused before anything is merged', () => {
  const w = world();
  const now = T0 + DAY;
  const since = '2026-12-17';
  const raw = () => JSON.parse(JSON.stringify(render(w, { since })));
  const check = (mutate) => checkIncremental(mutate(raw()), { since, today: dayOf(now) });
  assert.doesNotThrow(() => check((r) => r));
  const refused = (mutate, pattern) => assert.throws(() => check(mutate), (error) => error instanceof HistoryError && pattern.test(error.message));
  refused((r) => { r.daily.unshift({ ...r.daily[0], period: '2020-01-01' }); return r; }, /before the requested start/);
  refused((r) => { r.daily[0].period = '2026-13-45'; return r; }, /not a real date/);
  refused((r) => { r.daily[0].period = 'yesterday'; return r; }, /not a real date/);
  refused((r) => { r.daily.push({ ...r.daily[0], period: '2099-01-01' }); r.totals.totalCost += r.daily.at(-1).totalCost; return r; }, /after the last day/);
  refused((r) => { r.daily.push({ ...r.daily[0] }); return r; }, /twice/);
  refused((r) => { r.daily[0].totalCost = -1; return r; }, /plain non-negative/);
  refused((r) => { r.daily[0].totalCost = null; return r; }, /plain non-negative/);
  refused((r) => { r.daily[0].inputTokens = '5'; return r; }, /plain non-negative/);
  refused((r) => { r.totals.totalCost += 1; return r; }, /do not add up/);
  refused((r) => { r.totals.totalTokens -= 10; return r; }, /do not add up/);
  refused((r) => { delete r.totals; return r; }, /no totals/);
  refused((r) => ({ session: [] }), /no daily rows/);
  refused((r) => { r.daily[0].totalTokens = 0; return r; }, /less than their parts|do not add up/);
  refused((r) => { r.session[0].metadata.lastActivity = '2020-01-01T00:00:00.000Z'; return r; }, /not active in the requested range/);
  refused((r) => { r.session[0].metadata.lastActivity = 'whenever'; return r; }, /no last activity/);
  refused((r) => { delete r.session[0].period; return r; }, /no id/);
  // An until in Config bounds the last day: a day after it is refused too.
  assert.throws(() => checkIncremental(raw(), { since, until: '2026-12-18', today: dayOf(now) }), HistoryError);
});

test('a refused answer is never merged: the record the caller keeps is the one it had', () => {
  const w = world();
  const record = full(w);
  const before = JSON.stringify(record);
  const raw = render(w, { since: '2026-12-16' });
  raw.daily.unshift({ ...raw.daily[0], period: '2019-12-31' });
  assert.throws(() => checkIncremental(raw, { since: '2026-12-16', today: '2026-12-21' }), HistoryError);
  assert.equal(JSON.stringify(record), before);
});

test('the store: one checksummed value per host, written whole, cleared per host, listed by key', async () => {
  const data = new Map();
  const storage = {
    get: async (key) => data.get(key) ?? null,
    set: async (key, value) => { data.set(key, structuredClone(value)); },
    delete: async (key) => { data.delete(key); },
    keys: async () => [...data.keys()],
  };
  const history = createHistory({ storage });
  const record = full(world());
  assert.equal((await history.read(HOST)).why, 'missing');
  const size = await history.write(HOST, record);
  assert.ok(size > 0 && size < 20_000, `a small history is a small value (${size})`);
  assert.deepEqual([...data.keys()], [storageKey(HOST)]);
  assert.equal(storageKey(HOST), 'cache.environment.pc-1');
  assert.deepEqual(round((await history.read(HOST)).record), round(record));
  const info = await history.info(HOST);
  assert.equal(info.days, record.days.length);
  assert.equal(info.ccusage, '20.1.3');
  assert.equal(Object.keys(info).includes('sessionsList'), false, 'the info holds counts, never the data');
  assert.deepEqual(await history.keys(), ['cache.environment.pc-1']);
  data.set(storageKey(HOST), { ...data.get(storageKey(HOST)), sha: 'bad' });
  assert.equal((await history.read(HOST)).why, 'unreadable');
  await history.clear(HOST);
  assert.deepEqual(await history.keys(), []);
  const broken = createHistory({ storage: { ...storage, get: async () => { throw new Error('disk'); } } });
  assert.equal((await broken.read(HOST)).why, 'unreadable');
  assert.equal((await history.read('nonsense')).why, 'unreadable');
});

test('what is cached is only what the page shows: no field beyond the known ones, no chat text', () => {
  const record = full(world());
  const keysOf = (o) => Object.keys(o).sort().join();
  assert.equal(keysOf(record), 'days,key,meta,placeholder,schema,sessionCount,sessions,unpriced');
  assert.equal(keysOf(record.meta), 'ccusage,config,fetchedAt,first,fullAt,since,through');
  assert.equal(keysOf(record.days[0]), 'agents,byAgent,byModel,cacheRead,cacheWrite,cost,date,input,models,output,total');
  assert.equal(keysOf(record.sessions[0]), 'agents,cacheRead,cacheWrite,cost,id,input,last,models,output,project,total');
});

test('the size is bounded: the newest days and sessions are kept', () => {
  const w = { sessions: [] };
  for (let i = 0; i < 30; i += 1) w.sessions.push(session(`s${i}`, 'claude', 'm', { [addDays('2020-01-01', i * 100)]: [1, 1, 1, 1, 1] }));
  const record = full(w);
  assert.equal(record.days.length, 30);
  const many = normalize(render(w));
  many.days = Array.from({ length: MAX_DAYS + 50 }, (_, i) => ({ ...many.days[0], date: addDays('2000-01-01', i) }));
  const kept = fromFull(many, { ...base, now: T0 });
  assert.equal(kept.days.length, MAX_DAYS);
  assert.equal(kept.days.at(-1).date, many.days.at(-1).date, 'the newest are kept');
});
