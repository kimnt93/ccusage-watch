// The local history cache: what ccusage reported for a host, kept in the plugin's own storage on the
// machine that runs Orca, so a Refresh can ask ccusage only for the newest days (`--since`) and merge
// them into what was kept. Pure functions and one small store; nothing here runs ccusage or sends
// anything anywhere.
//
// What is kept is what the page already shows, and nothing else: per day the token kinds, cost, model,
// agent and model-by-agent figures; per session its id, project name as ccusage prints it, agents,
// token figures, models and last activity. No prompt, no chat text, no credential, no file path
// beyond the project name the Sessions table shows today.
//
// Cost is ccusage's own number for the day, as reported when that day was loaded. A later ccusage
// price update reaches a cached day only after "Reload all history".
import { createHash } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import { HOST_KEY } from './hosts.js';

export const SCHEMA = 1;
// `--since` is the day the cache was fetched, minus a day for time zones (a host's "today" can be the
// UTC day before) and minus this many days, so a day that was still changing is read again.
export const OVERLAP_DAYS = 3;
export const MARGIN_DAYS = 1;
// A cache whose last full load is older than this is rebuilt by a full load, so price updates and
// history that was imported or synced since reach the page at least this often.
export const FULL_MAX_AGE_DAYS = 30;
// Bounds: the newest days and sessions are kept. A host with more has its oldest rows dropped.
export const MAX_DAYS = 1830;
export const MAX_SESSIONS = 20_000;
const MAX_TEXT = 300;
const MAX_KEYS = 400;
// Orca stores at most 256 KiB in one value and 5 MiB for the whole plugin. A larger cache is cut into
// parts of this many characters, and a host's cache is kept under a size that leaves room for writing
// the next one beside it: its oldest sessions are dropped until it fits.
export const PART_CHARS = 240_000;
const MAX_STORED = 1_500_000;
const MAX_PARTS = Math.ceil(MAX_STORED / PART_CHARS);
const MAX_DECODED = 96 * 1024 * 1024;
const MAX_NUMBER = 1e15;
const DAY_MS = 86_400_000;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const STAMP = /^\d{4}-\d{2}-\d{2}T[0-9:.]{5,16}(?:Z|[+-]\d{2}:?\d{2})?$/;
const VERSION_TEXT = /^[0-9A-Za-z .+_-]{0,60}$/;
// Names that would change an object's prototype when used as a key.
const UNSAFE_KEY = new Set(['__proto__', 'constructor', 'prototype']);

export const realDay = (text) => typeof text === 'string' && DAY.test(text)
  && Number.isFinite(Date.parse(`${text}T00:00:00Z`))
  && new Date(`${text}T00:00:00Z`).toISOString().slice(0, 10) === text;
// Config takes a date as YYYY-MM-DD or YYYYMMDD; the cache works in the first form.
export const dashed = (text) => (/^\d{8}$/.test(text ?? '') ? `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6)}` : text ?? '');
export const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
export const addDays = (day, n) => dayOf(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS);

// ---- what decides whether a cache still describes what ccusage would read ----

// Everything in a host's Config that changes what ccusage reads or how it prices it, and the
// Offline switch. Order, thread count, telemetry and log level are not in it: they change nothing
// in the numbers.
export function configHash(config, offline = false) {
  const options = config?.options ?? {};
  const picked = {
    ccusage: config?.ccusage ?? '',
    folder: config?.folder ?? '',
    skip: [...(config?.skip ?? [])].sort(),
    dirs: Object.entries(config?.dirs ?? {}).sort(([a], [b]) => a.localeCompare(b)),
    options: ['config', 'mode', 'since', 'timezone', 'until'].map((id) => [id, options[id] ?? '']),
    offline: Boolean(offline),
  };
  return createHash('sha256').update(JSON.stringify(picked)).digest('hex').slice(0, 32);
}

export const REASONS = Object.freeze({
  requested: 'Reload all history was pressed',
  missing: 'first load: no cache yet',
  unreadable: 'the cache could not be read',
  schema: 'the cache is from another version of this plugin',
  version: 'ccusage was updated',
  config: 'its Config or Offline changed',
  old: `the last full load is over ${FULL_MAX_AGE_DAYS} days old`,
  clock: 'the cache is dated in the future',
  nodays: 'the cache holds no days',
});

