// Shared by the worker tests: a fake orca, ccusage and npm on a fake host, all in a scratch folder.
import { execFileSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fakeBin } from './fake-bin.js';

export const PRISTINE = { ...process.env };

export function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ccusage-watch-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// Orca's plugin store refuses a value over 256 KiB of JSON and a store over 5 MiB (read in Orca 1.4.321).
export const ORCA_VALUE_MAX = 262_144;
export const ORCA_STORE_MAX = 5_242_880;
export function orcaStoreAccepts(stored, key, value) {
  if (Buffer.byteLength(JSON.stringify(value)) > ORCA_VALUE_MAX) throw new Error(`value exceeds ${ORCA_VALUE_MAX} bytes`);
  const all = JSON.stringify(Object.fromEntries([...stored, [key, value]]), null, 2);
  if (Buffer.byteLength(all) > ORCA_STORE_MAX) throw new Error(`storage exceeds ${ORCA_STORE_MAX} bytes`);
}

// A repeatable source of random numbers for the property tests.
export function random(seed) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  return { int: (n) => Math.floor(next() * n), pick: (list) => list[Math.floor(next() * list.length)] };
}

// How the plugin shows a path: a home folder is shortened, also when the scratch folder is inside one.
export const shown = (path) => path.replace(/^\/(?:home|Users)\/[^/]+/, '~');

// tools: what the fake remote host has on its PATH besides /usr/bin and /bin.
export async function worker(t, env = {}, tools = ['ccusage', 'npm', 'node']) {
  const dir = scratch(t);
  const log = join(dir, 'calls.jsonl');
  const host = join(dir, 'host-bin');
  mkdirSync(host);
  if (tools.includes('ccusage')) fakeBin(host, 'ccusage', 'fake-ccusage.js');
  if (tools.includes('npm')) fakeBin(host, 'npm', 'fake-npm.js');
  if (tools.includes('node')) symlinkSync(process.execPath, join(host, 'node'));
  const home = join(dir, 'home');
  mkdirSync(home);
  const prefix = join(dir, 'npm-prefix');
  mkdirSync(prefix);
  Object.assign(process.env, {
    CCUSAGE_WATCH_ORCA: fakeBin(dir, 'orca', 'fake-orca.js'),
    CCUSAGE_WATCH_CCUSAGE: fakeBin(dir, 'ccusage', 'fake-ccusage.js'),
    CCUSAGE_WATCH_NPM: fakeBin(dir, 'npm', 'fake-npm.js'),
    CCUSAGE_WATCH_POLL_MS: '50',
    CCUSAGE_WATCH_RETRY_MS: '50',
    FAKE_LOG: log,
    FAKE_STATE: join(dir, 'terminal.txt'),
    FAKE_HOST_PATH: `${host}:/usr/bin:/bin`,
    FAKE_HOME: home,
    FAKE_NPM_BIN: host,
    FAKE_NPM_PREFIX: prefix,
    ...env,
  });
  const module = await import(`../worker.js?${Math.random()}`);
  const handlers = {};
  const stored = new Map();
  const hostCalls = [];
  const storage = { call: async (method, { key, value } = {}) => {
    hostCalls.push({ method, at: Date.now() });
    if (method === 'storage.set') {
      orcaStoreAccepts(stored, key, value);
      stored.set(key, structuredClone(value));
    }
    if (method === 'storage.delete') stored.delete(key);
    if (method === 'storage.keys') return { keys: [...stored.keys()] };
    return method === 'storage.get' ? { value: stored.get(key) } : {};
  } };
  module.default({ panels: { handle: (name, handler) => { handlers[name] = handler; } }, host: storage });
  t.after(() => {
    module.deactivate();
    process.env = { ...PRISTINE };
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
    const entry = status.hosts.find((h) => h.key === host);
    let text = '';
    for (let part = 0; part < entry.parts; part += 1) {
      text += handlers.take({ job: status.job, host, part }).text;
    }
    return JSON.parse(text);
  }
  return { module, handlers, calls, done, take, home, stored, hostCalls, prefix, host, dir };
}

export const terminals = (calls, verb) => calls.filter((c) => c.tool === 'orca' && c.argv[0] === 'terminal' && c.argv[1] === verb);
export const hostOf = (status, key) => status.hosts.find((h) => h.key === key);

export const npmCalls = (calls) => calls.filter((c) => c.tool === 'npm');

// One fake server of its own: its tools, home and npm prefix.
export function server(dir, name, { tools = ['npm', 'node'], ccusage = false, ...more } = {}) {
  const base = join(dir, name);
  const bin = join(base, 'bin');
  mkdirSync(bin, { recursive: true });
  mkdirSync(join(base, 'home'));
  mkdirSync(join(base, 'prefix'));
  if (ccusage) fakeBin(bin, 'ccusage', 'fake-ccusage.js');
  if (tools.includes('npm')) fakeBin(bin, 'npm', 'fake-npm.js');
  if (tools.includes('node')) symlinkSync(process.execPath, join(bin, 'node'));
  return {
    FAKE_HOST_PATH: `${bin}:/usr/bin:/bin`, FAKE_HOME: join(base, 'home'), FAKE_NPM_BIN: bin, FAKE_NPM_PREFIX: join(base, 'prefix'),
    ...more,
  };
}

export const ENVS = JSON.stringify([
  { id: 'env-farm', name: 'farm', runtimeId: 'rt-farm' },
  { id: 'env-lab', name: 'lab', runtimeId: 'rt-lab' },
  { id: 'env-cold', name: 'cold-box', runtimeId: 'rt-cold' },
  { id: 'env-slow', name: 'slow-box', runtimeId: 'rt-slow' },
]);

export async function fleet(t, byEnv, env = {}) {
  const w = await worker(t, { FAKE_ENVIRONMENTS: ENVS, ...env }, ['npm', 'node']);
  const servers = Object.fromEntries(Object.entries(byEnv).map(([id, options]) => [id, server(w.dir, id, options)]));
  const file = join(w.dir, 'by-env.json');
  process.env.FAKE_BY_ENV_FILE = file;
  const save = () => writeFileSync(file, JSON.stringify(servers));
  save();
  const set = (id, change) => {
    servers[id] = { ...servers[id], ...change };
    save();
  };
  return { ...w, servers, set };
}

export function findChrome() {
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
