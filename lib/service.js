// One job at a time, for every panel: a load, an update or an install. A load requested while one
// runs joins it; anything else is refused until it ends. Load results stay in memory only until
// the panels have had time to take them. Update and Install change a host, so each needs
// a confirmation token the page got from preview() and showed to the person. Install is Update
// for a host whose last load found no ccusage, followed by one load of that host.
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { ccusageArgs, findCcusage, localEnv, withSkips } from './ccusage.js';
import { AGENT_ENV, CCUSAGE_VERSION, EMPTY, envFor, validate } from './config.js';
import { readLoad } from './extract.js';
import { cleanEnv, createOrca, findOrca } from './orca.js';
import { runOnHost } from './remote.js';
import { normalize } from './report.js';
import { loadScript, updateCommand, updateScript } from './scripts.js';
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
const HOST_ID = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,79}$/;

const NAME_MAX = 80;
const clean = (value) => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, NAME_MAX);
const LOCAL = { id: 'local', name: 'this machine', kind: 'local', connected: true };

export function parseHosts(result) {
  const out = [];
  for (const host of Array.isArray(result?.hosts) ? result.hosts : []) {
    if (!['local', 'ssh', 'environment'].includes(host?.kind)) continue;
    if (typeof host.id !== 'string' || !HOST_ID.test(host.id)) continue;
    out.push({
      id: host.id,
      name: host.kind === 'local' ? 'this machine' : clean(host.name || host.id),
      kind: host.kind,
      connected: host.connected !== false,
    });
  }
  if (!out.some((h) => h.kind === 'local')) out.unshift({ ...LOCAL });
  return out;
}

const firstLine = (text) => String(text ?? '').split('\n').find((l) => l.trim())?.trim().slice(0, 200) ?? '';

export function message(host, error) {
  const name = host.name;
  const detail = firstLine(error?.detail);
  switch (error?.code) {
    case 'missing': return detail
      ? `ccusage not installed on ${name}; ${detail} not found there, so it cannot be installed from here`
      : `ccusage not installed on ${name}`;
    case 'not_connected': return `${name} is not connected`;
    case 'no_project': return `no project on ${name} to start a terminal in`;
    case 'no_folder': return `the project folder set in Config is not a workspace on ${name}`;
    case 'timeout': return `${name} did not answer in time (${error.message.replace(/^no answer in /, '')})`;
    case 'locked': return `${error.message} on ${name}`;
    case 'no_orca': return 'orca CLI not found on this machine';
    case 'invalid_config': return `Config for ${name}: ${error.message}`;
    case 'failed': return `ccusage failed on ${name}${detail ? `: ${detail}` : ''}`;
    default: return `${name}: ${String(error?.message ?? 'failed').slice(0, 200)}`;
  }
}