// { mode: 'full', why } or { mode: 'incremental', since }. read is what the store returned for the
// host. The ccusage version is not decided here: it is only known on the host, so the call itself
// compares it with the cached one and runs a full call when they differ (see ccusage.js, scripts.js).
export function plan({ read, force = false, config, offline, now, since = '' }) {
  if (force) return { mode: 'full', why: 'requested' };
  if (!read?.record) return { mode: 'full', why: read?.why || 'missing' };
  const { meta } = read.record;
  if (meta.config !== configHash(config, offline)) return { mode: 'full', why: 'config' };
  if (meta.fetchedAt > now + DAY_MS) return { mode: 'full', why: 'clock' };
  if (now - meta.fullAt > FULL_MAX_AGE_DAYS * DAY_MS) return { mode: 'full', why: 'old' };
  if (!read.record.days.length && !meta.through) return { mode: 'full', why: 'nodays' };
  const cut = addDays(meta.through, -(OVERLAP_DAYS + MARGIN_DAYS));
  // A Config "only load since" is a floor: nothing before it is ever read.
  return { mode: 'incremental', since: since && since > cut ? since : cut };
}

// ---- validating what ccusage printed for an incremental call ----

export class HistoryError extends Error {
  constructor(message) {
    super(message);
    this.code = 'refused';
  }
}

const finite = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= MAX_NUMBER;
const close = (a, b) => Math.abs(a - b) <= 0.005 + 1e-6 * Math.max(Math.abs(a), Math.abs(b));
const KINDS = ['inputTokens', 'outputTokens', 'cacheCreationTokens', 'cacheReadTokens'];

// The raw JSON of an incremental call is merged only if it passes every check here: every day lies
// in the requested range and is a real date, every figure is a plain non-negative number, the totals
// add up, no day appears twice, and every session was active in the range. A failed check throws a
// HistoryError and nothing is merged.
export function checkIncremental(raw, { since, until = '', today }) {
  const refuse = (why) => { throw new HistoryError(why); };
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.daily)) refuse('no daily rows in the answer');
  if (raw.daily.length > MAX_DAYS) refuse('more days than asked for');
  const last = until && until < addDays(today, 2) ? until : addDays(today, 2);
  const seen = new Set();
  const sums = { inputTokens: 0, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, totalTokens: 0, totalCost: 0 };
  for (const row of raw.daily) {
    const day = row?.period ?? row?.date;
    if (!realDay(day)) refuse('a day is not a real date');
    if (day < since) refuse(`day ${day} is before the requested start ${since}`);
    if (day > last) refuse(`day ${day} is after the last day it can hold`);
    if (seen.has(day)) refuse(`day ${day} appears twice`);
    seen.add(day);
    for (const key of [...KINDS, 'totalTokens', 'totalCost']) {
      if (!finite(row[key])) refuse(`day ${day}: ${key} is not a plain non-negative number`);
      sums[key] += row[key];
    }
    if (row.totalTokens + 0.5 < KINDS.reduce((a, key) => a + row[key], 0)) refuse(`day ${day}: total tokens are less than their parts`);
  }
  if (!raw.totals || typeof raw.totals !== 'object') refuse('no totals in the answer');
  for (const key of Object.keys(sums)) {
    if (!finite(raw.totals[key]) || !close(raw.totals[key], sums[key])) refuse(`the totals do not add up (${key})`);
  }
  const sessions = raw.session ?? [];
  if (!Array.isArray(sessions) || sessions.length > MAX_SESSIONS) refuse('too many sessions');
  const first = addDays(since, -1);
  for (const row of sessions) {
    const id = row?.period ?? row?.sessionId;
    if (typeof id !== 'string' || !id) refuse('a session has no id');
    const lastActivity = row?.metadata?.lastActivity ?? row?.lastActivity;
    if (typeof lastActivity !== 'string' || !STAMP.test(lastActivity)) refuse('a session has no last activity');
    if (lastActivity.slice(0, 10) < first) refuse('a session was not active in the requested range');
    if (lastActivity.slice(0, 10) > last) refuse('a session is dated after the last day it can hold');
    for (const key of [...KINDS, 'totalTokens', 'totalCost']) if (!finite(row[key])) refuse('a session figure is not a plain non-negative number');
  }
}

