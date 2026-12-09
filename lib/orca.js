// Runs the orca CLI with a fixed argument list and returns its JSON result.
import { accessSync, constants, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';

const MAX_OUTPUT = 8 * 1024 * 1024;

function executable(path) {
  try {
    accessSync(path, constants.X_OK);
    return realpathSync(path);
  } catch {
    return null;
  }
}

// The CLI the Orca app installs: `orca-ide` on Linux, where /usr/bin/orca is the GNOME screen
// reader and is never picked; `orca` on macOS, in the app bundle or where Orca links it. A macOS
// app starts its worker with a short PATH, so the usual places are tried as well.
export function findOrca(env = process.env, {
  platform = process.platform, resourcesPath = process.resourcesPath, home = env.HOME || homedir(),
} = {}) {
  if (env.CCUSAGE_WATCH_ORCA) return env.CCUSAGE_WATCH_ORCA;
  const dirs = (env.PATH ?? '').split(delimiter).filter((dir) => isAbsolute(dir));
  const candidates = platform === 'darwin' ? [
    ...(resourcesPath ? [join(resourcesPath, 'bin', 'orca')] : []),
    ...dirs.map((dir) => join(dir, 'orca')),
    '/Applications/Orca.app/Contents/Resources/bin/orca',
    '/usr/local/bin/orca',
    join(home, '.local', 'bin', 'orca'),
  ] : [
    ...dirs.map((dir) => join(dir, 'orca-ide')),
    '/opt/Orca/resources/bin/orca-ide',
    ...dirs.map((dir) => join(dir, 'orca')).filter((path) => path !== '/usr/bin/orca'),
  ];
  return candidates.find((path) => executable(path)) ?? null;
}

// Session variables would make some commands answer for the calling agent only.
export const cleanEnv = (env = process.env) => Object.fromEntries(Object.entries(env).filter(
  ([key]) => !key.startsWith('ORCA_') || key === 'ORCA_USER_DATA_PATH',
));

export class OrcaError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

// Each call may pass a shorter timeout, so a host's own time limit also bounds its orca calls.
export function createOrca({ bin, runner, timeoutMs = 20_000 }) {
  return async function orca(argv, { timeoutMs: limit = timeoutMs } = {}) {
    if (!bin) throw new OrcaError('no_orca', 'orca CLI not found');
    const { stdout } = await runner.run(bin, argv, {
      timeoutMs: Math.max(1_000, Math.min(timeoutMs, limit)), maxOutput: MAX_OUTPUT,
    });
    let reply;
    try {
      reply = JSON.parse(stdout);
    } catch {
      throw new OrcaError('bad_output', 'orca output was not JSON');
    }
    if (reply?.ok === true) return reply.result;
    const code = String(reply?.error?.code ?? 'error').slice(0, 60);
    throw new OrcaError(code, String(reply?.error?.message ?? code).slice(0, 200));
  };
}
