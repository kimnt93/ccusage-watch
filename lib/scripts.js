// The bash scripts this plugin runs on a host, as text. They are typed into an Orca terminal as
//   echo <base64 of the script> | base64 --decode | bash
// so the typed line holds only base64 characters, whatever shell the host uses. Their output is
// framed by markers that extract.js reads back. CW_EXIT_<code> is always the last line before
// CW_END, since some shells (seen with fish) never show the script's last line.
import { ccusageArgs } from './ccusage.js';
import { CCUSAGE_VERSION, ENV_NAMES, checkVersion, envFor, quote } from './config.js';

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

const program = (config) => `cc=${quote(config.ccusage || 'ccusage')}`;

export function loadScript(config, lockSkips = [], offline = false) {
  const env = envFor(config, lockSkips);
  return [
    'set -o pipefail',
    pace,
    'echo CW_BEGIN',
    ...Object.keys(env).sort().map((name) => exportLine(name, env[name])),
    program(config),
    'if ! command -v "$cc" >/dev/null 2>&1; then echo CW_NO_CCUSAGE',
    '  command -v npm >/dev/null 2>&1 || echo CW_NO_NPM',
    '  command -v node >/dev/null 2>&1 || echo CW_NO_NODE',
    '  echo CW_EXIT_127',
    'else',
    `  { err=$( { "$cc" ${ccusageArgs(offline).join(' ')} | gzip -c | base64 | tr -d '\\n' | fold -w ${PAYLOAD_WIDTH} | pace >&3; } 2>&1 ); code=$?; } 3>&1`,
    '  if [ -n "$err" ]; then printf \'%s\\n\' "$err" | head -c 2000 | sed \'s/^/CW_ERR /\'; fi',
    '  echo "CW_EXIT_$code"',
    'fi',
    'echo CW_END',
  ].join('\n');
}

export function updateCommand(version = CCUSAGE_VERSION) {
  return `npm install -g ${quote(`ccusage@${checkVersion(version)}`)}`;
}

export function updateScript(config, version = CCUSAGE_VERSION) {
  return [
    'echo CW_BEGIN',
    program(config),
    'if ! command -v npm >/dev/null 2>&1; then echo CW_NO_NPM; echo CW_EXIT_127; else',
    `  out=$(${updateCommand(version)} 2>&1); code=$?`,
    '  printf \'%s\\n\' "$out" | tail -n 15 | sed \'s/^/CW_LOG /\'',
    '  echo "CW_VERSION $("$cc" --version 2>&1 | head -n 1)"',
    '  echo "CW_EXIT_$code"',
    'fi',
    'echo CW_END',
  ].join('\n');
}

// `--decode`: older macOS base64 has no `-d`.
export const typed = (script) => `echo ${Buffer.from(script).toString('base64')} | base64 --decode | bash`;
