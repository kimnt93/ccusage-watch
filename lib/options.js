// Everything ccusage can be told for the plugin's one call, as data: the report options, the
// harness data folders and the two environment switches. The Config area draws itself from this
// table, config.js validates against it, and the command the plugin runs (and shows) is built from
// it. The facts come from ccusage's own config-schema.json (20.0.49 and 20.1.3), `ccusage daily
// --help` and its documentation (https://ccusage.com/guide/environment-variables, /cli-options,
// /config-files). test/options.test.js checks the table against the schema when one is installed.
//
// A setting at its default is not stored and adds nothing to the command: no flag, no variable.
// Nothing here can be given as a shell word: values are validated by type, then single-quoted.

export const SCHEMA_VERSION = '20.1.3';
// The oldest ccusage whose options and harnesses this table describes (probed with --help and its schema).
export const BASE_VERSION = '20.0.49';

// Calendar dates ccusage takes: YYYY-MM-DD or YYYYMMDD.
const realDay = (text) => {
  const m = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec(text);
  if (!m || (text.includes('-') && !/^\d{4}-\d{2}-\d{2}$/.test(text))) return false;
  const iso = `${m[1]}-${m[2]}-${m[3]}`;
  const at = Date.parse(`${iso}T00:00:00Z`);
  return Number.isFinite(at) && new Date(at).toISOString().slice(0, 10) === iso;
};

// One folder, as ccusage reads it: absolute or starting with ~, no .., nothing a shell expands.
const ENTRY = /^(?:~|\/)[A-Za-z0-9_./+@ -]{0,300}$/;
const entryOk = (entry) => ENTRY.test(entry) && !entry.split('/').includes('..') && !entry.endsWith('/ ');
const ZONE = /^(?:UTC|local|[A-Za-z][A-Za-z0-9_+-]{0,30}(?:\/[A-Za-z0-9_+-]{1,40}){0,2})$/;
const FILE = /^\/[A-Za-z0-9_./+@ -]{1,500}$/;

// Each type: check(value, option) returns an error text or ''.
export const TYPES = Object.freeze({
  zone: (v) => (ZONE.test(v) ? '' : 'use UTC, local or an IANA name such as America/New_York'),
  date: (v) => (realDay(v) ? '' : 'use a real date as YYYY-MM-DD or YYYYMMDD'),
  enum: (v, o) => (o.values.includes(v) ? '' : `use one of ${o.values.join(', ')}`),
  bool: (v) => (v === true ? '' : 'a switch is on or not stored'),
  file: (v) => (FILE.test(v) && !v.split('/').includes('..') ? '' : 'use an absolute file path with no .. , quotes or $'),
  dirs: (v, o) => {
    const entries = v.split(',').map((e) => e.trim());
    if (entries.length > (o.single ? 1 : 8) || entries.some((e) => !entryOk(e))) {
      return o.single ? 'one absolute folder (or ~/…), no .. , quotes or $'
        : 'up to 8 folders, comma separated, each absolute or ~/…, no .. , quotes or $';
    }
    return '';
  },
});

