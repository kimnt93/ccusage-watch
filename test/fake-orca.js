// Stands in for the orca CLI. It knows this machine, a saved Orca server "farm" and an SSH target
// that is not connected. A terminal really runs the script it was given, with bash, in a fake
// home (FAKE_HOME) and with FAKE_HOST_PATH as its PATH, so the host scripts are tested as written.
// FAKE_REMOTE: ok | hang (the script never answers) | noproject. Output is shown the way a shell
// shows it: welcome text, the typed command, then the output, with long lines wrapped at 80.
// FAKE_BY_ENV_FILE: a JSON file, per server id, of FAKE_* variables that replace the global ones for that
// server only (its own mode, npm, PATH, home and npm prefix), so servers can differ.
// The file is read at each call, so a test can change a server between steps.
// FAKE_ASYNC=1: `terminal create` returns at once and the script goes on in the background, in a process
// group of its own, as in a real terminal; `terminal close` hangs that group up (SIGHUP), as a closed
// terminal does. FAKE_READ_FAILS=<n>: the first n reads fail. FAKE_CLOSE_FAILS=<n>: the first n closes do.
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, existsSync, openSync, readFileSync, writeFileSync } from 'node:fs';

const argv = process.argv.slice(2);
const log = process.env.FAKE_LOG;
if (log) appendFileSync(log, `${JSON.stringify({ tool: 'orca', argv })}\n`);
const value = (flag) => argv[argv.indexOf(flag) + 1];
const overrides = process.env.FAKE_BY_ENV_FILE && existsSync(process.env.FAKE_BY_ENV_FILE)
  ? JSON.parse(readFileSync(process.env.FAKE_BY_ENV_FILE, 'utf8')) : {};
// What a server's terminal sees: the global variable unless that server has its own.
const target = value('--environment') ?? 'local';
const setting = (name, fallback = '') => overrides[target]?.[name] ?? process.env[name] ?? fallback;
const remote = setting('FAKE_REMOTE', 'ok');
const words = argv.slice(0, argv.findIndex((a) => a.startsWith('--'))).join(' ');
const reply = (result) => process.stdout.write(JSON.stringify({ id: '1', ok: true, result }));
const stateOf = (name) => `${process.env.FAKE_STATE}.${name}`;

function wrap(line, width = 80) {
  const out = [];
  for (let at = 0; at < line.length; at += width) out.push(line.slice(at, at + width));
  return out.length ? out : [''];
}

// What the script in a terminal sees of the test's settings.
const hostEnv = () => ({
  PATH: setting('FAKE_HOST_PATH'), HOME: setting('FAKE_HOME'), FAKE_LOG: log ?? '', FAKE_NPM: setting('FAKE_NPM'),
  FAKE_NPM_BIN: setting('FAKE_NPM_BIN'), FAKE_NPM_PREFIX: setting('FAKE_NPM_PREFIX'), FAKE_CCUSAGE: setting('FAKE_CCUSAGE'),
  FAKE_CCUSAGE_VERSION: setting('FAKE_CCUSAGE_VERSION'), FAKE_PLACEHOLDER: setting('FAKE_PLACEHOLDER'),
  FAKE_WORLD: setting('FAKE_WORLD'), FAKE_TWEAK: setting('FAKE_TWEAK'),
  FAKE_CCUSAGE_MS: setting('FAKE_CCUSAGE_MS'), FAKE_CHILD: setting('FAKE_CHILD'),
});

function run(command) {
  const match = command.match(/^echo ([A-Za-z0-9+/=]+) \| base64 --decode \| bash$/);
  if (!match) return ['bash: unexpected command'];
  if (remote === 'hang') return [];
  const script = Buffer.from(match[1], 'base64').toString('utf8');
  if (setting('FAKE_ASYNC') === '1') {
    const out = `${stateOf(target)}.out`;
    writeFileSync(out, '');
    const child = spawn('/bin/bash', ['-c', script], { env: hostEnv(), detached: true, stdio: ['ignore', openSync(out, 'w'), 'ignore'] });
    writeFileSync(`${stateOf(target)}.pid`, String(child.pid));
    child.unref();
    return [];
  }
  let output;
  try {
    output = execFileSync('/bin/bash', ['-c', script], { env: hostEnv(), encoding: 'utf8' });
  } catch (error) {
    output = `${error.stdout ?? ''}`;
  }
  return output.split('\n');
}