// ---- building and merging records ----

const FIGURES = ['input', 'output', 'cacheWrite', 'cacheRead', 'total', 'cost'];
const emptyRecord = () => ({ days: [], sessions: [], sessionCount: 0, unpriced: [], placeholder: false });

// A record from a full call: the normalized report of ccusage's whole answer.
export function fromFull(report, { host, config, offline, version, now, since = '' }) {
  const days = report.days.slice(-MAX_DAYS);
  return finish({
    ...emptyRecord(),
    days,
    sessions: report.sessions.map((s) => ({ ...s })),
    sessionCount: report.sessionCount,
    unpriced: report.unpriced,
    placeholder: report.placeholder,
  }, { host, config, offline, version, now, fullAt: now, since });
}

function finish(record, { host, config, offline, version, now, fullAt, since }) {
  record.sessions.sort((a, b) => b.last.localeCompare(a.last) || a.id.localeCompare(b.id));
  const kept = record.sessions.slice(0, MAX_SESSIONS);
  const dropped = record.sessions.length - kept.length;
  record.sessions = kept;
  record.sessionCount = Math.max(record.sessionCount, kept.length) + (record.pruned ?? 0) + dropped;
  delete record.pruned;
  record.days = record.days.slice(-MAX_DAYS);
  record.schema = SCHEMA;
  record.key = host;
  record.meta = {
    ccusage: version ?? '',
    config: configHash(config, offline),
    fetchedAt: now,
    fullAt,
    through: dayOf(now),
    first: record.days[0]?.date ?? '',
    since,
  };
  return record;
}

const plus = (a, b) => FIGURES.reduce((out, key) => ({ ...out, [key]: a[key] + b[key] }), {});
const most = (a, b) => FIGURES.reduce((out, key) => ({ ...out, [key]: Math.max(a[key], b[key]) }), {});
const union = (a, b) => [...new Set([...a, ...b])].sort();

// What the sessions of an incremental call do to the cached ones. ccusage's `--since` returns a
// session when it has any activity in the range, but its token and cost figures count only the
// activity inside the range, while its last activity is the whole session's. So, per session:
//   - not in the cache: it began after the last load, and the row is whole;
//   - last activity unchanged and no figure larger than the cached one: nothing new happened, and the
//     cached whole row stays;
//   - cached last activity at least two days before the range starts: the cached row holds only
//     earlier activity and the new row only later activity, so the two are added (exact);
//   - otherwise it has activity both inside the range before and after the last load, and the part
//     before the range is not known: the row keeps the larger of each figure, which is a lower bound
//     of the true row, and is marked `approx` until Reload all history. The days are exact.
// A cached session whose last activity lies inside the range but which the call no longer lists has
// lost its data on the host, like a deleted day, and is dropped.
export function mergeSessions(cached, fresh, since) {
  const byId = new Map(cached.map((s) => [s.id, s]));
  const answered = new Set();
  const before = addDays(since, -2);
  const out = new Map(byId);
  let approx = 0;
  for (const row of fresh) {
    answered.add(row.id);
    const old = byId.get(row.id);
    if (!old) {
      out.set(row.id, row);
    } else if (old.last === row.last && FIGURES.every((key) => row[key] <= old[key] + 1e-9)) {
      continue;
    } else if (old.last.slice(0, 10) <= before) {
      out.set(row.id, { ...old, ...plus(old, row), project: row.project || old.project, agents: union(old.agents, row.agents),
        models: union(old.models, row.models), last: row.last, ...(old.approx ? { approx: true } : {}) });
    } else {
      out.set(row.id, { ...old, ...most(old, row), project: row.project || old.project, agents: union(old.agents, row.agents),
        models: union(old.models, row.models), last: row.last, approx: true });
    }
  }
  const gone = addDays(since, 1);
  for (const [id, old] of byId) {
    if (!answered.has(id) && old.last.slice(0, 10) >= gone) out.delete(id);
  }
  for (const row of out.values()) if (row.approx) approx += 1;
  return { sessions: [...out.values()], approx };
}

