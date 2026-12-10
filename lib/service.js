// One job at a time, for every panel: a load, an update or an install, over one host or several. A
// load requested while one runs joins it; anything else is refused until it ends. Any job can be
// cancelled. Every host of a job runs on its own, within its own time limit, so a slow or failing
// host holds nothing up, and a load's result can be taken as soon as it is in. Load results stay in
// memory only until the panels have had time to take them. Update and Install change hosts, so
// each batch needs one confirmation token the page got from preview() and showed to the person,
// with every host it touches and the command for each. Install is Update for a host whose last load
// found no ccusage, followed by one load of that host. A host that was not reachable at the last
// load is never written to: it is listed as skipped, with the reason.
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { ccusageArgs, findCcusage, localEnv, withSkips } from './ccusage.js';
import { AGENT_ENV, CCUSAGE_VERSION, EMPTY, envFor, validate } from './config.js';
import { readLoad } from './extract.js';
import { HOST_KEY, LOCAL, parseNodes } from './hosts.js';
import { cleanEnv, createOrca, findOrca } from './orca.js';
import { runOnHost } from './remote.js';
import { normalize } from './report.js';
import { installText, loadScript, updateScript } from './scripts.js';
import { createRunner } from './spawn.js';

// A panel answer may be at most 1 MiB; JSON text is cut into parts well under that.
const PART = 300_000;
const KEEP_MS = 120_000;
const TOKEN_MS = 120_000;
const LOCAL_MAX_OUTPUT = 256 * 1024 * 1024;
const CONFIG_KEY = 'hosts';
const SETTINGS_KEY = 'settings';
// Offline changes the next load; metric and by only change the chart.
const CHOICES = Object.freeze({ metric: ['cost', 'tokens'], by: ['machine', 'harness', 'model'] });

// A stored value read back: anything unexpected, or nothing, is the default.
function cleanSettings(raw) {
  const value = raw && typeof raw === 'object' ? raw : {};
  const pick = (name) => (CHOICES[name].includes(value[name]) ? value[name] : CHOICES[name][0]);
  return { offline: value.offline === true, metric: pick('metric'), by: pick('by') };
}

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
    case 'timeout': return `${name} did not answer in time (${error.message.replace(/^no answer in /, '')})`;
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

// What an update reports, from the block its script printed. The fix used is always said.
function updateResult(host, block) {
  const name = host.name;
  const fix = parseFix(block.fix);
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
  const version = scrub(block.version, 120);
  if (!version.includes(CCUSAGE_VERSION)) {
    return {
      ok: false, fix: fix.kind,
      text: `ccusage ${CCUSAGE_VERSION} was installed on ${name} (${how}), but ccusage --version says: ${version || 'nothing'}`,
    };
  }
  return { ok: true, fix: fix.kind, text: `ccusage ${CCUSAGE_VERSION} installed on ${name}: ${how}; ccusage --version says: ${version}` };
}

// Where a host stands after its last load or write, by the code that ended it. A host that was
// reached (it answered, even if ccusage was missing or failed) may be written to; one that was not
// is skipped, with the reason.
const REACHED = new Set(['ok', 'missing', 'failed', 'locked', 'bad_output']);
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
  };
}

