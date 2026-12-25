// The bash scripts this plugin runs on a host, as text. They are typed into an Orca terminal as
//   echo <base64 of the script> | base64 --decode | bash
// so the typed line holds only base64 characters, whatever shell the host uses. Their output is
// framed by markers that extract.js reads back. CW_EXIT_<code> is always the last line before
// CW_END, since some shells (seen with fish) never show the script's last line.
import { NICE, commandWords, shellWord } from './ccusage.js';
import { CCUSAGE_VERSION, ENV_NAMES, checkVersion, envFor, quote } from './config.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const checkDay = (day) => {
  if (typeof day !== 'string' || !DAY.test(day)) throw new Error('bad day');
  return day;
};

const exportLine = (name, value) => {
  if (!ENV_NAMES.includes(name)) throw new Error(`unknown variable ${name}`);
  return `export ${name}=${quote(value)}`;
};

// Orca keeps only the last 2000 lines or about 256 KiB of a terminal. The payload goes out in long
// lines, a batch at a time with a pause between, so the reader takes each batch before it is
// dropped: 25 lines of 2000 characters (50 KB) a second.
const PAYLOAD_WIDTH = 2000;
const PAYLOAD_BATCH = 25;
const pace = `pace() { n=0; while IFS= read -r line || [ -n "$line" ]; do printf '%s\\n' "$line"; n=$((n + 1)); if [ $((n % ${PAYLOAD_BATCH})) -eq 0 ]; then sleep 1; fi; done; }`;

// Every host script starts with this, so a ccusage that an install put in ~/.local/bin is found by
// the load and by the version check alike, whatever the login shell's PATH holds (bash, fish, no
// profile files read).
const PATH_LINE = 'export PATH="$HOME/.local/bin:$PATH"';

// ccusage runs at low CPU priority where the host has a nice that works, and plainly where it has none.
// nice becomes ccusage (exec), so the exit code, the output and what a closed terminal ends stay the same.
const LOW = `low=; nice ${NICE.join(' ')} true >/dev/null 2>&1 && low='nice ${NICE.join(' ')}'`;

const program = (config) => `cc=${quote(config.ccusage || 'ccusage')}`;

// incremental: { since, version } asks for only the days from `since` on, but only where the
// host's ccusage says it is exactly `version` (the one the cache was made with): on any other
// version the script runs the whole call, and says which one it ran (CW_MODE since | full).
export function loadScript(config, lockSkips = [], offline = false, incremental = null) {
  const env = envFor(config, lockSkips);
  const words = (since = '') => commandWords(offline, config, since).map(shellWord).join(' ');
  const since = incremental && incremental.since && incremental.version
    ? { since: checkDay(incremental.since), version: checkVersion(incremental.version) } : null;
  // Only an incremental script decides by version on the host.
  const head = since ? [
    '  now=$("$cc" --version 2>&1 | head -n 1)',
    '  echo "CW_VERSION $now"',
    '  mode=full',
    "  have=$(printf '%s\\n' \"$now\" | grep -Eo '[0-9]+[.][0-9]+[.][0-9]+' | head -n 1)",
    `  [ "$have" = ${quote(since.version)} ] && mode=since`,
    '  echo "CW_MODE $mode"',
    `  run() { if [ "$mode" = since ]; then $low "$cc" ${words(since.since)}; else $low "$cc" ${words()}; fi; }`,
  ] : ['  echo "CW_VERSION $("$cc" --version 2>&1 | head -n 1)"'];
  const call = since ? 'run' : `$low "$cc" ${words()}`;
  return [
    'set -o pipefail',
    pace,
    'echo CW_BEGIN',
    PATH_LINE,
    ...Object.keys(env).sort().map((name) => exportLine(name, env[name])),
    program(config),
    'if ! command -v "$cc" >/dev/null 2>&1; then echo CW_NO_CCUSAGE',
    '  command -v npm >/dev/null 2>&1 || echo CW_NO_NPM',
    '  command -v node >/dev/null 2>&1 || echo CW_NO_NODE',
    '  echo CW_EXIT_127',
    'else',
    ...head,
    `  ${LOW}`,
    `  { err=$( { ${call} | gzip -c | base64 | tr -d '\\n' | fold -w ${PAYLOAD_WIDTH} | pace >&3; } 2>&1 ); code=$?; } 3>&1`,
    '  if [ -n "$err" ]; then printf \'%s\\n\' "$err" | head -c 2000 | sed \'s/^/CW_ERR /\'; fi',
    '  echo "CW_EXIT_$code"',
    'fi',
    'echo CW_END',
  ].join('\n');
}

// What Config makes the plugin run for one host, as the confirmation and the Config area show it:
// the variables, then the command. Words the plugin fixes are marked; everything else is Config's.
export function commandPreview(config, { offline = false } = {}) {
  const env = envFor(config);
  const lines = Object.keys(env).sort().map((name) => ({ name, text: exportLine(name, env[name]) }));
  const words = commandWords(offline, config).map((w) => ({ text: shellWord(w), fixed: w.fixed }));
  const command = [{ text: quote(config.ccusage || 'ccusage').replace(/^'([A-Za-z0-9_./+-]+)'$/, '$1'), fixed: false }, ...words];
  return { env: lines, words: command, text: [...lines.map((l) => l.text), command.map((w) => w.text).join(' ')].join('\n') };
}

