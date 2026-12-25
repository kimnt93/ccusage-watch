// One job at a time, for every panel: a load, a version check, an update or an install, over one host or several. A
// load requested while one runs joins it; anything else is refused until it ends. Any job can be
// cancelled. Every host of a job runs on its own, within its own time limit, so a slow or failing
// host holds nothing up, and a load's result can be taken as soon as it is in. Load results stay in
// memory only until the panels have had time to take them. Update and Install change hosts, so
// each batch needs one confirmation token the page got from preview() and showed to the person,
// with every host it touches and the command for each. Install is Update for a host whose last load
// found no ccusage, followed by one load of that host. A host that was not reachable at the last
// load is never written to: it is listed as skipped, with the reason.
// "Keep ccusage latest" (lib/keep.js) adds one unattended write to a load: a host the person
// consented to is brought to the version the last Check returned before its load, and a failure of
// that update never stops the load.
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { NICE, ccusageArgs, executable, findCcusage, localEnv, withSkips } from './ccusage.js';
import {
  CCUSAGE_VERSION, EMPTY, KEEP_LATEST, check as checkConfig, compareVersions, envFor, isVersion, validate,
} from './config.js';
import { BASE_VERSION, FIXED, HARNESSES, NOT_APPLICABLE, OPTIONS, SCHEMA_VERSION } from './options.js';
import { readLoad } from './extract.js';
import {
  FULL_MAX_AGE_DAYS, HistoryError, MAX_DAYS, MAX_SESSIONS, OVERLAP_DAYS, REASONS, checkIncremental, createHistory, dashed, dayOf, fromFull, mergeIncremental, plan, toReport,
} from './history.js';
import { HOST_KEY, LOCAL, parseNodes } from './hosts.js';
import { SHAPE, cleanConsent, decide, planUpdates, unasked } from './keep.js';
import { STATUS_TEXT, lookupLatest, parseInstalled, statusOf } from './latest.js';
import { LIMITS, span } from './limits.js';
import { cleanEnv, createOrca, findOrca } from './orca.js';
import { runOnHost } from './remote.js';
import { normalize } from './report.js';
import {
  commandPreview, ensureScript, installText, loadScript, updateScript, versionScript,
} from './scripts.js';
import { apply, checkChange, cleanSettings } from './settings.js';
import { createRunner } from './spawn.js';

// A panel answer may be at most 1 MiB; JSON text is cut into parts well under that.
const PART = 300_000;
const KEEP_MS = 120_000;
const TOKEN_MS = 120_000;
const LOCAL_MAX_OUTPUT = 256 * 1024 * 1024;
const CONFIG_KEY = 'hosts';
const SETTINGS_KEY = 'settings';
// Kept apart from the view settings: the version the last Check returned, the one-time consent,
// and when each host was last tried by Keep ccusage latest.
const LATEST_KEY = 'latest';
const CONSENT_KEY = 'consent';
const ATTEMPTS_KEY = 'attempts';
const OUTDATED_NOTE = 'outdated ccusage: models may show as placeholder';
// `cache.environment.x` back to the host key `environment:x`.
const hostOfKey = (key) => {
  const rest = key.slice('cache.'.length);
  const at = rest.indexOf('.');
  const host = at < 0 ? '' : `${rest.slice(0, at)}:${rest.slice(at + 1)}`;
  return HOST_KEY.test(host) ? host : '';
};
const firstLine = (text) => String(text ?? '').split('\n').find((l) => l.trim())?.trim().slice(0, 200) ?? '';

export function message(host, error) {
  const name = host.name;
  const detail = firstLine(error?.detail);
  switch (error?.code) {
    case 'missing': return detail
      ? `ccusage not installed on ${name}; ${detail} not found there, so it cannot be installed from here`
      : `ccusage not installed on ${name}`;
    case 'no_project': return `no project on ${name} to start a terminal in`;
    case 'no_folder': return `the project folder set in Config is not a workspace on ${name}`;
    case 'timeout': return error.ranMs
      ? `ccusage was still running on ${name} after ${span(error.ranMs)}, the longest a load may take, so it was stopped`
      : `${name} did not answer in time (${error.message.replace(/^no answer in /, '')})`;
    case 'cancelled': return `${name}: cancelled`;
    case 'locked': return `${error.message} on ${name}`;
    case 'no_orca': return 'orca CLI not found on this machine';
    case 'invalid_config': return `Config for ${name}: ${error.message}`;
    case 'failed': return `ccusage failed on ${name}${detail ? `: ${detail}` : ''}`;
    default: return `${name}: ${String(error?.message ?? 'failed').slice(0, 200)}`;
  }
}