// The record after an incremental call: the days before `since` are kept as they were, every day
// from `since` on is the new call's (a day that is not in the answer is gone from the host, and gone
// here), and the sessions are merged as above.
export function mergeIncremental(record, report, { since, host, config, offline, version, now }) {
  const kept = record.days.filter((day) => day.date < since);
  const days = [...kept, ...report.days.filter((day) => day.date >= since)];
  const refreshed = report.days.length;
  const { sessions, approx } = mergeSessions(record.sessions, report.sessions, since);
  const next = finish({
    days,
    sessions,
    sessionCount: sessions.length,
    pruned: Math.max(0, record.sessionCount - record.sessions.length),
    unpriced: union(record.unpriced, report.unpriced),
    placeholder: record.placeholder || report.placeholder,
  }, { host, config, offline, version, now, fullAt: record.meta.fullAt, since: record.meta.since });
  return { record: next, refreshed, since, approx };
}

// What the page gets: the record without its bookkeeping, in the shape of a normalized report.
export function toReport(record) {
  const sum = (key) => record.days.reduce((a, day) => a + day[key], 0);
  return {
    days: record.days,
    sessions: record.sessions,
    sessionCount: record.sessionCount,
    totals: { input: sum('input'), output: sum('output'), cacheWrite: sum('cacheWrite'), cacheRead: sum('cacheRead'), total: sum('total'), cost: sum('cost') },
    unpriced: record.unpriced,
    placeholder: record.placeholder,
  };
}

// ---- reading what storage returns: nothing in it is trusted ----

const plain = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value, max = MAX_TEXT) => typeof value === 'string' && value.length <= max;
const names = (value, max = 200) => Array.isArray(value) && value.length <= max && value.every((v) => text(v) && v && !UNSAFE_KEY.has(v));

function figures(value, count) {
  if (!Array.isArray(value) || value.length !== count || !value.every(finite)) return null;
  return value.slice();
}

// name -> array of `count` figures, onto an object without a prototype so no name can reach one.
function table(value, count) {
  if (!plain(value)) return null;
  const keys = Object.keys(value);
  if (keys.length > MAX_KEYS) return null;
  const out = {};
  for (const key of keys) {
    if (!key || key.length > MAX_TEXT || UNSAFE_KEY.has(key)) return null;
    const row = figures(value[key], count);
    if (!row) return null;
    Object.defineProperty(out, key, { value: row, enumerable: true, writable: true, configurable: true });
  }
  return out;
}

function cleanDay(row) {
  if (!plain(row) || !realDay(row.date) || !FIGURES.every((key) => finite(row[key]))) return null;
  const models = table(row.models, 2);
  const byAgent = table(row.byAgent, 6);
  const byModel = table(row.byModel, 6);
  if (!models || !byAgent || !byModel || !names(row.agents, 50)) return null;
  return {
    date: row.date, input: row.input, output: row.output, cacheWrite: row.cacheWrite, cacheRead: row.cacheRead,
    total: row.total, cost: row.cost, models, agents: row.agents.slice(), byAgent, byModel,
  };
}

function cleanSession(row) {
  if (!plain(row) || !text(row.id) || !row.id || !text(row.project) || !text(row.last) || !FIGURES.every((key) => finite(row[key]))) return null;
  if (!names(row.agents, 50) || !names(row.models, MAX_KEYS)) return null;
  const out = {
    id: row.id, project: row.project, agents: row.agents.slice(),
    input: row.input, output: row.output, cacheWrite: row.cacheWrite, cacheRead: row.cacheRead, total: row.total, cost: row.cost,
    models: row.models.slice(), last: row.last,
  };
  if (row.approx === true) out.approx = true;
  return out;
}

