// The bash scripts this plugin runs on a host, as text. They are typed into an Orca terminal as
//   echo <base64 of the script> | base64 -d | bash
// so the typed line holds only base64 characters, whatever shell the host uses. Their output is
// framed by markers that extract.js reads back.
import { ccusageArgs } from './ccusage.js';
import { CCUSAGE_VERSION, ENV_NAMES, checkVersion, envFor, quote } from './config.js';

const exportLine = (name, value) => {
  if (!ENV_NAMES.includes(name)) throw new Error(`unknown variable ${name}`);
  return `export ${name}=${quote(value)}`;
};

const program = (config) => `cc=${quote(config.ccusage || 'ccusage')}`;

export function loadScript(config, lockSkips = [], offline = false) {
  const env = envFor(config, lockSkips);
  return [
    'set -o pipefail',
    'echo CW_BEGIN',
    ...Object.keys(env).sort().map((name) => exportLine(name, env[name])),
    program(config),
    'if ! command -v "$cc" >/dev/null 2>&1; then echo CW_NO_CCUSAGE',
    '  command -v npm >/dev/null 2>&1 || echo CW_NO_NPM',
    '  command -v node >/dev/null 2>&1 || echo CW_NO_NODE',
    'else',
    `  { err=$( { "$cc" ${ccusageArgs(offline).join(' ')} | gzip -c | base64 >&3; } 2>&1 ); code=$?; } 3>&1`,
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
    'if ! command -v npm >/dev/null 2>&1; then echo CW_NO_NPM; else',
    `  out=$(${updateCommand(version)} 2>&1); code=$?`,
    '  printf \'%s\\n\' "$out" | tail -n 15 | sed \'s/^/CW_LOG /\'',
    '  echo "CW_EXIT_$code"',
    '  echo "CW_VERSION $("$cc" --version 2>&1 | head -n 1)"',
    'fi',
    'echo CW_END',
  ].join('\n');
}

export const typed = (script) => `echo ${Buffer.from(script).toString('base64')} | base64 -d | bash`;
