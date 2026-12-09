// Per-host settings the person can change, checked before anything is stored or used. Every value
// that reaches a shell must pass a strict pattern first and is then single-quoted, so no value can
// end a quote, expand a variable or start another command.

export const CCUSAGE_VERSION = '20.0.49';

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
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,6}$/;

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
  if (!VERSION.test(version)) throw new ConfigError('bad version');
  return version;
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