// A record that passes every check, rebuilt field by field, or null. A record that fails any check
// is dropped whole, never repaired: the caller then loads everything again.
export function cleanRecord(value, host) {
  if (!plain(value) || value.schema !== SCHEMA || value.key !== host || !plain(value.meta)) return null;
  const { meta } = value;
  if (!text(meta.ccusage, 60) || !VERSION_TEXT.test(meta.ccusage) || !/^[0-9a-f]{32}$/.test(meta.config ?? '')) return null;
  if (!Number.isFinite(meta.fetchedAt) || !Number.isFinite(meta.fullAt) || meta.fullAt > meta.fetchedAt) return null;
  if (!realDay(meta.through) || !(meta.first === '' || realDay(meta.first)) || !(meta.since === '' || realDay(meta.since))) return null;
  if (!Array.isArray(value.days) || value.days.length > MAX_DAYS || !Array.isArray(value.sessions) || value.sessions.length > MAX_SESSIONS) return null;
  const days = [];
  const seen = new Set();
  for (const row of value.days) {
    const day = cleanDay(row);
    if (!day || seen.has(day.date)) return null;
    seen.add(day.date);
    days.push(day);
  }
  days.sort((a, b) => a.date.localeCompare(b.date));
  const sessions = [];
  const ids = new Set();
  for (const row of value.sessions) {
    const session = cleanSession(row);
    if (!session || ids.has(session.id)) return null;
    ids.add(session.id);
    sessions.push(session);
  }
  if (!Number.isInteger(value.sessionCount) || value.sessionCount < sessions.length || value.sessionCount > 10 * MAX_SESSIONS) return null;
  if (!names(value.unpriced, 200) || typeof value.placeholder !== 'boolean') return null;
  return {
    schema: SCHEMA,
    key: host,
    meta: {
      ccusage: meta.ccusage, config: meta.config, fetchedAt: meta.fetchedAt, fullAt: meta.fullAt,
      through: meta.through, first: meta.first, since: meta.since,
    },
    days,
    sessions,
    sessionCount: value.sessionCount,
    unpriced: value.unpriced.slice(),
    placeholder: value.placeholder,
  };
}

// ---- the stored form: one compressed text per host, with a checksum over all of it ----

export function encode(record) {
  const json = Buffer.from(JSON.stringify(record), 'utf8');
  const z = gzipSync(json, { level: 6 }).toString('base64');
  return { v: SCHEMA, bytes: json.length, sha: createHash('sha256').update(z).digest('hex'), z };
}

// { record } or { record: null, why } where why is one of the REASONS keys. Never throws.
export function decode(stored, host) {
  if (stored === null || stored === undefined) return { record: null, why: 'missing' };
  try {
    if (!plain(stored) || typeof stored.z !== 'string' || stored.z.length > MAX_STORED || typeof stored.sha !== 'string') {
      return { record: null, why: 'unreadable' };
    }
    if (stored.v !== SCHEMA) return { record: null, why: plain(stored) && Number.isInteger(stored.v) ? 'schema' : 'unreadable' };
    if (createHash('sha256').update(stored.z).digest('hex') !== stored.sha) return { record: null, why: 'unreadable' };
    const json = gunzipSync(Buffer.from(stored.z, 'base64'), { maxOutputLength: MAX_DECODED });
    const record = cleanRecord(JSON.parse(json.toString('utf8')), host);
    return record ? { record, bytes: stored.z.length } : { record: null, why: 'unreadable' };
  } catch {
    return { record: null, why: 'unreadable' };
  }
}

const PREFIX = 'cache.';
const nameOf = (host) => host.replace(':', '.');
export const storageKey = (host) => `${PREFIX}${nameOf(host)}`;
// The parts of a cache too large for one value, in one of two sets. The head names the set in use.
const SETS = ['a', 'b'];
const PART_KEY = /^part\.[ab]\.\d{1,3}\.(.+)$/;
const partKey = (host, set, i) => `part.${set}.${i}.${nameOf(host)}`;

// The largest form of a record that may be stored: all of it, or without its oldest sessions (they are
// sorted, the newest first).
function fit(record) {
  let next = record;
  for (;;) {
    const stored = encode(next);
    if (stored.z.length <= MAX_STORED) return stored;
    if (!next.sessions.length) throw new HistoryError('the cache would be too large to keep');
    next = { ...next, sessions: next.sessions.slice(0, Math.floor(next.sessions.length * 0.8)) };
  }
}

