// The rules of a host's stored cache, over every step a write can be cut off at, on the real store code:
// what is read back afterwards, how large a value may be, and what is left behind.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PART_CHARS, createHistory, fromFull, storageKey } from '../lib/history.js';
import { EMPTY } from '../lib/config.js';
import { ORCA_STORE_MAX, ORCA_VALUE_MAX, random } from './helpers.js';

const HOST = 'environment:pc-1';
const OTHER = 'local:local';
const T0 = Date.UTC(2026, 11, 20);
const hex = (r, n) => Array.from({ length: n }, () => r.int(16).toString(16)).join('');

// A record of about `sessions` rows that do not compress well; `mark` tells two records apart.
function record(r, sessions, mark, host = HOST) {
  const row = (i) => ({
    id: `${mark}-${i}-${hex(r, 24)}`, project: `/work/demo/${hex(r, 12)}`, agents: ['claude'], models: ['m'], last: '2026-12-19T10:00:00.000Z',
    input: r.int(1e6), output: r.int(1e6), cacheWrite: 0, cacheRead: 0, total: 5, cost: 1,
  });
  return fromFull({ days: [], sessions: Array.from({ length: sessions }, (_, i) => row(i)), sessionCount: sessions, unpriced: [], placeholder: false },
    { host, config: EMPTY, offline: false, version: '20.1.3', now: T0 + mark });
}

// A store that dies (every later call fails) once `steps` writes or deletes have been done.
function store() {
  const data = new Map();
  let left = Infinity;
  const step = () => {
    if (left <= 0) throw new Error('stopped');
    left -= 1;
  };
  return {
    data,
    dieAfter: (steps) => { left = steps; },
    get: async (key) => data.get(key) ?? null,
    set: async (key, value) => {
      step();
      if (Buffer.byteLength(JSON.stringify(value)) > ORCA_VALUE_MAX) throw new Error('value exceeds 262144 bytes');
      data.set(key, structuredClone(value));
    },
    delete: async (key) => { step(); data.delete(key); },
    keys: async () => [...data.keys()],
  };
}
// Rows for no part, one part, and two to four parts.
const SIZES = [0, 3, 200, 4_000, 5_500, 9_000];
// What a read gave, in a few words. A whole record never goes into an assertion: on a failure Node compares
// both sides line by line, which for thousands of rows takes more memory than a computer has.
const readOf = async (history) => {
  const { record: found, why } = await history.read(HOST);
  return found ? `a cache of ${found.sessions.length} sessions` : why;
};
const markOf = async (history, host = HOST) => (await history.read(host)).record?.meta.fetchedAt - T0;
const usedBy = (data, host) => [...data.keys()].filter((key) => key.endsWith(host.replace(':', '.')));

// Every pair of sizes, cut off after every possible number of steps.
async function* cuts(id) {
  const r = random(11);
  const records = new Map(SIZES.map((n) => [n, [record(r, n, 1), record(r, n, 2), record(r, n, 3)]]));
  for (const from of SIZES) {
    for (const to of SIZES) {
      for (let steps = 0; ; steps += 1) {
        const disk = store();
        const history = createHistory({ storage: disk });
        await history.write(OTHER, record(random(5), 3, 9, OTHER));
        await history.write(HOST, records.get(from)[0]);
        disk.dieAfter(steps);
        const failed = await history.write(HOST, records.get(to)[1]).then(() => false, () => true);
        const died = await disk.delete('nothing').then(() => false, () => true);
        disk.dieAfter(Infinity);
        yield { disk, history, failed, third: records.get(from)[2], text: `${id}: ${from} rows, then ${to} rows cut off after ${steps} steps` };
        if (!died) break;
      }
    }
  }
}

test('CACHE-R1 after a write that was cut off at any step a host has its old cache or its new one, whole', async () => {
  let cut = 0;
  for await (const { history, failed, text } of cuts('CACHE-R1')) {
    const mark = await markOf(history);
    assert.ok(mark === 1 || mark === 2, `${text}, got ${mark}`);
    if (failed) assert.equal(mark, 1, `${text}: a failed write keeps the old one`);
    else assert.equal(mark, 2, `${text}: a write that was reported as done is there`);
    assert.equal(await markOf(history, OTHER), 9, `${text}: another host's cache`);
    if (failed) cut += 1;
  }
  assert.ok(cut > 20, `${cut} writes were cut off`);
});

test('CACHE-R2 no stored value is over what Orca takes, whatever the size of the history', async () => {
  assert.ok(PART_CHARS + 1_000 < ORCA_VALUE_MAX);
  for await (const { disk, text } of cuts('CACHE-R2')) {
    for (const [key, value] of disk.data) assert.ok(Buffer.byteLength(JSON.stringify(value)) <= ORCA_VALUE_MAX, `${text}, ${key}`);
  }
});

