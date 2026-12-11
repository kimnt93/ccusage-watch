// Per-host settings the person can change, checked before anything is stored or used. Every value
// that reaches a shell must pass a strict pattern first and is then single-quoted, so no value can
// end a quote, expand a variable or start another command.

import { AGENT_ENV, HARNESSES, OPTIONS, TYPES, harnessById } from './options.js';

// What Install and Update put on a host when "Check for updates" has not been pressed yet. Once it
// has, they install exactly the version npm reported (see lib/latest.js). Older ccusage (20.0.49)
// names some models model_placeholder_*, so this is the first version known not to.
export const CCUSAGE_VERSION = '20.1.3';

// "Keep ccusage latest": the one place its rules live. `on` is the default of the switch the owner
// can turn off. A host is updated before a Refresh only after the one-time consent for it (the
// owner's ticks, stored with the other settings), only to the exact version the last Check
// returned, at most once per `everyMs` per host, and a failed update never stops the load.
export const KEEP_LATEST = Object.freeze({ on: true, everyMs: 6 * 3_600_000, timeoutMs: 180_000 });

// Agents ccusage can be told to leave out, and the variable that names each one's data folder. A
// left-out agent's variable points at a folder that does not exist, so ccusage finds no data. The
// table, with every other setting, is in options.js.
export { AGENT_ENV, ENV_NAMES } from './options.js';

// A command name or an absolute path. No quotes, $, backticks, backslashes or spaces.
const PROGRAM = /^(?:[A-Za-z0-9_][A-Za-z0-9_.+-]{0,63}|\/[A-Za-z0-9_./+-]{1,500})$/;
// An absolute path, spaces allowed (it is quoted), nothing a shell would expand.
const FOLDER = /^\/[A-Za-z0-9_./+@, -]{0,1000}$/;
// Strict MAJOR.MINOR.PATCH: no leading zeros, no pre-release or build part, no v, no spaces. Text from
// npm or from a host is untrusted, so only this shape ever reaches a command.
export const SEMVER = /^(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,5})$/;

export class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.code = 'invalid_config';
  }
}

export const EMPTY = Object.freeze({ ccusage: '', folder: '', skip: [], options: {}, dirs: {} });

const text = (value) => (typeof value === 'string' ? value.trim() : '');
const asText = (value) => (typeof value === 'boolean' ? value : text(value));

// Checks one config. Returns { config, errors }: config is the clean copy (a value that is empty or
// wrong is left out of it) and errors names each bad field with a sentence, so the form can say
// which. Fields this version no longer has (agent data paths and TZ of 1.0.0, stored under other
// names) are dropped, not refused. Only values that differ from ccusage's default are kept.
export function check(input) {
  const raw = input && typeof input === 'object' ? input : {};
  const errors = {};
  const out = { ccusage: text(raw.ccusage), folder: text(raw.folder), skip: [], options: {}, dirs: {} };
  if (out.ccusage && (!PROGRAM.test(out.ccusage) || out.ccusage.includes('..'))) {
    errors.ccusage = 'ccusage command: use a plain command name or an absolute path, with no spaces or quotes';
  }
  if (out.folder && (!FOLDER.test(out.folder) || out.folder.split('/').includes('..'))) {
    errors.folder = 'project folder: use an absolute path with no quotes or $';
  }
  for (const agent of Array.isArray(raw.skip) ? raw.skip : []) {
    if (!harnessById(agent) || !AGENT_ENV[agent]) {
      errors.skip = `unknown agent ${String(agent).slice(0, 40)}`;
    } else if (!out.skip.includes(agent)) {
      out.skip.push(agent);
    }
  }
  out.skip.sort();
  const given = raw.options && typeof raw.options === 'object' ? raw.options : {};
  for (const option of OPTIONS) {
    if (typeof given[option.id] === 'number' || typeof given[option.id] === 'object' && given[option.id] !== null) {
      errors[`options.${option.id}`] = `${option.label}: a number or an object is not a value here`;
      continue;
    }
    const value = asText(given[option.id]);
    if (value === '' || value === undefined || (option.type === 'bool' && value === false)) continue;
    const bad = TYPES[option.type](value, option);
    if (bad) errors[`options.${option.id}`] = `${option.label}: ${bad}`;
    else out.options[option.id] = value;
  }
  const since = out.options.since;
  const until = out.options.until;
  if (since && until && since.replaceAll('-', '') > until.replaceAll('-', '')) {
    errors['options.until'] = 'Only load until: must be on or after the since date';
  }
  const dirs = raw.dirs && typeof raw.dirs === 'object' ? raw.dirs : {};
  for (const harness of HARNESSES) {
    const value = text(dirs[harness.id]);
    if (!value) continue;
    const bad = harness.via ? (value === harness.on ? '' : TYPES.dirs(value, { single: true })) : TYPES.dirs(value, harness);
    if (bad) errors[`dirs.${harness.id}`] = `${harness.label}: ${bad}`;
    else out.dirs[harness.id] = value;
  }
  return { config: out, errors };
}

// The clean config, or a ConfigError naming the first bad field.
export function validate(input) {
  const { config, errors } = check(input);
  const first = Object.values(errors)[0];
  if (first) throw new ConfigError(first);
  return config;
}

export function quote(value) {
  return `'${String(value).replace(/'/g, "'\\''")}'`;
}

export function checkVersion(version) {
  if (typeof version !== 'string' || !SEMVER.test(version)) throw new ConfigError('bad version');
  return version;
}

export const isVersion = (version) => typeof version === 'string' && SEMVER.test(version);

// -1, 0 or 1; both must be valid versions.
export function compareVersions(a, b) {
  const x = checkVersion(a).split('.').map(Number);
  const y = checkVersion(b).split('.').map(Number);
  for (let i = 0; i < 3; i += 1) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
}

export const SKIP_PATH = '/nonexistent/ccusage-watch-skip';

// The variables ccusage gets from this plugin, and nothing else: one per agent left out in Config or
// forced out by a lock (pointing at a folder that does not exist), one per folder the person set,
// and the two switches. A setting left at its default adds nothing. Oh My Pi has no variable: when
// it is on, its folder joins pi's list in PI_AGENT_DIR.
export function envFor(config, lockSkips = []) {
  const env = {};
  const dirs = config.dirs ?? {};
  for (const harness of HARNESSES.filter((h) => h.env && dirs[h.id])) env[harness.env] = dirs[harness.id];
  if (dirs.omp) {
    const list = (dirs.pi || '~/.pi/agent').split(',').map((entry) => entry.trim());
    env[AGENT_ENV.pi] = (list.includes(dirs.omp) ? list : [...list, dirs.omp]).join(',');
  }
  for (const option of OPTIONS.filter((o) => o.env && config.options?.[o.id])) {
    env[option.env] = option.envValue ?? config.options[option.id];
  }
  for (const agent of config.skip) env[AGENT_ENV[agent]] = SKIP_PATH;
  for (const name of lockSkips) env[name] = SKIP_PATH;
  return env;
}

// The flags the Config adds after the plugin's own: [flag] or [flag, value], in table order.
export function optionArgs(config) {
  return OPTIONS.filter((o) => o.flag && config.options?.[o.id]).flatMap((o) => (
    o.type === 'bool' ? [o.flag] : [o.flag, config.options[o.id]]));
}
