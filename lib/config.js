// Per-host settings the person can change, checked before anything is stored or used. Every value
// that reaches a shell must pass a strict pattern first and is then single-quoted, so no value can
// end a quote, expand a variable or start another command.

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
// left-out agent's variable points at a folder that does not exist, so ccusage finds no data.
export const AGENT_ENV = Object.freeze({
  antigravity: 'ANTIGRAVITY_DATA_DIR',
  amp: 'AMP_DATA_DIR',
  claude: 'CLAUDE_CONFIG_DIR',
  codex: 'CODEX_HOME',
  copilot: 'COPILOT_HOME',
  gemini: 'GEMINI_DATA_DIR',
  grok: 'GROK_HOME',
  hermes: 'HERMES_HOME',
  kilo: 'KILO_DATA_DIR',
  kimi: 'KIMI_DATA_DIR',
  openclaw: 'OPENCLAW_DIR',
  pi: 'PI_AGENT_DIR',
  zcode: 'ZCODE_HOME',
});
export const ENV_NAMES = Object.freeze(Object.values(AGENT_ENV).sort());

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

export const EMPTY = Object.freeze({ ccusage: '', folder: '', skip: [] });

// Returns a clean copy or throws ConfigError naming the first bad field. Fields this version no
// longer has (agent data paths and TZ, stored by 1.0.0) are dropped, not refused.
export function validate(input) {
  const raw = input && typeof input === 'object' ? input : {};
  const text = (value) => (typeof value === 'string' ? value.trim() : '');
  const out = { ccusage: text(raw.ccusage), folder: text(raw.folder), skip: [] };
  if (out.ccusage && (!PROGRAM.test(out.ccusage) || out.ccusage.includes('..'))) {
    throw new ConfigError('ccusage command: use a plain command name or an absolute path, with no spaces or quotes');
  }
  if (out.folder && (!FOLDER.test(out.folder) || out.folder.split('/').includes('..'))) {
    throw new ConfigError('project folder: use an absolute path with no quotes or $');
  }
  for (const agent of Array.isArray(raw.skip) ? raw.skip : []) {
    if (!Object.hasOwn(AGENT_ENV, agent)) throw new ConfigError(`unknown agent ${String(agent).slice(0, 40)}`);
    if (!out.skip.includes(agent)) out.skip.push(agent);
  }
  out.skip.sort();
  return out;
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

// The only variables ccusage gets from this plugin: one per agent left out in Config or forced out
// by a lock, pointing at a folder that does not exist.
export function envFor(config, lockSkips = []) {
  const env = {};
  for (const agent of config.skip) env[AGENT_ENV[agent]] = SKIP_PATH;
  for (const name of lockSkips) env[name] = SKIP_PATH;
  return env;
}
