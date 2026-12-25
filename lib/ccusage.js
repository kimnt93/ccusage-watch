// The one ccusage call this plugin makes, on every host: daily rows and sessions from one load,
// with per-agent breakdowns. ccusage fetches its LiteLLM prices unless Offline is ticked.
import { accessSync, constants } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { AGENT_ENV, optionArgs, quote } from './config.js';

export const CCUSAGE_ARGS = Object.freeze(['daily', '--json', '--sections', 'daily,session', '--by-agent']);

// Low CPU priority for a load, which can take many minutes: a tenth of the share of normal work on a
// busy CPU. Not the lowest (19), which gets almost nothing there and could then never end in time.
export const NICE = Object.freeze(['-n', '10']);

// The plugin's own flags, then --offline when ticked, then what Config adds (empty at its defaults).
// Each word says whether the plugin fixes it; a value (not a flag) is single-quoted in a script.
// since: the first day of an incremental call. It replaces a Config "only load since", which the
// caller has already made sure is not later than it.
export const commandWords = (offline = false, config = null, since = '') => {
  const added = config ? optionArgs(since ? { ...config, options: { ...config.options, since: '' } } : config) : [];
  return [
    ...CCUSAGE_ARGS.map((text) => ({ text, fixed: true })),
    ...(offline ? [{ text: '--offline', fixed: true }] : []),
    ...(since ? [{ text: '--since', fixed: true }, { text: since, fixed: true, value: true }] : []),
    ...added.map((text) => ({ text, fixed: false, value: !text.startsWith('--') })),
  ];
};

export const ccusageArgs = (offline = false, config = null, since = '') => commandWords(offline, config, since).map((w) => w.text);
export const shellWord = (word) => (word.value ? quote(word.text) : word.text);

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

// attempt(skipEnvNames) resolves with { raw, stderr, mode } or rejects with .detail holding the error text.
// A lock is often brief: try once more, then leave that agent out and say so.
export async function withSkips(attempt, { sleep, retryMs = 3_000 }) {
  const skipped = [];
  let retried = false;
  for (;;) {
    try {
      const { raw, stderr, mode } = await attempt(skipped.map((s) => s.env));
      return {
        raw,
        ...(mode ? { mode } : {}),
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
      const env = AGENT_ENV[agent.toLowerCase()];
      if (!env || skipped.some((s) => s.env === env)) {
        throw Object.assign(new Error(`${agent}: database locked`), { code: 'locked' });
      }
      skipped.push({ agent, env, reason: 'database locked' });
      retried = false;
    }
  }
}

export function executable(path) {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

// Where a command is looked for: ~/.local/bin first (where Install and Update put ccusage when
// npm's global folder is not writable, and the first folder of every host script's PATH), then the
// worker's PATH, then the usual places npm and Homebrew put programs. A macOS app gives its worker
// a short PATH without them.
export function toolDirs(env = process.env) {
  const home = env.HOME || homedir();
  const dirs = (env.PATH ?? '').split(delimiter).filter((dir) => isAbsolute(dir));
  return [...new Set([join(home, '.local', 'bin'), ...dirs, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'])];
}

// A configured absolute path is used as is; a command name is looked up like a shell would.
export function findCcusage(env = process.env, name = '') {
  if (env.CCUSAGE_WATCH_CCUSAGE && !name) return env.CCUSAGE_WATCH_CCUSAGE;
  if (name.startsWith('/')) return executable(name) ? name : null;
  return toolDirs(env).map((dir) => join(dir, name || 'ccusage')).find((path) => executable(path)) ?? null;
}

// The environment ccusage runs with on this machine. PATH starts with ccusage's own folder, then
// the usual places, so an npm-installed ccusage (`#!/usr/bin/env node`) finds node. CCUSAGE_MODE=local
// asks a wrapper that would otherwise `docker exec` into a container to run ccusage here instead:
// docker exec drops the variables that leave an agent out, and a timeout could not stop the process
// inside the container. Real ccusage ignores it.
export function localEnv(env, extra, bin) {
  const path = [...new Set([...(bin ? [dirname(bin)] : []), ...toolDirs(env)])].join(delimiter);
  return { ...env, PATH: path, CCUSAGE_MODE: 'local', ...extra };
}