// Report options: flags of `ccusage daily` the plugin may add, and two environment variables.
// default: what ccusage does when the setting is not given (shown, never passed).
export const OPTIONS = Object.freeze([
  { id: 'timezone', label: 'Timezone', flag: '--timezone', type: 'zone', default: 'the host\'s own timezone', since: '20.0.49',
    hint: 'How days are cut. A flag, not TZ: ccusage ignores TZ for this.' },
  { id: 'since', label: 'Only load since', flag: '--since', type: 'date', default: 'no limit', since: '20.0.49',
    hint: 'Loads nothing older. Shorter loads on big histories; the page cannot show what was not loaded.' },
  { id: 'until', label: 'Only load until', flag: '--until', type: 'date', default: 'no limit', since: '20.0.49', hint: 'Inclusive.' },
  { id: 'order', label: 'Sort order', flag: '--order', type: 'enum', values: ['asc', 'desc'], default: 'oldest first (sessions by cost)', since: '20.0.49',
    hint: 'The page sorts by itself; this only changes the order ccusage prints.' },
  { id: 'mode', label: 'Cost mode', flag: '--mode', type: 'enum', values: ['auto', 'calculate', 'display'], default: 'auto', since: '20.0.49',
    hint: 'auto: the recorded cost when there is one; calculate: always from tokens; display: only recorded costs.' },
  { id: 'singleThread', label: 'One thread', flag: '--single-thread', type: 'bool', default: 'parallel', since: '20.0.49',
    hint: 'Lower memory on a small host, slower.' },
  { id: 'config', label: 'ccusage config file', flag: '--config', type: 'file', default: 'auto-discovery (.ccusage/ccusage.json, then the user config)', since: '20.1.3',
    hint: 'A JSON file on that host. It can hold what this table cannot (pricingOverrides, modelLabelAliases).' },
  { id: 'telemetryOff', label: 'No anonymous usage ping', env: 'CCUSAGE_TELEMETRY_DISABLED', envValue: '1', type: 'bool', default: 'ccusage sends one ping a day', since: '20.0.49',
    hint: 'ccusage itself sends it, not the plugin. DO_NOT_TRACK=1 in the host\'s environment does the same.' },
  { id: 'logLevel', label: 'ccusage log level', env: 'LOG_LEVEL', type: 'enum', values: ['0', '4'], default: 'warnings and progress', since: '20.0.49',
    hint: '0 hides ccusage\'s warnings, so a skipped database would not be reported here; 4 adds pricing details.' },
]);

// What the plugin fixes, and what ccusage offers that does not fit one JSON load, with the reason.
export const FIXED = Object.freeze([
  ['daily', 'the command'], ['--json', 'the plugin reads JSON'], ['--sections daily,session', 'one load gives the day, week, month and session views'],
  ['--by-agent', 'the harness split of every day'], ['--offline', 'the Offline switch next to Refresh adds it'],
]);
export const NOT_APPLICABLE = Object.freeze([
  ['--no-cost', 'it removes the cost the page shows'],
  ['--last', 'ccusage refuses it together with --sections; use the page\'s Range'],
  ['--breakdown, --compact, --color, --no-color, --jq, --debug', 'table or diagnostic output; the plugin reads JSON'],
  ['--all', 'accepted for compatibility, no effect'],
  ['--project, --instances, --start-of-week, --speed, --pi-agent-dir, --pi-path', 'not accepted by the unified daily command (checked on 20.1.3)'],
  ['pricingOverrides, modelLabelAliases, pi stores, per-harness defaults', 'objects: only a config file holds them; point "ccusage config file" at yours'],
]);