test('CACHE-R3 the next write leaves only its own parts, also after one that was cut off; Clear leaves none', async () => {
  for await (const { disk, history, third, text } of cuts('CACHE-R3')) {
    await history.write(HOST, third);
    assert.equal(await markOf(history), 3, text);
    const parts = disk.data.get(storageKey(HOST)).parts ?? 0;
    assert.equal(usedBy(disk.data, HOST).length, 1 + parts, `${text}: ${usedBy(disk.data, HOST)}`);
    await history.clear(HOST);
    assert.deepEqual(usedBy(disk.data, HOST), [], text);
    assert.equal(usedBy(disk.data, OTHER).length, 1, text);
  }
});

test('CACHE-R4 a part that is missing, changed or of another write is never read as a cache', async () => {
  const r = random(3);
  const disk = store();
  const history = createHistory({ storage: disk });
  await history.write(HOST, record(r, 9_000, 1));
  const parts = usedBy(disk.data, HOST).filter((key) => key !== storageKey(HOST));
  assert.ok(parts.length >= 2);
  const good = new Map(disk.data);
  for (let i = 0; i < 50; i += 1) {
    const key = r.pick(parts);
    const text = good.get(key);
    const at = r.int(text.length);
    const bad = r.pick([undefined, null, 7, '', text.slice(0, at), `${text.slice(0, at)}!${text.slice(at + 1)}`, good.get(r.pick(parts.filter((k) => k !== key)))]);
    if (bad === undefined) disk.data.delete(key);
    else disk.data.set(key, bad);
    assert.equal(await readOf(history), 'unreadable', `CACHE-R4: ${key} is ${String(bad).slice(0, 20)}`);
    disk.data.set(key, text);
  }
  assert.equal(await markOf(history), 1);
  for (const change of [{ parts: 0 }, { parts: 999 }, { parts: 1.5 }, { set: 'c' }, { set: '__proto__' }, { parts: '2' }]) {
    disk.data.set(storageKey(HOST), { ...good.get(storageKey(HOST)), ...change });
    assert.equal(await readOf(history), 'unreadable', JSON.stringify(change));
  }
});

test('CACHE-R5 a cache too large to keep twice loses its oldest sessions, and never a day', async () => {
  const disk = store();
  const history = createHistory({ storage: disk });
  const big = record(random(21), 20_000, 1);
  big.sessions = big.sessions.map((row, i) => ({ ...row, project: hex(random(i), 120), last: new Date(T0 - i * 60_000).toISOString() }));
  const figures = { input: 1, output: 1, cacheWrite: 0, cacheRead: 0, total: 2, cost: 1 };
  big.days = Array.from({ length: 400 }, (_, i) => ({ date: new Date(T0 - (400 - i) * 86_400_000).toISOString().slice(0, 10), ...figures, models: {}, agents: [], byAgent: {}, byModel: {} }));
  await history.write(HOST, big);
  const { record: kept } = await history.read(HOST);
  assert.ok(kept.sessions.length > 5_000 && kept.sessions.length < 20_000, `${kept.sessions.length} kept`);
  assert.equal(kept.sessions.findIndex((row, i) => row.id !== big.sessions[i].id), -1, 'the newest');
  assert.equal(kept.sessionCount, 20_000, 'and the count still says how many there were');
  assert.equal(kept.days.map((row) => row.date).join() === big.days.map((row) => row.date).join(), true, 'every day');
  const size = Buffer.byteLength(JSON.stringify(Object.fromEntries(disk.data)));
  assert.ok(2 * size < ORCA_STORE_MAX, `${size} bytes: the old and the new one fit side by side`);
});

test('CACHE-R6 a read while a write runs gives the old cache or the new one, never "unreadable"', async () => {
  const r = random(31);
  const [one, two, three] = [record(r, 5_500, 1), record(r, 9_000, 2), record(r, 5_500, 3)];
  // The read is held up after each of its calls in turn, and a whole write (or two) goes by meanwhile.
  for (const writes of [[two], [two, three]]) {
    for (let at = 0; at < 6; at += 1) {
      const disk = store();
      const writer = createHistory({ storage: disk });
      await writer.write(HOST, one);
      let calls = 0;
      const reader = createHistory({ storage: { ...disk, get: async (key) => {
        const value = await disk.get(key);
        if (calls++ === at) for (const next of writes) await writer.write(HOST, next);
        return value;
      } } });
      const mark = await markOf(reader);
      assert.ok([1, 2, 3].includes(mark), `${writes.length} writes after call ${at}, got ${mark}`);
    }
  }
});