// The store: one head value per host in the plugin's own storage, which holds the cache itself or, for
// a large one, the number of its parts and the set they are in. A write puts the parts into the set
// that is not in use and replaces the head last, in one call. So a host's cache is its old value or its
// new one, also when a write is cut off at any step, and the checksum over all parts catches a value
// that was cut or changed on its way to disk.
export function createHistory({ storage }) {
  // Deletes the host's parts that `keep` does not want. Left-over parts are only wasted space, and the
  // next write tries again.
  async function sweep(host, keep = () => false) {
    for (const key of await storage.keys()) {
      if (PART_KEY.exec(key)?.[1] === nameOf(host) && !keep(key)) await storage.delete(key);
    }
  }

  // The stored value of a host in one piece, whichever form it has.
  async function join(host, head) {
    if (!plain(head) || head.parts === undefined) return head;
    const { set, parts, ...rest } = head;
    if (!SETS.includes(set) || !Number.isInteger(parts) || parts < 1 || parts > MAX_PARTS) return {};
    const texts = [];
    for (let i = 0; i < parts; i += 1) {
      const text = await storage.get(partKey(host, set, i));
      if (typeof text !== 'string' || text.length > PART_CHARS) return {};
      texts.push(text);
    }
    return { ...rest, z: texts.join('') };
  }

  return {
    async read(host) {
      if (!HOST_KEY.test(host)) return { record: null, why: 'unreadable' };
      try {
        for (let tries = 1; ; tries += 1) {
          const head = await storage.get(storageKey(host));
          const found = decode(await join(host, head), host);
          // The Config area may read while a load writes: then the head has changed, and is read again.
          if (found.record || tries === 3 || (await storage.get(storageKey(host)))?.sha === head?.sha) return found;
        }
      } catch {
        return { record: null, why: 'unreadable' };
      }
    },
    async write(host, record) {
      const { z, ...head } = fit(record);
      const used = (await storage.get(storageKey(host)))?.set;
      if (z.length <= PART_CHARS) {
        await storage.set(storageKey(host), { ...head, z });
        await sweep(host).catch(() => {});
        return z.length;
      }
      const set = SETS.find((name) => name !== used);
      const parts = Math.ceil(z.length / PART_CHARS);
      // What an earlier write that was cut off left in this set, before anything is added.
      await sweep(host, (key) => used && key.startsWith(`part.${used}.`));
      try {
        for (let i = 0; i < parts; i += 1) await storage.set(partKey(host, set, i), z.slice(i * PART_CHARS, (i + 1) * PART_CHARS));
        await storage.set(storageKey(host), { ...head, set, parts });
      } catch (error) {
        await sweep(host, (key) => used && key.startsWith(`part.${used}.`)).catch(() => {});
        throw error;
      }
      await sweep(host, (key) => key.startsWith(`part.${set}.`)).catch(() => {});
      return z.length;
    },
    // The head goes first: a Clear that is cut off leaves no cache that can be read.
    async clear(host) {
      await storage.delete(storageKey(host));
      await sweep(host);
    },
    // The head key of every host that has something stored, also when only parts are left.
    async keys() {
      const all = await storage.keys();
      return [...new Set(all.map((key) => (PART_KEY.test(key) ? `${PREFIX}${PART_KEY.exec(key)[1]}` : key)))].filter((key) => key.startsWith(PREFIX));
    },
    // What the Config area lists for a host, without anything of the data itself.
    async info(host) {
      const read = await this.read(host);
      if (!read.record) return { host, state: read.why, bytes: 0 };
      const { meta, days, sessions } = read.record;
      return {
        host, state: 'ok', bytes: read.bytes, fetchedAt: meta.fetchedAt, fullAt: meta.fullAt, through: meta.through,
        first: meta.first, ccusage: meta.ccusage, days: days.length, sessions: sessions.length,
        approx: sessions.filter((s) => s.approx).length,
      };
    },
  };
}
