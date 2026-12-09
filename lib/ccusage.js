// The one ccusage call this plugin makes, on every host: daily rows and sessions from one load,
// with per-agent breakdowns, using cached prices (no network).
import { accessSync, constants } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';

export const CCUSAGE_ARGS = Object.freeze([
  'daily', '--json', '--offline', '--sections', 'daily,session', '--by-agent',
]);

// ccusage reads each agent's data from the folder these name. Pointing one at a path that does not
// exist leaves that agent out of the run, which is how a locked database is skipped.
export const SKIP_ENV = Object.freeze({
  antigravity: 'ANTIGRAVITY_DATA_DIR',
  amp: 'AMP_DATA_DIR',
  gemini: 'GEMINI_DATA_DIR',
  kilo: 'KILO_DATA_DIR',
  kimi: 'KIMI_DATA_DIR',
  hermes: 'HERMES_HOME',
  openclaw: 'OPENCLAW_DIR',
  zcode: 'ZCODE_HOME',
  copilot: 'COPILOT_HOME',
  grok: 'GROK_HOME',
  codex: 'CODEX_HOME',
});
export const SKIP_PATH = '/nonexistent/ccusage-watch-skip';

const LOCKED = /Failed to inspect ([A-Za-z][\w-]{0,40}) database\b[^\n]*?(database is locked|database is busy|code 5\b)/i;

// Names the agent whose database was locked, from ccusage's error text.
export function lockedAgent(text) {
  const match = LOCKED.exec(String(text ?? ''));
  return match ? match[1] : null;
}

const UNREADABLE = /Skipping unreadable ([A-Za-z][\w-]{0,40}) database\b[^\n]*/g;

// Newer ccusage skips a database it cannot read and only warns. Each warning becomes a line on
// screen, so a skipped file is never silently missing from the numbers.
export function warnings(stderr) {
  const counts = new Map();
  for (const match of String(stderr ?? '').matchAll(UNREADABLE)) {
    const locked = /locked|busy|code 5\b/i.test(match[0]);
    const key = `${match[1]}\u0000${locked}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts].map(([key, n]) => {
    const [agent, locked] = key.split('\u0000');
    const what = locked === 'true' ? 'locked' : 'unreadable';
    return { agent, reason: `${n} database${n === 1 ? '' : 's'} ${what}` };
  });
}

const NO_PRICE = /Missing pricing for ([^;\n]{1,300});/g;

// ccusage names the models it has no price for in its JSON totals; some versions also warn on
// stderr. Their tokens are counted and their cost is not.
export const missingPrices = (stderr) => [...new Set(
  [...String(stderr ?? '').matchAll(NO_PRICE)].map((m) => m[1].trim()).filter(Boolean),
)];

// attempt(skipEnvNames) resolves with { raw, stderr } or rejects with .detail holding the error text.
// A lock is often brief: try once more, then leave that agent out and say so.
export async function withSkips(attempt, { sleep, retryMs = 3_000 }) {
  const skipped = [];
  let retried = false;
  for (;;) {
    try {
      const { raw, stderr } = await attempt(skipped.map((s) => s.env));
      return {
        raw,
        skipped: [...skipped.map(({ agent, reason }) => ({ agent, reason })), ...warnings(stderr)],
        unpriced: missingPrices(stderr),
      };
    } catch (error) {
      const agent = lockedAgent(error.detail);
      if (!agent) throw error;
      if (!retried) {
        retried = true;
        await sleep(retryMs);
        continue;
      }
      const env = SKIP_ENV[agent.toLowerCase()];
      if (!env || skipped.some((s) => s.env === env)) {
        throw Object.assign(new Error(`${agent}: database locked`), { code: 'locked' });
      }
      skipped.push({ agent, env, reason: 'database locked' });
      retried = false;
    }
  }
}

function executable(path) {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function findCcusage(env = process.env) {
  if (env.CCUSAGE_WATCH_CCUSAGE) return env.CCUSAGE_WATCH_CCUSAGE;
  const dirs = (env.PATH ?? '').split(delimiter).filter((dir) => isAbsolute(dir));
  const home = env.HOME || homedir();
  const candidates = [...dirs, join(home, '.local', 'bin'), '/usr/local/bin', '/usr/bin']
    .map((dir) => join(dir, 'ccusage'));
  return candidates.find((path) => executable(path)) ?? null;
}

// The environment ccusage runs with on this machine. CCUSAGE_MODE=local asks a wrapper that would
// otherwise `docker exec` into a container to run ccusage here instead: docker exec drops these
// variables, and a timeout could not stop the process inside the container. npm stays offline in
// case the wrapper falls back to npx. Real ccusage ignores both variables.
export function localEnv(env, skipEnvNames) {
  return {
    ...env,
    CCUSAGE_MODE: 'local',
    npm_config_offline: 'true',
    NO_COLOR: '1',
    ...Object.fromEntries(skipEnvNames.map((name) => [name, SKIP_PATH])),
  };
}