// What an update reports, from the block its script printed.
function updateResult(host, block) {
  const name = host.name;
  const version = block.version ? `ccusage --version says: ${block.version.slice(0, 120)}` : 'ccusage --version gave nothing';
  if (block.flags.includes('NO_NPM')) return { ok: false, text: `npm not found on ${name}; nothing was installed` };
  if (block.exit !== 0) {
    return { ok: false, text: `npm install failed on ${name}${block.log.length ? `: ${firstLine(block.log.at(-1))}` : ''}` };
  }
  return { ok: true, text: `ccusage ${CCUSAGE_VERSION} installed on ${name}; ${version}` };
}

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
  timeoutMs = Number(env.CCUSAGE_WATCH_TIMEOUT_MS ?? 600_000),
  pollMs = Number(env.CCUSAGE_WATCH_POLL_MS ?? 1_500),
  retryMs = Number(env.CCUSAGE_WATCH_RETRY_MS ?? 3_000),
  keepMs = KEEP_MS,
  sleep = (ms) => delay(ms),
} = {}) {
  const orca = createOrca({ bin: orcaBin, runner });
  let jobs = 0;
  let job = null;
  let dropTimer = null;
  let closed = false;
  let known = [];
  const folders = new Map();
  const tokens = new Map();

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

  async function configFor(hostId) {
    const stored = (await configs())[hostId];
    return stored ? validate(stored) : { ...EMPTY, env: {}, skip: [] };
  }

  // What an install on this machine would need and the worker's PATH does not have.
  const lacking = () => ['npm', 'node'].filter((tool) => !findCcusage(env, tool)).join(' and ');

  async function runLocal(config, lockSkips, cached) {
    const bin = findCcusage(env, config.ccusage);
    if (!bin) throw Object.assign(new Error('not found'), { code: 'missing', detail: lacking() });
    const local = createRunner({ env: localEnv(cleanEnv(env), envFor(config, lockSkips)) });
    job.runners.add(local);
    try {
      const { code, stdout, stderr } = await local.run(bin, ccusageArgs(cached), {
        timeoutMs, maxOutput: LOCAL_MAX_OUTPUT,
      }).catch((error) => {
        if (error.code === 'missing') error.detail = lacking();
        throw error;
      });
      if (code !== 0) throw Object.assign(new Error(`exit ${code}`), { code: 'failed', detail: stderr });
      try {
        return { raw: JSON.parse(stdout), stderr };
      } catch {
        throw Object.assign(new Error('ccusage output was not JSON'), { code: 'bad_output' });
      }
    } finally {
      job.runners.delete(local);
    }
  }

  function onHost(host, config, script) {
    if (!host.connected) throw Object.assign(new Error('not connected'), { code: 'not_connected' });
    return runOnHost({
      orca,
      target: host.kind === 'environment' ? host.id : 'local',
      hostId: host.kind === 'environment' ? 'local' : host.id,
      folder: config.folder,
      script,
      timeoutMs,
      pollMs,
      sleep,
      onFolders: (list) => folders.set(host.id, list),
    });
  }

  async function load(host, config, cached) {
    const attempt = host.kind === 'local'
      ? (lockSkips) => runLocal(config, lockSkips, cached)
      : async (lockSkips) => readLoad(await onHost(host, config, loadScript(config, lockSkips, cached)));
    const result = await withSkips(attempt, { sleep, retryMs });
    const byConfig = config.skip.map((agent) => ({ agent, reason: 'left out in Config' }));
    return { ...result, skipped: [...byConfig, ...result.skipped] };
  }

  async function loadHost(entry, cached) {
    entry.state = 'running';
    try {
      const config = await configFor(entry.host.id);
      const { raw, skipped, unpriced } = await load(entry.host, config, cached);
      const report = normalize(raw);
      report.unpriced = [...new Set([...report.unpriced, ...unpriced.map((n) => n.slice(0, 300))])].sort();
      const text = JSON.stringify({ ...report, skipped });
      entry.parts = [];
      for (let at = 0; at < text.length; at += PART) entry.parts.push(text.slice(at, at + PART));
      entry.state = 'ok';
      entry.skipped = skipped;
      entry.message = '';
    } catch (error) {
      entry.state = 'error';
      entry.message = message(entry.host, error);
      entry.installable = error.code === 'missing' && !error.detail;
    }
    entry.refreshedAt = Date.now();
  }

  async function updateHost(entry) {
    entry.state = 'running';
    try {
      const config = await configFor(entry.host.id);
      const result = updateResult(entry.host, await onHost(entry.host, config, updateScript(config)));
      entry.state = result.ok ? 'ok' : 'error';
      entry.message = result.text;
    } catch (error) {
      entry.state = 'error';
      entry.message = message(entry.host, error);
    }
    entry.refreshedAt = Date.now();
  }

  const newEntry = (host) => ({
    host, state: 'waiting', message: '', note: '', installable: false, parts: null, skipped: [], refreshedAt: null,
  });
  const listed = () => known.map(({ id, name, kind }) => ({ id, name, kind }));

  async function runLoad(current, hostId) {
    try {
      known = parseHosts(await orca(['host', 'list', '--json']));
    } catch (error) {
      known = [{ ...LOCAL }];
      current.warning = `could not list hosts: ${message({ name: 'orca' }, error)}`;
    }
    current.known = listed();
    const targets = hostId === 'all' ? known : known.filter((h) => h.id === hostId);
    if (!targets.length) current.warning = 'that host is no longer listed by orca';
    current.entries = targets.map(newEntry);
    current.offline = await offline();
    await Promise.all(current.entries.map((entry) => loadHost(entry, current.offline)));
  }

  // Install also keeps the result on the row as its note, then loads the host once.
  async function runUpdate(current, kind, host) {
    current.known = listed();
    const entry = newEntry(host);
    current.entries = [entry];
    await updateHost(entry);
    if (kind !== 'install' || entry.state !== 'ok') return;
    entry.note = entry.message;
    current.offline = await offline();
    await loadHost(entry, current.offline);
  }

  function view(current) {
    if (!current) return { job: null, running: false };
    return {
      job: current.id,
      kind: current.kind,
      offline: current.offline,
      running: !current.finishedAt,
      startedAt: current.startedAt,
      finishedAt: current.finishedAt,
      known: current.known,
      warning: current.warning,
      hosts: current.entries.map((e) => ({
        id: e.host.id,
        name: e.host.name,
        kind: e.host.kind,
        state: e.state,
        message: e.message,
        note: e.note,
        installable: e.installable,
        skipped: e.skipped,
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
      warning: '', offline: false, runners: new Set(),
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
  const hostById = (id) => known.find((h) => h.id === id) ?? null;
  const badHost = () => Object.assign(new Error('bad host'), { code: 'invalid_params' });

  return {
    refresh({ host = 'all' } = {}) {
      if (closed) throw new Error('closed');
      if (busy()) return job.kind === 'load' ? view(job) : { ...view(job), refused: 'busy' };
      const hostId = typeof host === 'string' ? host : 'all';
      return start('load', (current) => runLoad(current, hostId));
    },
    status: () => view(job),
    take({ job: id, host, part = 0 } = {}) {
      const entry = job?.id === id ? job.entries.find((e) => e.host.id === host) : null;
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
      if (!HOST_ID.test(String(host))) throw badHost();
      const local = host === 'local';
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
    async configSave({ host, config } = {}) {
      if (!HOST_ID.test(String(host))) throw badHost();
      let checked;
      try {
        checked = validate(config);
      } catch (error) {
        return { ok: false, error: error.message };
      }
      const all = await configs();
      all[host] = checked;
      await storage.set(CONFIG_KEY, all);
      return { ok: true, config: checked };
    },

    // What Update or Install would do on that host, for the person to read before confirming.
    async preview({ kind, host } = {}) {
      if (kind !== 'update' && kind !== 'install') throw Object.assign(new Error('bad kind'), { code: 'invalid_params' });
      const target = hostById(String(host));
      if (!target) return { ok: false, error: 'Refresh first, so the host is known.' };
      const token = randomUUID();
      tokens.set(token, { kind, host: target.id, until: Date.now() + TOKEN_MS });
      const then = kind === 'install' ? `, then loads ${target.name}'s usage once` : '';
      return {
        ok: true, token, kind, host: target.id,
        title: `Install ccusage ${CCUSAGE_VERSION} on ${target.name}?`,
        detail: `Runs this on that host, then ccusage --version${then}. npm downloads the package from the npm registry.`,
        command: updateCommand(),
      };
    },
    run({ token } = {}) {
      if (busy()) return { ...view(job), refused: 'busy' };
      const ticket = tokens.get(String(token));
      tokens.delete(String(token));
      if (!ticket || ticket.until < Date.now()) return { refused: 'not_confirmed' };
      const host = hostById(ticket.host);
      if (!host) return { refused: 'unknown_host' };
      return start(ticket.kind, (current) => runUpdate(current, ticket.kind, host));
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
