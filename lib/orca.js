// Runs the orca CLI with a fixed argument list and returns its JSON result.
import { accessSync, constants, realpathSync } from 'node:fs';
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

// /usr/bin/orca on Linux is the GNOME screen reader, so it is never picked.
export function findOrca(env = process.env) {
  if (env.CCUSAGE_WATCH_ORCA) return env.CCUSAGE_WATCH_ORCA;
  const dirs = (env.PATH ?? '').split(delimiter).filter((dir) => isAbsolute(dir));
  const candidates = [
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

export function createOrca({ bin, runner, timeoutMs = 60_000 }) {
  return async function orca(argv) {
    if (!bin) throw new OrcaError('no_orca', 'orca CLI not found');
    const { stdout } = await runner.run(bin, argv, { timeoutMs, maxOutput: MAX_OUTPUT });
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