// Whether this call is one of the first `limit` of its kind, which the test wants to fail.
function failing(kind, limit) {
  if (!(Number(limit) > 0)) return false;
  const file = `${process.env.FAKE_STATE}.${kind}-fails`;
  const done = existsSync(file) ? Number(readFileSync(file, 'utf8')) : 0;
  if (done >= Number(limit)) return false;
  writeFileSync(file, String(done + 1));
  process.stdout.write(JSON.stringify({ id: '1', ok: false, error: { code: 'runtime_unavailable', message: 'connection lost' } }));
  return true;
}

switch (words) {
  // Listed only to show the plugin does not read it: SSH targets are not nodes.
  case 'host list':
    reply({ hosts: [
      { kind: 'local', name: 'this machine', id: 'local' },
      { kind: 'ssh', name: 'cold-box', id: 'ssh-1-demo', connected: false },
      { kind: 'environment', name: 'farm', id: 'env-farm' },
    ] });
    break;
  // FAKE_ENVIRONMENTS: the saved Orca servers; FAKE_SELF: this Orca's runtime id; FAKE_MACHINE:
  // this machine's name.
  // FAKE_LIST_FAIL=1 makes the list fail. Both can be changed between steps through FAKE_BY_ENV_FILE
  // (its "local" entry, since this call names no server).
  case 'environment list':
    if (setting('FAKE_LIST_FAIL') === '1') {
      process.stdout.write(JSON.stringify({ id: '1', ok: false, error: { code: 'runtime_unavailable', message: 'no runtime' } }));
      break;
    }
    reply({ environments: setting('FAKE_ENVIRONMENTS') ? JSON.parse(setting('FAKE_ENVIRONMENTS'))
      : [{ id: 'env-farm', name: 'farm', runtimeId: 'rt-farm' }] });
    break;
  case 'status':
    reply({ runtime: { runtimeId: process.env.FAKE_SELF ?? 'rt-self' } });
    break;
  case 'host name':
    reply({ machineName: process.env.FAKE_MACHINE ?? '', platform: 'linux' });
    break;
  case 'worktree ps':
    reply({ worktrees: remote === 'noproject' ? [] : [
      { worktreeId: 'repo-1::/srv/demo/other', path: '/srv/demo/other', hostId: 'local', isMainWorktree: false, isArchived: false },
      { worktreeId: 'repo-1::/srv/demo/main', path: '/srv/demo/main', hostId: 'local', isMainWorktree: true, isArchived: false },
    ] });
    break;
  case 'terminal create': {
    const command = value('--command');
    const lines = ['Welcome to a demo shell', `demo@farm ~> ${command}`, ...run(command), 'demo@farm ~> '];
    writeFileSync(stateOf(target), JSON.stringify(lines.flatMap((line) => wrap(line))));
    reply({ terminal: { handle: `term_${target}`, title: value('--title') } });
    break;
  }
  case 'terminal read': {
    if (failing('read', setting('FAKE_READ_FAILS'))) break;
    const file = stateOf(value('--terminal').slice('term_'.length));
    const all = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];
    // Only whole lines of a script that is still running.
    if (existsSync(`${file}.out`)) all.push(...readFileSync(`${file}.out`, 'utf8').split('\n').slice(0, -1).flatMap((line) => wrap(line)));
    const from = Number(value('--cursor'));
    const limit = Number(value('--limit'));
    const tail = all.slice(from, from + limit);
    reply({ terminal: {
      handle: value('--terminal'), status: 'running', tail, truncated: false,
      limited: from + limit < all.length, nextCursor: String(from + tail.length),
      latestCursor: String(all.length), oldestCursor: '0',
    } });
    break;
  }
  case 'terminal close': {
    if (failing('close', setting('FAKE_CLOSE_FAILS'))) break;
    const pid = `${stateOf(value('--terminal').slice('term_'.length))}.pid`;
    if (existsSync(pid)) {
      try {
        process.kill(-Number(readFileSync(pid, 'utf8')), 'SIGHUP');
      } catch {
        // The script has already ended.
      }
    }
    reply({ close: { handle: value('--terminal'), ptyKilled: true } });
    break;
  }
  case 'terminal list':
    reply({ terminals: [] });
    break;
  default:
    process.stdout.write(JSON.stringify({ id: '1', ok: false, error: { code: 'invalid_argument', message: 'unknown' } }));
}