// Harnesses: the data folder each reads. env: the variable ccusage reads; list: a comma separated
// list of folders is allowed; default: what ccusage reads when it is not set; source: where that
// default comes from. since: the first ccusage version that has it. verified: how the default was
// proved. ('docs' means the ccusage documentation says so and nothing here contradicted it.)
// core: shown as a row by default; the rest are added with "Add harness".
export const HARNESSES = Object.freeze([
  { id: 'claude', label: 'Claude Code', env: 'CLAUDE_CONFIG_DIR', default: '~/.config/claude and ~/.claude', verified: 'docs', core: true },
  { id: 'codex', label: 'Codex', env: 'CODEX_HOME', default: '~/.codex', verified: 'docs, and the 20.1.3 binary', core: true },
  { id: 'opencode', label: 'opencode', env: 'OPENCODE_DATA_DIR', default: '${XDG_DATA_HOME:-~/.local/share}/opencode', verified: 'docs, and the 20.1.3 binary', core: true },
  { id: 'antigravity', label: 'Antigravity', env: 'ANTIGRAVITY_DATA_DIR', default: '~/.gemini/antigravity*/ and ~/.config/antigravity', verified: 'docs, and the 20.1.3 binary', core: true },
  { id: 'pi', label: 'pi', env: 'PI_AGENT_DIR', default: '~/.pi/agent/sessions', verified: 'docs, and the 20.1.3 binary', core: true,
    suggest: '~/.pi/agent,~/.omp/agent', suggestNote: 'also reads Oh My Pi; the folders of both agents' },
  // Oh My Pi has no variable of its own: ccusage reads it only when its folder is in PI_AGENT_DIR.
  { id: 'omp', label: 'Oh My Pi', via: 'pi', default: 'not read (ccusage has no default for it)', verified: 'checked here: PI_AGENT_DIR=~/.pi/agent,~/.omp/agent reads both', core: true,
    on: '~/.omp/agent' },
  { id: 'amp', label: 'Amp', env: 'AMP_DATA_DIR', default: '~/.local/share/amp', verified: 'docs' },
  { id: 'copilot', label: 'GitHub Copilot CLI', env: 'COPILOT_HOME', single: true, default: '~/.copilot', verified: 'docs' },
  { id: 'gemini', label: 'Gemini CLI', env: 'GEMINI_DATA_DIR', default: '~/.gemini/tmp', verified: 'docs' },
  { id: 'grok', label: 'Grok Build CLI', env: 'GROK_HOME', single: true, default: '~/.grok', verified: 'docs' },
  { id: 'hermes', label: 'Hermes Agent', env: 'HERMES_HOME', default: '~/.hermes', verified: 'docs' },
  { id: 'kilo', label: 'Kilo', env: 'KILO_DATA_DIR', default: '~/.local/share/kilo', verified: 'docs' },
  { id: 'kimi', label: 'Kimi', env: 'KIMI_DATA_DIR', default: '~/.kimi and ~/.kimi-code', verified: 'docs' },
  { id: 'openclaw', label: 'OpenClaw', env: 'OPENCLAW_DIR', default: '~/.openclaw, ~/.clawdbot, ~/.moltbot, ~/.moldbot', verified: 'docs' },
  { id: 'zcode', label: 'ZCode', env: 'ZCODE_HOME', default: '~/.zcode', verified: 'docs' },
  { id: 'droid', label: 'Droid', env: 'DROID_SESSIONS_DIR', default: '~/.factory/sessions', verified: 'docs' },
  { id: 'codebuff', label: 'Codebuff', env: 'CODEBUFF_DATA_DIR', default: '~/.config/manicode', verified: 'docs' },
  { id: 'cline', label: 'Cline', env: 'CLINE_DATA_DIR', default: '~/.cline and supported editor globalStorage folders', verified: 'docs' },
  { id: 'goose', label: 'Goose', env: 'GOOSE_PATH_ROOT', single: true, default: 'the standard Goose data folders', verified: 'unverified (docs name no path)' },
  { id: 'qwen', label: 'Qwen', env: 'QWEN_DATA_DIR', default: '~/.qwen', verified: 'docs' },
  { id: 'dsh', label: 'DeepSeek Harness', env: 'DSH_HOME', default: '~/.dsh', verified: 'docs', since: '20.1.3' },
]);

// agent id -> the variable that names its folder (and that a left-out agent points nowhere).
export const AGENT_ENV = Object.freeze(Object.fromEntries(HARNESSES.filter((h) => h.env).map((h) => [h.id, h.env])));
export const HARNESS_IDS = Object.freeze(HARNESSES.map((h) => h.id));
export const ENV_NAMES = Object.freeze([...new Set([
  ...Object.values(AGENT_ENV), ...OPTIONS.filter((o) => o.env).map((o) => o.env),
])].sort());

export const optionById = (id) => OPTIONS.find((o) => o.id === id);
export const harnessById = (id) => HARNESSES.find((h) => h.id === id);
export { realDay };
