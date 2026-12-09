// One refresh at a time, for every panel: a request while one runs joins it. Results stay in
// memory only until the panels have had time to take them, then they are dropped.
import { setTimeout as delay } from 'node:timers/promises';
import { findCcusage, localEnv, withSkips, CCUSAGE_ARGS } from './ccusage.js';
import { cleanEnv, createOrca, findOrca } from './orca.js';
import { runRemote } from './remote.js';
import { normalize } from './report.js';
import { createRunner } from './spawn.js';

// A panel answer may be at most 1 MiB; JSON text is cut into parts well under that.
export const PART = 300_000;
const KEEP_MS = 120_000;
const LOCAL_MAX_OUTPUT = 256 * 1024 * 1024;

const NAME_MAX = 80;
const clean = (value) => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, NAME_MAX);

export function parseHosts(result) {
  const out = [];
  for (const host of Array.isArray(result?.hosts) ? result.hosts : []) {
    if (!['local', 'ssh', 'environment'].includes(host?.kind)) continue;
    if (typeof host.id !== 'string' || !host.id || host.id.startsWith('-')) continue;
    out.push({
      id: clean(host.id),
      name: host.kind === 'local' ? 'this machine' : clean(host.name || host.id),
      kind: host.kind,
      connected: host.connected !== false,
    });
  }
  if (!out.some((h) => h.kind === 'local')) out.unshift({ id: 'local', name: 'this machine', kind: 'local', connected: true });
  return out;
}

export function message(host, error) {
  const name = host.name;
  const detail = String(error?.detail ?? '').split('\n').find((l) => l.trim()) ?? '';
  switch (error?.code) {
    case 'missing': return `ccusage not installed on ${name}`;
    case 'not_connected': return `${name} is not connected`;
    case 'no_project': return `no project on ${name} to start a terminal in`;
    case 'timeout': return `${name} did not answer in time (${error.message.replace(/^no answer in /, '')})`;
    case 'locked': return `${error.message} on ${name}`;
    case 'no_orca': return 'orca CLI not found on this machine';
    case 'failed': return `ccusage failed on ${name}${detail ? `: ${detail.slice(0, 200)}` : ''}`;
    default: return `${name}: ${String(error?.message ?? 'failed').slice(0, 200)}`;
  }
}

export function createService({
  env = process.env,
  runner = createRunner({ env: cleanEnv(env) }),
  orcaBin = findOrca(env),
  ccusageBin = findCcusage(env),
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

  async function runLocal(skipEnvNames) {
    if (!ccusageBin) throw Object.assign(new Error('not found'), { code: 'missing' });
    const local = createRunner({ env: localEnv(cleanEnv(env), skipEnvNames) });
    job.runners.add(local);
    try {
      const { code, stdout, stderr } = await local.run(ccusageBin, [...CCUSAGE_ARGS], {
        timeoutMs, maxOutput: LOCAL_MAX_OUTPUT,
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

  async function load(host) {
    if (host.kind === 'local') return withSkips(runLocal, { sleep, retryMs });
    if (!host.connected) throw Object.assign(new Error('not connected'), { code: 'not_connected' });
    const target = host.kind === 'environment' ? host.id : 'local';
    const hostId = host.kind === 'environment' ? 'local' : host.id;
    return withSkips((skipEnvNames) => runRemote({
      orca, target, hostId, skipEnvNames, timeoutMs, pollMs, sleep,
    }), { sleep, retryMs });
  }

  async function refreshHost(entry) {
    entry.state = 'running';
    try {
      const { raw, skipped, unpriced } = await load(entry.host);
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
    }
    entry.refreshedAt = Date.now();
  }

  async function run(current, hostId) {
    let hosts;
    try {
      hosts = parseHosts(await orca(['host', 'list', '--json']));
    } catch (error) {
      hosts = [{ id: 'local', name: 'this machine', kind: 'local', connected: true }];
      current.warning = `could not list hosts: ${message({ name: 'orca' }, error)}`;
    }
    current.known = hosts.map(({ id, name, kind }) => ({ id, name, kind }));
    const targets = hostId === 'all' ? hosts : hosts.filter((h) => h.id === hostId);
    if (!targets.length) current.warning = 'that host is no longer listed by orca';
    current.entries = targets.map((host) => ({
      host, state: 'waiting', message: '', parts: null, skipped: [], refreshedAt: null,
    }));
    await Promise.all(current.entries.map(refreshHost));
  }

  function view(current) {
    if (!current) return { job: null, running: false };
    return {
      job: current.id,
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
        skipped: e.skipped,
        refreshedAt: e.refreshedAt,
        parts: e.parts?.length ?? 0,
        dropped: e.state === 'ok' && !e.parts,
      })),
    };
  }

  function drop(current) {
    for (const entry of current.entries) entry.parts = null;
  }

  return {
    refresh({ host = 'all' } = {}) {
      if (closed) throw new Error('closed');
      if (job && !job.finishedAt) return view(job);
      const hostId = typeof host === 'string' ? host : 'all';
      if (job) drop(job);
      clearTimeout(dropTimer);
      jobs += 1;
      const current = {
        id: jobs, startedAt: Date.now(), finishedAt: null, known: [], entries: [],
        warning: '', runners: new Set(),
      };
      job = current;
      run(current, hostId).finally(() => {
        current.finishedAt = Date.now();
        if (closed) return drop(current);
        dropTimer = setTimeout(() => drop(current), keepMs);
        dropTimer.unref?.();
      });
      return view(current);
    },
    status: () => view(job),
    take({ job: id, host, part = 0 } = {}) {
      const entry = job?.id === id ? job.entries.find((e) => e.host.id === host) : null;
      const text = entry?.parts?.[part];
      return text === undefined ? null : { part, parts: entry.parts.length, text };
    },
    running: () => Boolean(job && !job.finishedAt),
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
