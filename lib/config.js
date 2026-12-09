// Per-host settings the person can change, checked before anything is stored or used. Every value
// that reaches a shell must pass a strict pattern first and is then single-quoted, so no value can
// end a quote, expand a variable or start another command.

export const CCUSAGE_VERSION = '20.0.49';

// Agents ccusage can be told to leave out, and the variable that names each one's data folder.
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
// Data paths: absolute or $HOME-relative, comma-separated lists allowed (PI_AGENT_DIR).
const DATA_PATH = /^(?:\/|\$HOME\/)[A-Za-z0-9_./+@ -]{0,500}(?:,(?:\/|\$HOME\/)[A-Za-z0-9_./+@ -]{0,500}){0,7}$/;
// An IANA zone name such as Asia/Ho_Chi_Minh, or UTC.
const ZONE = /^[A-Za-z][A-Za-z0-9_+-]{0,40}(?:\/[A-Za-z0-9_+-]{1,40}){0,2}$/;
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,6}$/;

export class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.code = 'invalid_config';
  }
}

export const EMPTY = Object.freeze({ ccusage: '', folder: '', env: {}, tz: '', skip: [] });

// Returns a clean copy or throws ConfigError naming the first bad field.
export function validate(input) {
  const raw = input && typeof input === 'object' ? input : {};
  const text = (value) => (typeof value === 'string' ? value.trim() : '');
  const out = { ccusage: text(raw.ccusage), folder: text(raw.folder), env: {}, tz: text(raw.tz), skip: [] };
  if (out.ccusage && (!PROGRAM.test(out.ccusage) || out.ccusage.includes('..'))) {
    throw new ConfigError('ccusage command: use a plain command name or an absolute path, with no spaces or quotes');
  }
  if (out.folder && (!FOLDER.test(out.folder) || out.folder.split('/').includes('..'))) {
    throw new ConfigError('project folder: use an absolute path with no quotes or $');
  }
  for (const [name, value] of Object.entries(raw.env && typeof raw.env === 'object' ? raw.env : {})) {
    if (!ENV_NAMES.includes(name)) throw new ConfigError(`unknown setting ${String(name).slice(0, 40)}`);
    const clean = text(value);
    if (!clean) continue;
    if (!DATA_PATH.test(clean) || clean.split(/[/,]/).includes('..')) {
      throw new ConfigError(`${name}: use absolute or $HOME/ paths, separated by commas`);
    }
    out.env[name] = clean;
  }
  if (out.tz && !ZONE.test(out.tz)) throw new ConfigError('TZ: use a zone name such as Europe/Berlin or UTC');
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

// A $HOME/ prefix stays outside the quotes so the host's shell expands it; the rest is quoted.
export function quotePath(value) {
  return String(value).split(',').map((part) => (part.startsWith('$HOME/')
    ? `"$HOME"/${quote(part.slice(6))}` : quote(part))).join(',');
}

export function checkVersion(version) {
  if (!VERSION.test(version)) throw new ConfigError('bad version');
  return version;
}

export const SKIP_PATH = '/nonexistent/ccusage-watch-skip';

// The variables ccusage runs with: configured data paths and zone, then skipped agents and those
// a lock forced out, which point at a folder that does not exist.
export function envFor(config, lockSkips = []) {
  const env = { ...config.env };
  if (config.tz) env.TZ = config.tz;
  for (const agent of config.skip) env[AGENT_ENV[agent]] = SKIP_PATH;
  for (const name of lockSkips) env[name] = SKIP_PATH;
  return env;
}

export const WRAPPER_PATH = '$HOME/.local/bin/ccusage';
export const WRAPPER_MARK = '# Written by ccusage-watch.';

// The wrapper Set up writes: the configured defaults, then the global npm ccusage. Shown to the
// person, word for word, before it is written.
export function wrapperText(config) {
  const lines = [
    '#!/usr/bin/env bash',
    `${WRAPPER_MARK} Agent data paths and time zone defaults, then the global npm ccusage.`,
  ];
  const defaults = { ...config.env, ...(config.tz ? { TZ: config.tz } : {}) };
  for (const name of Object.keys(defaults).sort()) {
    lines.push(`export ${name}="\${${name}:-${defaults[name]}}"`);
  }
  lines.push(
    'target="$(npm prefix -g 2>/dev/null)/bin/ccusage"',
    'if [ ! -x "$target" ] || [ "$target" -ef "$0" ]; then',
    '  echo "ccusage wrapper: no global npm ccusage at $target" >&2',
    '  exit 127',
    'fi',
    'exec "$target" "$@"',
  );
  return `${lines.join('\n')}\n`;
}