// The two ways to install. The first is used when npm's global folder is writable by the user, the
// second when it is not: into ~/.local, which needs no permission. Never sudo.
export function installCommands(version = CCUSAGE_VERSION) {
  const pkg = quote(`ccusage@${checkVersion(version)}`);
  return { global: `npm install -g ${pkg}`, local: `npm install -g --prefix "$HOME/.local" ${pkg}` };
}

// What the confirmation shows for one host: both commands and the rule that picks one.
export function installText(config, version = CCUSAGE_VERSION) {
  const { global, local } = installCommands(version);
  return [
    '# if the folder `npm prefix -g` prints, with its lib/node_modules and bin, is writable by you:',
    global,
    '# otherwise (no sudo, nothing is made writable):',
    local,
    '# then, with "$HOME/.local/bin" first on PATH:',
    `${quote(config.ccusage || 'ccusage')} --version`,
  ].join('\n');
}

// The version check: ccusage's own `--version` and nothing else. A host with no ccusage says so, and
// which of npm and node it lacks, as the load does.
export function versionScript(config) {
  return [
    'echo CW_BEGIN',
    PATH_LINE,
    program(config),
    'if ! command -v "$cc" >/dev/null 2>&1; then echo CW_NO_CCUSAGE',
    '  command -v npm >/dev/null 2>&1 || echo CW_NO_NPM',
    '  command -v node >/dev/null 2>&1 || echo CW_NO_NODE',
    '  echo CW_EXIT_127',
    'else',
    '  echo "CW_VERSION $("$cc" --version 2>&1 | head -n 1)"',
    '  echo CW_EXIT_0',
    'fi',
    'echo CW_END',
  ].join('\n');
}

// True when the nearest folder that exists on the way to the path can be written by this user.
const WRITABLE = 'writable() { d=$1; while [ ! -d "$d" ] && [ "$d" != / ]; do d=$(dirname "$d"); done; [ -w "$d" ] && [ -x "$d" ]; }';

// The install itself: npm's global folder when this user can write it, else ~/.local; never sudo.
const installLines = (version) => {
  const { global, local } = installCommands(version);
  return [
    'if ! command -v npm >/dev/null 2>&1; then echo CW_NO_NPM; echo CW_EXIT_127; else',
    '  prefix=$(npm prefix -g 2>/dev/null </dev/null | head -n 1)',
    '  fix=unknown',
    '  case "$prefix" in /*)',
    '    fix=local',
    '    if writable "$prefix" && writable "$prefix/lib/node_modules" && writable "$prefix/bin"; then fix=global; fi ;;',
    '  esac',
    '  echo "CW_FIX $fix $prefix"',
    '  if [ "$fix" = local ]; then',
    `    out=$(${local} 2>&1 </dev/null); code=$?`,
    '  else',
    `    out=$(${global} 2>&1 </dev/null); code=$?`,
    '  fi',
    '  if [ "$code" -ne 0 ]; then',
    "    errs=$(printf '%s\\n' \"$out\" | grep -E '^npm (error|ERR!)' | head -n 12)",
    "    [ -n \"$errs\" ] || errs=$(printf '%s\\n' \"$out\" | tail -n 6)",
    "    printf '%s\\n' \"$errs\" | cut -c1-300 | sed 's/^/CW_LOG /'",
    '  fi',
    '  echo "CW_VERSION $("$cc" --version 2>&1 | head -n 1)"',
    '  echo "CW_EXIT_$code"',
    'fi',
  ];
};

export function updateScript(config, version = CCUSAGE_VERSION) {
  return ['echo CW_BEGIN', PATH_LINE, program(config), WRITABLE, ...installLines(version), 'echo CW_END'].join('\n');
}

// The unattended form used by "Keep ccusage latest": it installs nothing where there is no ccusage,
// and does nothing at all where ccusage already says the version.
export function ensureScript(config, version = CCUSAGE_VERSION) {
  checkVersion(version);
  return [
    'echo CW_BEGIN',
    PATH_LINE,
    program(config),
    WRITABLE,
    'if ! command -v "$cc" >/dev/null 2>&1; then echo CW_NO_CCUSAGE; echo CW_EXIT_127',
    'else',
    '  now=$("$cc" --version 2>&1 | head -n 1)',
    '  case " $now " in',
    `  *" ${version} "*) echo "CW_VERSION $now"; echo CW_EXIT_0 ;;`,
    '  *)',
    ...installLines(version),
    '  ;;',
    '  esac',
    'fi',
    'echo CW_END',
  ].join('\n');
}

// `--decode`: older macOS base64 has no `-d`.
export const typed = (script) => `echo ${Buffer.from(script).toString('base64')} | base64 --decode | bash`;