export function createService({
  env = process.env,
  runner = createRunner({ env: cleanEnv(env) }),
  orcaBin = findOrca(env),
  storage = memoryStore(),
  timeoutMs = Number(env.CCUSAGE_WATCH_TIMEOUT_MS ?? 180_000),
  writeTimeoutMs = Number(env.CCUSAGE_WATCH_WRITE_TIMEOUT_MS ?? 600_000),
  pollMs = Number(env.CCUSAGE_WATCH_POLL_MS ?? 1_500),
  retryMs = Number(env.CCUSAGE_WATCH_RETRY_MS ?? 3_000),
  keepMs = KEEP_MS,
  sleep = (ms, signal) => delay(ms, undefined, { signal }),
} = {}) {
  const orca = createOrca({ bin: orcaBin, runner });
  let jobs = 0;
  let job = null;
  let dropTimer = null;
  let closed = false;
  let known = [];
  const folders = new Map();
  const tokens = new Map();
  // Each host's last outcome: { code, installable }. Writes are refused for hosts not reached.
  const health = new Map();
  const reached = (key) => {
    const last = health.get(key);
    return !last || REACHED.has(last.code) ? '' : `${UNREACHED[last.code] ?? 'not connected at the last Refresh'}`;
  };

  async function configs() {
    const all = await storage.get(CONFIG_KEY);
    return all && typeof all === 'object' ? all : {};
  }

  // A failed read means the defaults: online, cost, by machine.
  async function settings() {
    try {
      return cleanSettings(await storage.get(SETTINGS_KEY));
    } catch {
      return cleanSettings(null);
    }
  }
  const offline = async () => (await settings()).offline;

  // Config is kept by host key. Version 1.1.0 kept it by the bare id; that is still read.
  async function configFor(key) {
    const all = await configs();
    const stored = all[key] ?? all[key.slice(key.indexOf(':') + 1)];
    return stored ? validate(stored) : { ...EMPTY, env: {}, skip: [] };
  }

  // What an install on this machine would need and the worker's PATH does not have.
  const lacking = () => ['npm', 'node'].filter((tool) => !findCcusage(env, tool)).join(' and ');

  async function runLocal(config, lockSkips, cached, { timeoutMs: limit, signal }) {
    const bin = findCcusage(env, config.ccusage);
    if (!bin) throw Object.assign(new Error('not found'), { code: 'missing', detail: lacking() });
    if (signal?.aborted) throw Object.assign(new Error('cancelled'), { code: 'cancelled' });
    const local = createRunner({ env: localEnv(cleanEnv(env), envFor(config, lockSkips), bin) });
    const stop = () => local.close();
    signal?.addEventListener('abort', stop);
    job.runners.add(local);
    try {
      const { code, stdout, stderr } = await local.run(bin, ccusageArgs(cached), {
        timeoutMs: limit, maxOutput: LOCAL_MAX_OUTPUT,
      }).catch((error) => {
        if (error.code === 'missing') error.detail = lacking();
        throw error;
      });
      if (signal?.aborted) throw Object.assign(new Error('cancelled'), { code: 'cancelled' });
      if (code !== 0) throw Object.assign(new Error(`exit ${code}`), { code: 'failed', detail: stderr });
      try {
        return { raw: JSON.parse(stdout), stderr };
      } catch {
        throw Object.assign(new Error('ccusage output was not JSON'), { code: 'bad_output' });
      }
    } finally {
      signal?.removeEventListener('abort', stop);
      job.runners.delete(local);
    }
  }

  function onHost(host, config, script, { timeoutMs: limit, signal }) {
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
      onFolders: (list) => folders.set(host.key, list),
    });
  }

  // One time limit for the whole load of a host, retries included.
  async function load(host, config, cached, signal) {
    const deadline = Date.now() + timeoutMs;
    const limits = () => {
      const left = deadline - Date.now();
      if (left <= 0) throw Object.assign(new Error(`no answer in ${Math.round(timeoutMs / 1000)} s`), { code: 'timeout' });
      return { timeoutMs: left, signal };
    };
    const attempt = host.kind === 'local'
      ? (lockSkips) => runLocal(config, lockSkips, cached, limits())
      : async (lockSkips) => readLoad(await onHost(host, config, loadScript(config, lockSkips, cached), limits()));
    const result = await withSkips(attempt, { sleep: (ms) => sleep(ms, signal), retryMs });
    const byConfig = config.skip.map((agent) => ({ agent, reason: 'left out in Config' }));
    return { ...result, skipped: [...byConfig, ...result.skipped] };
  }

  async function loadHost(entry, cached, signal) {
    entry.state = 'running';
    entry.startedAt = Date.now();
    try {
      const config = await configFor(entry.host.key);
      const { raw, skipped, unpriced } = await load(entry.host, config, cached, signal);
      const report = normalize(raw);
      report.unpriced = [...new Set([...report.unpriced, ...unpriced.map((n) => n.slice(0, 300))])].sort();
      const text = JSON.stringify({ ...report, skipped });
      entry.parts = [];
      for (let at = 0; at < text.length; at += PART) entry.parts.push(text.slice(at, at + PART));
      entry.state = 'ok';
      entry.code = 'ok';
      entry.skipped = skipped;
      entry.message = '';
      entry.installable = false;
    } catch (error) {
      const code = signal?.aborted ? 'cancelled' : error.code;
      entry.state = 'error';
      entry.code = code ?? 'error';
      entry.message = message(entry.host, { ...error, message: error.message, code });
      entry.installable = code === 'missing' && !error.detail;
    }
    health.set(entry.host.key, { code: entry.code, installable: entry.installable });
    entry.refreshedAt = Date.now();
  }

  async function updateHost(entry, signal) {
    entry.state = 'running';
    entry.startedAt = Date.now();
    try {
      const config = await configFor(entry.host.key);
      const script = updateScript(config);
      const block = await onHost(entry.host, config, script, { timeoutMs: writeTimeoutMs, signal });
      const result = updateResult(entry.host, block);
      entry.state = result.ok ? 'ok' : 'error';
      entry.code = result.ok ? 'ok' : 'failed';
      entry.fix = result.fix;
      entry.message = result.text;
      if (result.ok) health.set(entry.host.key, { code: 'ok', installable: false });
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
    host, state: 'waiting', code: '', fix: '', message: '', note: '', installable: false, parts: null,
    skipped: [], startedAt: null, refreshedAt: null,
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

  async function runLoad(current, key) {
    try {
      known = await listHosts();
    } catch (error) {
      known = [{ ...LOCAL, also: [] }];
      current.warning = `could not list Orca's servers: ${message({ name: 'orca' }, error)}`;
    }
    current.known = listed();
    for (const key of health.keys()) if (!known.some((h) => h.key === key)) health.delete(key);
    const targets = key === 'all' ? known : known.filter((h) => h.key === key);
    if (!targets.length) current.warning = 'that host is no longer listed by orca';
    current.entries = targets.map(newEntry);
    current.offline = await offline();
    await Promise.all(current.entries.map((entry) => loadHost(entry, current.offline, current.abort.signal)));
  }

  // Every host of a batch runs on its own, so a slow or failing one never holds the others.
  // Install also keeps the result as the host's note, then loads that host once.
  async function runBatch(current, kind, hosts, skipped) {
    current.known = listed();
    current.offline = await offline();
    const ran = hosts.map(newEntry);
    current.entries = [...ran, ...skipped.map(skippedEntry)];
    const { signal } = current.abort;
    await Promise.all(ran.map(async (entry) => {
      await updateHost(entry, signal);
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
      timeoutMs: current.kind === 'load' ? timeoutMs : writeTimeoutMs,
      known: current.known,
      warning: current.warning,
      hosts: current.entries.map((e) => ({
        key: e.host.key,
        id: e.host.id,
        name: e.host.name,
        kind: e.host.kind,
        also: e.host.also,
        state: e.state,
        code: e.code,
        fix: e.fix,
        blocked: reached(e.host.key),
        message: e.message,
        note: e.note,
        installable: e.installable,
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
    work(current).finally(() => {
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
    refresh({ host = 'all' } = {}) {
      if (closed) throw new Error('closed');
      if (busy()) return job.kind === 'load' ? view(job) : { ...view(job), refused: 'busy' };
      const hostId = typeof host === 'string' ? host : 'all';
      return start('load', (current) => runLoad(current, hostId));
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

    settingsGet: settings,
    async settingsSet(change = {}) {
      const bad = (text) => Object.assign(new Error(text), { code: 'invalid_params' });
      for (const [name, value] of Object.entries(change)) {
        if (name === 'offline') {
          if (typeof value !== 'boolean') throw bad('offline must be true or false');
        } else if (!Object.hasOwn(CHOICES, name)) {
          throw bad('unknown setting');
        } else if (!CHOICES[name].includes(value)) {
          throw bad(`${name} must be one of ${CHOICES[name].join(', ')}`);
        }
      }
      const current = await settings();
      if ('offline' in change && busy()) return { ok: false, refused: 'busy', settings: current };
      const next = { ...current, ...change };
      await storage.set(SETTINGS_KEY, next);
      return { ok: true, settings: next };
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
        agents: Object.keys(AGENT_ENV),
        version: CCUSAGE_VERSION,
      };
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
      for (const key of asked) {
        const target = hostByKey(key);
        const reason = target ? writeBlock(kind, target) : 'Orca does not list it now; Refresh again';
        if (reason) skipped.push({ key, name: target?.name ?? key, reason });
        else items.push({ key, name: target.name, command: installText(await configFor(key)) });
      }
      if (!items.length) {
        return { ok: false, error: `Nothing to ${kind} here: ${skipped.map((s) => `${s.name} (${s.reason})`).join('; ')}.`, skipped };
      }
      const token = randomUUID();
      tokens.set(token, { kind, hosts: items.map((i) => i.key), skipped, until: Date.now() + TOKEN_MS });
      const where = items.length === 1 ? items[0].name : `${items.length} hosts`;
      const then = kind === 'install' ? ', then loads each host\'s usage once' : '';
      const minutes = Math.round(writeTimeoutMs / 60_000);
      return {
        ok: true, token, kind, items, skipped,
        title: `Install ccusage ${CCUSAGE_VERSION} on ${where}?`,
        detail: `Runs the command below on ${items.length === 1 ? 'that host' : 'each host listed, each on its own with a limit of '
        + `${minutes} min`}, then ccusage --version${then}. Which npm command runs is decided on the host. npm downloads the package from the npm registry.`,
      };
    },
    run({ token } = {}) {
      if (busy()) return { ...view(job), refused: 'busy' };
      const ticket = tokens.get(String(token));
      tokens.delete(String(token));
      if (!ticket || ticket.until < Date.now()) return { refused: 'not_confirmed' };
      const place = (key, name) => hostByKey(key) ?? { key, id: key.split(':')[1], name, kind: 'environment', also: [] };
      const hosts = ticket.hosts.map(hostByKey).filter(Boolean);
      if (!hosts.length) return { refused: 'unknown_host' };
      const gone = ticket.hosts.filter((key) => !hostByKey(key))
        .map((key) => ({ key, name: key, reason: 'Orca does not list it now' }));
      const skipped = [...ticket.skipped, ...gone].map(({ key, name, reason }) => ({ host: place(key, name), reason }));
      return start(ticket.kind, (current) => runBatch(current, ticket.kind, hosts, skipped));
    },

    close() {
      closed = true;
      clearTimeout(dropTimer);
      if (job) {
        job.runners.forEach((r) => r.close());
        drop(job);
      }
      runner.close();
      job = null;
    },
  };
}