// What npm's own error text may show: a home folder is shortened, and anything that looks like a
// credential (a token or password assignment, a login in a URL, a bearer header, a long key) is
// replaced, since npm echoes its config and registry URLs in some errors.
const SECRETS = [
  [/(token|auth|password|passwd|secret|key|credential)([A-Za-z0-9_.-]*)\s*[=:]\s*(?:(?:Bearer|Basic)\s+)?\S+/gi, '$1$2=***'],
  [/:\/\/[^\s/@:]+(?::[^\s/@]*)?@/g, '://***@'],
  [/\b(Bearer|Basic)\s+\S+/gi, '$1 ***'],
  [/\bnpm_[A-Za-z0-9]{16,}/g, '***'],
  [/\b[A-Za-z0-9_+=-]{32,}\b/g, '***'],
  [/\/(?:home|Users)\/[^/\s'"]+/g, '~'],
];
export function scrub(text, limit = 300) {
  let out = String(text ?? '').slice(0, 4000).replace(/[\u0000-\u001f\u007f]/g, ' ');
  for (const [pattern, to] of SECRETS) out = out.replace(pattern, to);
  out = out.replace(/\s+/g, ' ').trim();
  return out.length > limit ? `${out.slice(0, limit - 1)}…` : out;
}

// The lines npm printed for a failure, without its prefix, stack frames and log-file pointer.
function npmError(lines) {
  const kept = [];
  for (const line of lines) {
    const text = line.slice(0, 300).replace(/^\s*npm (?:error|ERR!)\s?/, '').trim();
    if (!text || /^at\s/.test(text) || /^A complete log of this run/i.test(text) || kept.includes(text)) continue;
    kept.push(text);
  }
  return scrub(kept.slice(0, 6).join(' \u00b7 '));
}

// "global /usr", "local /usr", "unknown": which install command ran, and the npm prefix it found.
const PREFIX = /^\/[A-Za-z0-9_./+@, -]{0,300}$/;
function parseFix(text) {
  const [kind, ...rest] = String(text ?? '').split(' ');
  const prefix = rest.join(' ').trim();
  return {
    kind: ['global', 'local'].includes(kind) ? kind : 'unknown',
    prefix: PREFIX.test(prefix) ? prefix.replace(/^\/(?:home|Users)\/[^/]+/, '~') : '',
  };
}

// What an update reports, from the block its script printed. The fix used is always said. An
// unattended update that found the version already there installed nothing, and says so.
function updateResult(host, block, version) {
  const name = host.name;
  const fix = parseFix(block.fix);
  if (block.flags.includes('NO_CCUSAGE')) return { ok: false, fix: '', text: `ccusage is not installed on ${name}; nothing was installed` };
  if (block.exit === 0 && !block.fix) return { ok: true, fix: '', text: `ccusage ${version} was already installed on ${name}` };
  if (block.flags.includes('NO_NPM')) return { ok: false, fix: '', text: `npm not found on ${name}; nothing was installed` };
  const how = fix.kind === 'local'
    ? `npm prefix ${fix.prefix || 'folder'} is not writable, installed to ~/.local instead`
    : fix.prefix ? `npm prefix ${fix.prefix} is writable, installed with npm install -g` : 'installed with npm install -g';
  if (block.exit !== 0) {
    const tried = fix.kind === 'local' ? ` (npm prefix ${fix.prefix || 'folder'} is not writable, so it tried ~/.local)`
      : fix.prefix ? ` (npm prefix ${fix.prefix} is writable, used npm install -g)` : '';
    const error = npmError(block.log);
    return { ok: false, fix: fix.kind, text: `npm install failed on ${name}${tried}${error ? `: ${error}` : ''}` };
  }
  const seen = scrub(block.version, 120);
  if (!seen.includes(version)) {
    return {
      ok: false, fix: fix.kind,
      text: `ccusage ${version} was installed on ${name} (${how}), but ccusage --version says: ${seen || 'nothing'}`,
    };
  }
  return { ok: true, fix: fix.kind, text: `ccusage ${version} installed on ${name}: ${how}; ccusage --version says: ${seen}` };
}

// Where a host stands after its last load or write, by the code that ended it. A host that was
// reached (it answered, even if ccusage was missing or failed) may be written to; one that was not
// is skipped, with the reason.
// 'slow' is a load that was stopped at its limit: the host answered, and may be updated.
const REACHED = new Set(['ok', 'missing', 'failed', 'locked', 'bad_output', 'slow']);
const UNREACHED = Object.freeze({
  no_project: 'no project folder to start a terminal in',
  no_folder: 'the project folder set in Config is not a workspace there',
  timeout: 'did not answer at the last Refresh',
  cancelled: 'was cancelled at the last Refresh',
});

function memoryStore() {
  const data = new Map();
  return {
    get: async (key) => data.get(key) ?? null,
    set: async (key, value) => { data.set(key, structuredClone(value)); },
    delete: async (key) => { data.delete(key); },
    keys: async () => [...data.keys()],
  };
}

export function createService({
  env = process.env,
  runner = createRunner({ env: cleanEnv(env) }),
  orcaBin = findOrca(env),
  storage = memoryStore(),
  timeoutMs = Number(env.CCUSAGE_WATCH_TIMEOUT_MS ?? LIMITS.loadMs),
  startMs = Number(env.CCUSAGE_WATCH_START_MS ?? LIMITS.startMs),
  writeTimeoutMs = Number(env.CCUSAGE_WATCH_WRITE_TIMEOUT_MS ?? LIMITS.writeMs),
  checkTimeoutMs = Number(env.CCUSAGE_WATCH_CHECK_TIMEOUT_MS ?? LIMITS.checkMs),
  autoTimeoutMs = Number(env.CCUSAGE_WATCH_AUTO_TIMEOUT_MS ?? KEEP_LATEST.timeoutMs),
  npmBin = env.CCUSAGE_WATCH_NPM || findCcusage(env, 'npm'),
  niceBin = env.CCUSAGE_WATCH_NICE ?? findCcusage(env, 'nice'),
  beatMs = Number(env.CCUSAGE_WATCH_BEAT_MS ?? LIMITS.beatMs),
  clock = () => Date.now(),
  pollMs = Number(env.CCUSAGE_WATCH_POLL_MS ?? 1_500),
  retryMs = Number(env.CCUSAGE_WATCH_RETRY_MS ?? 3_000),
  keepMs = KEEP_MS,
  sleep = (ms, signal) => delay(ms, undefined, { signal }),
} = {}) {
  const orca = createOrca({ bin: orcaBin, runner });
  const history = createHistory({ storage });
  let jobs = 0;
  let job = null;
  let dropTimer = null;
  let closed = false;
  let known = [];
  const folders = new Map();
  const tokens = new Map();
  // Each host's last outcome: { code, installable }. Writes are refused for hosts not reached.
  const health = new Map();
  // Each host's last read ccusage: { code, version, installable }, from a load, a check or an update.
  const versions = new Map();
  const reached = (key) => {
    const last = health.get(key);
    return !last || REACHED.has(last.code) ? '' : UNREACHED[last.code] ?? 'not connected at the last Refresh';
  };

  async function configs() {
    const all = await storage.get(CONFIG_KEY);
    return all && typeof all === 'object' ? all : {};
  }

  // A failed read means the defaults: online, cost, by machine, Keep ccusage latest on.
  async function settings() {
    try {
      return cleanSettings(await storage.get(SETTINGS_KEY));
    } catch {
      return cleanSettings(null);
    }
  }
  const offline = async () => (await settings()).offline;

  // The version the last Check got from npm. Storage is untrusted: it is only used if it is a plain
  // x.y.z, so nothing odd can reach a command.
  let latestSeen = null;
  async function readLatest() {
    try {
      const stored = await storage.get(LATEST_KEY);
      latestSeen = isVersion(stored?.version) && Number.isFinite(stored.at) ? { version: stored.version, at: stored.at } : null;
    } catch {
      latestSeen = null;
    }
    return latestSeen;
  }
  // A failed read of the consent or of the tries means no consent: nothing is updated.
  async function readConsent() {
    try {
      return cleanConsent(await storage.get(CONSENT_KEY));
    } catch {
      return cleanConsent(null);
    }
  }
  async function readAttempts() {
    try {
      const stored = await storage.get(ATTEMPTS_KEY);
      return Object.fromEntries(Object.entries(stored && typeof stored === 'object' ? stored : {})
        .filter(([key, at]) => HOST_KEY.test(key) && Number.isFinite(at)));
    } catch {
      return {};
    }
  }
  const target = async () => (await readLatest())?.version ?? CCUSAGE_VERSION;

  // Config is kept by host key. Version 1.1.0 kept it by the bare id; that is still read.
  async function configFor(key) {
    const all = await configs();
    const stored = all[key] ?? all[key.slice(key.indexOf(':') + 1)];
    return stored ? validate(stored) : { ...EMPTY, env: {}, skip: [] };
  }

  // What an install on this machine would need and the worker's PATH does not have.
  const lacking = () => ['npm', 'node'].filter((tool) => !findCcusage(env, tool)).join(' and ');

  async function runLocal(config, lockSkips, cached, { timeoutMs: limit, signal }, since = '') {
    const bin = findCcusage(env, config.ccusage);
    if (!bin) throw Object.assign(new Error('not found'), { code: 'missing', detail: lacking() });
    if (signal?.aborted) throw Object.assign(new Error('cancelled'), { code: 'cancelled' });
    const local = createRunner({ env: localEnv(cleanEnv(env), envFor(config, lockSkips), bin) });
    const stop = () => local.close();
    signal?.addEventListener('abort', stop);
    job.runners.add(local);
    try {
      // nice becomes ccusage (exec), so its exit code, its output and its process id are ccusage's own.
      // A ccusage that is not there is started plainly, so it is still reported as missing.
      const argv = ccusageArgs(cached, config, since);
      const command = niceBin && executable(bin) ? [niceBin, [...NICE, bin, ...argv]] : [bin, argv];
      const { code, stdout, stderr } = await local.run(...command, {
        timeoutMs: limit, maxOutput: LOCAL_MAX_OUTPUT,
      }).catch((error) => {
        if (error.code === 'missing') error.detail = lacking();
        throw error;
      });
      if (signal?.aborted) throw Object.assign(new Error('cancelled'), { code: 'cancelled' });
      if (code !== 0) throw Object.assign(new Error(`exit ${code}`), { code: 'failed', detail: stderr });
      try {
        return { raw: JSON.parse(stdout), stderr, mode: since ? 'since' : 'full' };
      } catch {
        throw Object.assign(new Error('ccusage output was not JSON'), { code: 'bad_output' });
      }
    } finally {
      signal?.removeEventListener('abort', stop);
      job.runners.delete(local);
    }
  }

  function onHost(host, config, script, { timeoutMs: limit, signal, ...more }) {
    return runOnHost({
      orca,
      target: host.kind === 'environment' ? host.id : 'local',
      hostId: 'local',
      folder: config.folder,
      script,
      timeoutMs: limit,
      pollMs,
      sleep,
      signal,
      ...more,
      onFolders: (list) => folders.set(host.key, list),
    });
  }

  // `ccusage --version` on this machine: its version, or null when it printed none. A missing
  // ccusage throws code 'missing'.
  async function localVersion(config, { timeoutMs: limit, signal }) {
    const bin = findCcusage(env, config.ccusage);
    if (!bin) throw Object.assign(new Error('not found'), { code: 'missing', detail: lacking() });
    if (signal?.aborted) throw Object.assign(new Error('cancelled'), { code: 'cancelled' });
    const local = createRunner({ env: localEnv(cleanEnv(env), {}, bin) });
    const stop = () => local.close();
    signal?.addEventListener('abort', stop);
    job.runners.add(local);
    try {
      const { code, stdout } = await local.run(bin, ['--version'], { timeoutMs: limit, maxOutput: 64 * 1024 });
      return code === 0 ? parseInstalled(stdout) : null;
    } finally {
      signal?.removeEventListener('abort', stop);
      job.runners.delete(local);
    }
  }

  // One time limit for the whole load of a host, retries included. seen(version) hears the version
  // the host reported, before its numbers come in. incremental: { since, version } asks for the days
  // from `since` on, but only where ccusage says it is `version`; the answer's mode says what ran.
  async function load(host, config, cached, signal, seen, incremental = null) {
    const deadline = Date.now() + timeoutMs;
    const tooLong = () => Object.assign(new Error(`no answer in ${span(timeoutMs)}`), { code: 'timeout', ranMs: timeoutMs });
    const limits = () => {
      const left = deadline - Date.now();
      if (left <= 0) throw tooLong();
      return { timeoutMs: left, signal };
    };
    const attempt = host.kind === 'local'
      ? async (lockSkips) => {
        const version = await localVersion(config, { ...limits(), timeoutMs: Math.min(limits().timeoutMs, LIMITS.versionMs) }).catch(() => null);
        seen(version);
        const since = incremental && version === incremental.version ? incremental.since : '';
        return runLocal(config, lockSkips, cached, limits(), since).catch((error) => { throw error.code === 'timeout' ? tooLong() : error; });
      }
      : async (lockSkips) => {
        const block = await onHost(host, config, loadScript(config, lockSkips, cached, incremental), { ...limits(), startMs, graceMs: LIMITS.graceMs })
          .catch((error) => { throw error.ranMs ? tooLong() : error; });
        seen(parseInstalled(block.version));
        return readLoad(block);
      };
    const result = await withSkips(attempt, { sleep: (ms) => sleep(ms, signal), retryMs });
    const byConfig = config.skip.map((agent) => ({ agent, reason: 'left out in Config' }));
    return { ...result, transient: result.skipped.length > 0, skipped: [...byConfig, ...result.skipped] };
  }

  // Records what a host said about its ccusage, and the note a result from an old one carries.
  function noteVersion(entry, version, latest, placeholder = false) {
    versions.set(entry.host.key, { code: 'ok', version, installable: false });
    entry.version = version ?? '';
    const behind = isVersion(latest) && (!version || compareVersions(version, latest) < 0);
    entry.outdated = placeholder || behind ? OUTDATED_NOTE : '';
  }

  const when = (ms) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ');

  // What the row says about the cache after a load: the mode that ran and why, in plain words.
  const cacheLine = ({ mode, why, since, days, saved }) => {
    if (mode === 'incremental') {
      return `Refreshed ${days} day${days === 1 ? '' : 's'} since ${since}; older days come from the cache`;
    }
    const first = why === 'missing' || why === 'requested';
    const head = first ? (why === 'missing' ? 'First load: ccusage was asked for everything' : 'All history reloaded')
      : `Cache rebuilt: ${REASONS[why] ?? why}`;
    return saved === false ? `${head} (not cached)` : head;
  };

  // The report of a host as the page takes it, in parts under the 1 MiB answer limit.
  function setParts(entry, report, skipped) {
    const text = JSON.stringify({ ...report, skipped });
    entry.parts = [];
    for (let at = 0; at < text.length; at += PART) entry.parts.push(text.slice(at, at + PART));
  }

  async function loadHost(entry, cached, signal, { force = false } = {}) {
    entry.state = 'running';
    entry.step = 'loading';
    entry.startedAt = Date.now();
    const latest = (await readLatest())?.version;
    const key = entry.host.key;
    let version;
    let slow = false;
    let read = { record: null, why: 'missing' };
    try {
      const config = await configFor(key);
      read = await history.read(key);
      const now = clock();
      let decision = plan({ read, force, config, offline: cached, now, since: dashed(config.options?.since) });
      const expected = read.record?.meta.ccusage;
      if (decision.mode === 'incremental' && !isVersion(expected)) decision = { mode: 'full', why: 'version' };
      const incremental = decision.mode === 'incremental' ? { since: decision.since, version: expected } : null;
      const result = await load(entry.host, config, cached, signal, (value) => { version = value; }, incremental);
      const { skipped, unpriced, transient } = result;
      if (signal?.aborted) throw Object.assign(new Error('cancelled'), { code: 'cancelled' });
      const report = normalize(result.raw);
      report.unpriced = [...new Set([...report.unpriced, ...unpriced.map((n) => n.slice(0, 300))])].sort();
      const ran = incremental && result.mode === 'since' ? 'incremental' : 'full';
      const why = ran === 'full' ? (incremental ? 'version' : decision.why) : '';
      const stamp = { host: key, config, offline: cached, version: version ?? '', now };
      let shown = report;
      let info;
      let warn = '';
      if (ran === 'incremental') {
        try {
          if (transient) throw new HistoryError(`${skipped.filter((s) => s.reason !== 'left out in Config').map((s) => `${s.agent}: ${s.reason}`).join(', ')}, so the days it returned are not complete`);
          checkIncremental(result.raw, { since: incremental.since, until: dashed(config.options?.until), today: dayOf(now) });
          const merged = mergeIncremental(read.record, report, { since: incremental.since, ...stamp });
          await history.write(key, merged.record);
          shown = toReport(merged.record);
          info = { mode: 'incremental', since: incremental.since, days: merged.refreshed, approx: merged.approx, record: merged.record };
        } catch (error) {
          if (error.code === 'cancelled') throw error;
          // Nothing wrong is ever shown or kept: the old cache stays as it was, and the row says why.
          shown = toReport(read.record);
          warn = error instanceof HistoryError
            ? `The new days were not used (${error.message}); showing the cache from ${when(read.record.meta.fetchedAt)}. Press Reload all history to read everything again.`
            : `The cache could not be updated (${scrub(error.message, 120)}); showing the cache from ${when(read.record.meta.fetchedAt)}.`;
          info = { mode: 'kept', record: read.record };
        }
      } else {
        const record = fromFull(report, { ...stamp, since: dashed(config.options?.since) });
        let saved = !transient;
        if (saved) {
          try {
            await history.write(key, record);
          } catch (error) {
            saved = false;
            warn = `This load could not be cached (${scrub(error.message, 120)}), so the next Refresh reads everything again.`;
          }
        }
        shown = toReport(record);
        info = { mode: 'full', why, saved, record };
        if (transient) warn = 'This load was not cached because an agent was locked; the old cache, if any, was kept.';
      }
      noteVersion(entry, version ?? null, latest, shown.placeholder);
      setParts(entry, shown, skipped);
      entry.state = 'ok';
      entry.code = 'ok';
      entry.skipped = skipped;
      entry.message = '';
      entry.installable = false;
      entry.cache = {
        mode: info.mode,
        text: info.mode === 'kept' ? warn : cacheLine(info),
        warn: info.mode === 'kept' ? '' : warn,
        kept: info.mode === 'kept',
        through: info.record.meta.through,
        fetchedAt: info.record.meta.fetchedAt,
        ccusage: info.record.meta.ccusage,
        days: info.record.days.length,
        refreshed: info.days ?? info.record.days.length,
        approx: info.approx ?? info.record.sessions.filter((s) => s.approx).length,
        stale: false,
      };
    } catch (error) {
      const code = signal?.aborted ? 'cancelled' : error.code;
      slow = code === 'timeout' && Boolean(error.ranMs);
      entry.state = 'error';
      entry.code = code ?? 'error';
      entry.message = message(entry.host, { ...error, message: error.message, code });
      entry.installable = code === 'missing' && !error.detail;
      if (version) noteVersion(entry, version, latest);
      else if (code !== 'cancelled' && !slow) versions.set(key, { code: entry.code, version: null, installable: entry.installable });
      // The cache was not touched. Its days are shown, labelled, so a failed Refresh still has numbers.
      if (read.record) {
        setParts(entry, toReport(read.record), []);
        entry.cache = {
          mode: 'stale', text: `Showing the cache from ${when(read.record.meta.fetchedAt)}; it was not changed.`,
          warn: '', kept: true, stale: true, through: read.record.meta.through, fetchedAt: read.record.meta.fetchedAt,
          ccusage: read.record.meta.ccusage, days: read.record.days.length, refreshed: 0, approx: read.record.sessions.filter((s) => s.approx).length,
        };
      }
    }
    health.set(key, { code: slow ? 'slow' : entry.code, installable: entry.installable });
    entry.refreshedAt = Date.now();
  }

  // One install of `version` on a host: by hand (Update, Install) or unattended (ensure).
  async function installOn(entry, version, { timeoutMs: limit, signal, ensure = false }) {
    const config = await configFor(entry.host.key);
    const script = ensure ? ensureScript(config, version) : updateScript(config, version);
    const block = await onHost(entry.host, config, script, { timeoutMs: limit, signal });
    const result = updateResult(entry.host, block, version);
    if (result.ok) {
      versions.set(entry.host.key, { code: 'ok', version: parseInstalled(block.version) ?? version, installable: false });
      health.set(entry.host.key, { code: 'ok', installable: false });
    }
    return result;
  }

  async function updateHost(entry, version, signal) {
    entry.state = 'running';
    entry.step = 'updating';
    entry.startedAt = Date.now();
    try {
      const result = await installOn(entry, version, { timeoutMs: writeTimeoutMs, signal });
      entry.state = result.ok ? 'ok' : 'error';
      entry.code = result.ok ? 'ok' : 'failed';
      entry.fix = result.fix;
      entry.message = result.text;
    } catch (error) {
      const code = signal?.aborted ? 'cancelled' : error.code;
      entry.state = 'error';
      entry.code = code ?? 'error';
      entry.message = message(entry.host, { ...error, message: error.message, code });
      if (!REACHED.has(entry.code)) health.set(entry.host.key, { code: entry.code, installable: false });
    }
    entry.refreshedAt = Date.now();
  }

  const newEntry = (host) => ({
    host, state: 'waiting', step: '', code: '', fix: '', message: '', note: '', installable: false, parts: null, cache: null,
    skipped: [], startedAt: null, refreshedAt: null, version: '', outdated: '', update: '',
  });
  const skippedEntry = ({ host, reason }) => ({ ...newEntry(host), state: 'skipped', code: 'skipped', message: reason });
  const listed = () => known.map(({ key, id, name, kind, also }) => ({ key, id, name, kind, also }));

  // The nodes Orca lists: this machine and its saved servers. Only the server list is required;
  // the runtime id and the machine name only fold and name this machine.
  async function listHosts() {
    const [environments, status, named] = await Promise.allSettled([
      orca(['environment', 'list', '--json']),
      orca(['status', '--json']),
      orca(['host', 'name', '--json']),
    ]);
    if (environments.status === 'rejected') throw environments.reason;
    const value = (r) => (r.status === 'fulfilled' ? r.value : null);
    return parseNodes({ environments: environments.value, status: value(status), named: value(named) });
  }

  // The host list a job works on; the latest one replaces the last.
  async function readHosts(current) {
    try {
      known = await listHosts();
    } catch (error) {
      known = [{ ...LOCAL, also: [] }];
      current.warning = `could not list Orca's servers: ${message({ name: 'orca' }, error)}`;
    }
    current.known = listed();
    for (const key of [...health.keys(), ...versions.keys()]) {
      if (!known.some((h) => h.key === key)) {
        health.delete(key);
        versions.delete(key);
      }
    }
  }

  // Before a load: the hosts Keep ccusage latest may update now, each with the exact version.
  async function planFor(hosts) {
    const [{ keepLatest }, latest, consent, attempts] = await Promise.all([settings(), readLatest(), readConsent(), readAttempts()]);
    const blocked = new Set(hosts.filter((h) => reached(h.key)).map((h) => h.key));
    return planUpdates({ keepLatest, latest: latest?.version, consent, attempts, hosts, versions, blocked, now: clock() });
  }

  // The unattended update of one host. It never throws: whatever happens, the load goes on with what
  // is installed, and the row says what was tried. The try is recorded first, so a crash cannot
  // make the next Refresh try again at once.
  async function keepLatest(entry, version, signal) {
    entry.state = 'running';
    entry.step = 'updating';
    entry.startedAt = Date.now();
    const key = entry.host.key;
    try {
      await storage.set(ATTEMPTS_KEY, { ...(await readAttempts()), [key]: clock() });
      const result = await installOn(entry, version, { timeoutMs: autoTimeoutMs, signal, ensure: true });
      entry.update = result.ok ? `Keep ccusage latest: ${result.text}` : `Keep ccusage latest: update failed, loaded with the installed version. ${result.text}`;
    } catch (error) {
      const code = signal?.aborted ? 'cancelled' : error.code;
      entry.update = `Keep ccusage latest: update failed, loaded with the installed version. ${message(entry.host, { ...error, message: error.message, code })}`;
    }
  }

  // A server that was removed from Orca takes its cache with it. Only after a good list: a failed
  // `orca environment list` must never empty the caches of servers that are still there.
  async function dropOrphans(current) {
    if (current.warning) return;
    try {
      for (const key of await history.keys()) {
        const host = hostOfKey(key);
        if (host && !known.some((h) => h.key === host)) await history.clear(host);
      }
    } catch {
      // A cache that cannot be listed stays where it is.
    }
  }

  async function runLoad(current, key, force) {
    await readHosts(current);
    await dropOrphans(current);
    const targets = key === 'all' ? known : known.filter((h) => h.key === key);
    if (!targets.length) current.warning = 'that host is no longer listed by orca';
    current.entries = targets.map(newEntry);
    current.offline = await offline();
    const { signal } = current.abort;
    const plan = await planFor(targets);
    await Promise.all(current.entries.map(async (entry) => {
      const step = plan.get(entry.host.key);
      if (step?.version) await keepLatest(entry, step.version, signal);
      else if (step?.why) entry.update = step.why;
      if (signal.aborted) {
        entry.state = 'error';
        entry.code = 'cancelled';
        entry.message = message(entry.host, { code: 'cancelled' });
        return;
      }
      await loadHost(entry, current.offline, signal, { force });
    }));
  }

  // One read of ccusage's version on a host, for a Check.
  async function checkHost(entry, signal) {
    entry.state = 'running';
    entry.step = 'checking';
    entry.startedAt = Date.now();
    const key = entry.host.key;
    try {
      const config = await configFor(key);
      let version;
      if (entry.host.kind === 'local') {
        version = await localVersion(config, { timeoutMs: checkTimeoutMs, signal });
      } else {
        const block = await onHost(entry.host, config, versionScript(config), { timeoutMs: checkTimeoutMs, signal });
        if (block.flags.includes('NO_CCUSAGE')) {
          const lacks = ['NO_NPM', 'NO_NODE'].some((flag) => block.flags.includes(flag));
          throw Object.assign(new Error('not found'), { code: 'missing', detail: lacks ? 'npm or node' : '' });
        }
        version = block.exit === 0 ? parseInstalled(block.version) : null;
      }
      versions.set(key, { code: 'ok', version, installable: false });
      health.set(key, { code: 'ok', installable: false });
      entry.version = version ?? '';
      entry.state = 'ok';
      entry.code = 'ok';
    } catch (error) {
      const code = signal?.aborted ? 'cancelled' : error.code;
      entry.state = 'error';
      entry.code = code ?? 'error';
      entry.message = message(entry.host, { ...error, message: error.message, code });
      entry.installable = code === 'missing' && !error.detail;
      if (code !== 'cancelled') {
        versions.set(key, { code: entry.code, version: null, installable: entry.installable });
        health.set(key, { code: entry.code, installable: entry.installable });
      }
      if (code === 'missing') entry.state = 'ok';
    }
    entry.refreshedAt = Date.now();
  }

  // Check for updates: ask npm once, here, for the latest version; then read each host's own.
  async function runCheck(current) {
    const { signal } = current.abort;
    const runner = createRunner({ env: localEnv(cleanEnv(env), {}, npmBin) });
    current.runners.add(runner);
    let version;
    try {
      version = await lookupLatest({ run: runner.run, bin: npmBin });
    } catch (error) {
      current.warning = signal.aborted ? 'cancelled' : `could not ask npm for the latest ccusage: ${error.message}`;
      return;
    } finally {
      current.runners.delete(runner);
      runner.close();
    }
    latestSeen = { version, at: clock() };
    await storage.set(LATEST_KEY, latestSeen);
    await readHosts(current);
    current.entries = known.map(newEntry);
    await Promise.all(current.entries.map((entry) => checkHost(entry, signal)));
  }

  // Every host of a batch runs on its own, so a slow or failing one never holds the others.
  // Install also keeps the result as the host's note, then loads that host once.
  async function runBatch(current, kind, hosts, skipped, version) {
    current.known = listed();
    current.offline = await offline();
    const ran = hosts.map(newEntry);
    current.entries = [...ran, ...skipped.map(skippedEntry)];
    const { signal } = current.abort;
    await Promise.all(ran.map(async (entry) => {
      await updateHost(entry, version, signal);
      if (kind !== 'install' || entry.state !== 'ok') return;
      entry.note = entry.message;
      await loadHost(entry, current.offline, signal);
    }));
  }

  function view(current) {
    if (!current) return { job: null, running: false };
    return {
      job: current.id,
      kind: current.kind,
      offline: current.offline,
      running: !current.finishedAt,
      cancelling: current.abort.signal.aborted && !current.finishedAt,
      startedAt: current.startedAt,
      finishedAt: current.finishedAt,
      timeoutMs: { load: timeoutMs, check: checkTimeoutMs }[current.kind] ?? writeTimeoutMs,
      latest: latestSeen,
      known: current.known,
      warning: current.warning,
      hosts: current.entries.map((e) => ({
        key: e.host.key,
        id: e.host.id,
        name: e.host.name,
        kind: e.host.kind,
        also: e.host.also,
        state: e.state,
        step: e.step,
        code: e.code,
        fix: e.fix,
        version: versions.get(e.host.key)?.version ?? '',
        status: statusOf({ ...versions.get(e.host.key), latest: latestSeen?.version }),
        outdated: e.outdated,
        update: e.update,
        blocked: reached(e.host.key),
        message: e.message,
        note: e.note,
        installable: e.installable,
        cache: e.cache,
        skipped: e.skipped,
        startedAt: e.startedAt,
        refreshedAt: e.refreshedAt,
        parts: e.parts?.length ?? 0,
      })),
    };
  }

  function drop(current) {
    for (const entry of current.entries) entry.parts = null;
  }

  function start(kind, work) {
    if (job) drop(job);
    clearTimeout(dropTimer);
    jobs += 1;
    const current = {
      id: jobs, kind, startedAt: Date.now(), finishedAt: null, known: [], entries: [],
      warning: '', offline: false, runners: new Set(), abort: new AbortController(),
    };
    job = current;
    // Orca stops a plugin's worker that has had no call for 5 minutes, and a load may take longer with
    // the panel closed. A call to the plugin's own storage counts; its answer is not used.
    current.beat = setInterval(() => { Promise.resolve().then(() => storage.keys()).catch(() => {}); }, beatMs);
    current.beat.unref?.();
    work(current).finally(() => {
      clearInterval(current.beat);
      current.finishedAt = Date.now();
      if (closed) return drop(current);
      dropTimer = setTimeout(() => drop(current), keepMs);
      dropTimer.unref?.();
    });
    return view(current);
  }

  const busy = () => Boolean(job && !job.finishedAt);
  const hostByKey = (key) => known.find((h) => h.key === key) ?? null;
  const badHost = () => Object.assign(new Error('bad host'), { code: 'invalid_params' });

  // Why a write is not done on this host, or '' when it may be.
  function writeBlock(kind, host) {
    const away = reached(host.key);
    if (away) return away;
    if (kind !== 'install') return '';
    const last = health.get(host.key);
    if (last?.installable) return '';
    if (!last) return 'not loaded yet; Refresh first to see whether ccusage is there';
    if (last.code === 'missing') return 'npm or node was not found there, so it cannot be installed from here';
    return 'ccusage is already there; use Update ccusage in Config';
  }

  return {
    // mode 'incremental' (default): ask ccusage only for the newest days where a cache allows it.
    // mode 'full': Reload all history, a full call that rebuilds the cache of the host(s).
    refresh({ host = 'all', mode = 'incremental' } = {}) {
      if (closed) throw new Error('closed');
      if (busy()) return job.kind === 'load' ? view(job) : { ...view(job), refused: 'busy' };
      const hostId = typeof host === 'string' ? host : 'all';
      return start('load', (current) => runLoad(current, hostId, mode === 'full'));
    },
    // The cache, as the Config area lists it: per host its size and what it holds, never the data.
    async cacheInfo() {
      let nodes = known;
      if (!nodes.length) {
        try {
          nodes = await listHosts();
        } catch {
          nodes = [];
        }
      }
      const keys = new Set(nodes.map((h) => h.key));
      for (const key of await history.keys().catch(() => [])) {
        const host = hostOfKey(key);
        if (host) keys.add(host);
      }
      const name = (key) => nodes.find((h) => h.key === key)?.name ?? key;
      const hosts = await Promise.all([...keys].map(async (key) => ({ ...(await history.info(key)), name: name(key) })));
      return {
        hosts: hosts.filter((h) => h.state !== 'missing'),
        rules: { overlapDays: OVERLAP_DAYS, fullMaxAgeDays: FULL_MAX_AGE_DAYS, maxDays: MAX_DAYS, maxSessions: MAX_SESSIONS },
      };
    },
    // Clear cache: one host or all. The next Refresh then calls everything, like the first one.
    async cacheClear({ host = 'all' } = {}) {
      if (busy()) return { ok: false, refused: 'busy' };
      if (host !== 'all' && !HOST_KEY.test(String(host))) throw badHost();
      const keys = host === 'all' ? (await history.keys()).map(hostOfKey).filter(Boolean) : [host];
      for (const key of keys) await history.clear(key);
      return { ok: true, cleared: keys };
    },

    status: () => view(job),
    // Stops a running job: each host still working ends as cancelled and its terminal is closed.
    cancel() {
      if (!busy()) return { ...view(job), refused: 'nothing_to_cancel' };
      job.abort.abort();
      return view(job);
    },
    take({ job: id, host, part = 0 } = {}) {
      const entry = job?.id === id ? job.entries.find((e) => e.host.key === host) : null;
      const text = entry?.parts?.[part];
      return text === undefined ? null : { part, parts: entry.parts.length, text };
    },
    running: busy,

    // The view settings, and read-only: the version the last Check returned, the consent, whether a job
    // runs (so a panel opened now can show it) and the limit of a load.
    async settingsGet() {
      const [current, latest, consent] = await Promise.all([settings(), readLatest(), readConsent()]);
      return {
        ...current, latest, consent: { decided: consent.decided, allowed: consent.allowed }, running: busy(), loadLimitMs: timeoutMs,
      };
    },
    async settingsSet(change = {}) {
      const checked = checkChange(change);
      const current = await settings();
      if ('offline' in checked && busy()) return { ok: false, refused: 'busy', settings: current };
      if ('keepLatest' in checked && busy()) return { ok: false, refused: 'busy', settings: current };
      const next = apply(current, checked);
      await storage.set(SETTINGS_KEY, next);
      return { ok: true, settings: next };
    },

    // Check for updates: one npm lookup here, then each host's own version.
    check() {
      if (closed) throw new Error('closed');
      if (busy()) return job.kind === 'check' ? view(job) : { ...view(job), refused: 'busy' };
      return start('check', runCheck);
    },

    // The one-time consent for Keep ccusage latest. Asks only when the switch is on, a version is
    // known and a listed host has not been asked about; all: true lists every host to change ticks.
    async consentGet({ all = false } = {}) {
      const [{ keepLatest: on }, latest, consent] = await Promise.all([settings(), readLatest(), readConsent()]);
      if (!on || !latest) return { ok: true, needed: false };
      let hosts;
      try {
        hosts = await listHosts();
      } catch (error) {
        return { ok: false, error: `could not list Orca's servers: ${message({ name: 'orca' }, error)}` };
      }
      const asking = all ? hosts : unasked(consent, hosts);
      if (!asking.length) return { ok: true, needed: false };
      const items = await Promise.all(asking.map(async ({ key, name }) => ({
        key, name,
        allowed: consent.decided.includes(key) ? consent.allowed.includes(key) : true,
        command: installText(await configFor(key), latest.version),
      })));
      const token = randomUUID();
      tokens.set(token, { consent: true, hosts: items.map((i) => i.key), until: Date.now() + TOKEN_MS });
      return {
        ok: true, needed: true, token, version: latest.version, items,
        everyHours: Math.round(KEEP_LATEST.everyMs / 3_600_000),
      };
    },
    async consentSave({ token, allowed } = {}) {
      const ticket = tokens.get(String(token));
      tokens.delete(String(token));
      if (!ticket?.consent || ticket.until < Date.now()) return { ok: false, refused: 'not_confirmed' };
      const ticked = Array.isArray(allowed) ? allowed.map(String) : [];
      const next = decide(await readConsent(), ticket.hosts, ticked);
      await storage.set(CONSENT_KEY, next);
      return { ok: true, consent: { decided: next.decided, allowed: next.allowed } };
    },

    async configGet({ host } = {}) {
      if (!HOST_KEY.test(String(host))) throw badHost();
      const local = host === LOCAL.key;
      return {
        host,
        config: await configFor(host),
        detected: {
          ccusage: local ? findCcusage(env) ?? '' : 'ccusage',
          folders: folders.get(host) ?? [],
        },
        // The table the Config area draws itself from, and what the command would be now.
        model: { options: OPTIONS, harnesses: HARNESSES, fixed: FIXED, notApplicable: NOT_APPLICABLE, schemaVersion: SCHEMA_VERSION, baseVersion: BASE_VERSION },
        preview: commandPreview(await configFor(host), { offline: await offline() }),
        version: await target(),
      };
    },
    // The command a draft Config would make, and what is wrong with it, without storing anything.
    async configPreview({ host, config } = {}) {
      if (!HOST_KEY.test(String(host))) throw badHost();
      const { config: clean, errors } = checkConfig(config);
      return { ok: !Object.keys(errors).length, errors, config: clean, preview: commandPreview(clean, { offline: await offline() }) };
    },
    // One host: { host, config }. Several: { items: [{ host, config }] }, each stored under its own
    // host key. Everything is checked first, so nothing is stored unless every host's is valid.
    async configSave({ host, config, items } = {}) {
      const list = Array.isArray(items) ? items : [{ host, config }];
      if (!list.length || list.length > 100 || !list.every((item) => HOST_KEY.test(String(item?.host)))) throw badHost();
      const checked = [];
      for (const item of list) {
        try {
          checked.push([item.host, validate(item.config)]);
        } catch (error) {
          const name = hostByKey(item.host)?.name;
          return { ok: false, error: list.length > 1 && name ? `${name}: ${error.message}` : error.message };
        }
      }
      const all = await configs();
      for (const [key, value] of checked) all[key] = value;
      await storage.set(CONFIG_KEY, all);
      return { ok: true, config: checked[0][1], saved: checked.map(([key]) => key) };
    },

    // What Update or Install would do on those hosts, for the person to read before confirming one
    // time for the batch. hosts is a list of host keys or 'all'. A host that was not reached at the
    // last load, or where Install does not apply, is listed as skipped with the reason.
    async preview({ kind, host, hosts } = {}) {
      if (kind !== 'update' && kind !== 'install') throw Object.assign(new Error('bad kind'), { code: 'invalid_params' });
      if (!known.length) return { ok: false, error: 'Refresh first, so the host is known.' };
      const asked = hosts === 'all' ? known.map((h) => h.key) : [...new Set(Array.isArray(hosts) ? hosts : [host])];
      if (!asked.length || asked.length > 100 || !asked.every((key) => HOST_KEY.test(String(key)))) throw badHost();
      const items = [];
      const skipped = [];
      const version = await target();
      for (const key of asked) {
        const found = hostByKey(key);
        const reason = found ? writeBlock(kind, found) : 'Orca does not list it now; Refresh again';
        if (reason) skipped.push({ key, name: found?.name ?? key, reason });
        else items.push({ key, name: found.name, command: installText(await configFor(key), version) });
      }
      if (!items.length) {
        return { ok: false, error: `Nothing to ${kind} here: ${skipped.map((s) => `${s.name} (${s.reason})`).join('; ')}.`, skipped };
      }
      const token = randomUUID();
      tokens.set(token, { kind, version, hosts: items.map((i) => i.key), skipped, until: Date.now() + TOKEN_MS });
      const where = items.length === 1 ? items[0].name : `${items.length} hosts`;
      const then = kind === 'install' ? ', then loads each host\'s usage once' : '';
      const minutes = Math.round(writeTimeoutMs / 60_000);
      return {
        ok: true, token, kind, items, skipped,
        title: `Install ccusage ${version} on ${where}?`,
        detail: `Runs the command below on ${items.length === 1 ? 'that host' : 'each host listed, each on its own with a limit of '
        + `${minutes} min`}, then ccusage --version${then}. Which npm command runs is decided on the host. npm downloads the package from the npm registry. `
        + (latestSeen ? `${version} is the version npm reported at the last Check for updates.`
          : `No Check for updates yet: ${version} is the version this plugin ships with.`),
      };
    },
    run({ token } = {}) {
      if (busy()) return { ...view(job), refused: 'busy' };
      const ticket = tokens.get(String(token));
      tokens.delete(String(token));
      if (!ticket?.kind || ticket.until < Date.now()) return { refused: 'not_confirmed' };
      const place = (key, name) => hostByKey(key) ?? { key, id: key.split(':')[1], name, kind: 'environment', also: [] };
      const hosts = ticket.hosts.map(hostByKey).filter(Boolean);
      if (!hosts.length) return { refused: 'unknown_host' };
      const gone = ticket.hosts.filter((key) => !hostByKey(key))
        .map((key) => ({ key, name: key, reason: 'Orca does not list it now' }));
      const skipped = [...ticket.skipped, ...gone].map(({ key, name, reason }) => ({ host: place(key, name), reason }));
      return start(ticket.kind, (current) => runBatch(current, ticket.kind, hosts, skipped, ticket.version));
    },

    close() {
      closed = true;
      clearTimeout(dropTimer);
      if (job) {
        clearInterval(job.beat);
        job.runners.forEach((r) => r.close());
        drop(job);
      }
      runner.close();
      job = null;
    },
  };
}
