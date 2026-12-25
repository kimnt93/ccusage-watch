// Runs one script on a host through an Orca terminal: create it in one of that host's workspaces,
// read its text until the end marker, and always close it.
import { ExtractError, readBlock } from './extract.js';
import { span } from './limits.js';
import { typed } from './scripts.js';

const READ_LIMIT = 4000;
const TITLE = 'ccusage-watch';
const SAFE_ID = /^[^\u0000-\u001f\u007f-][^\u0000-\u001f\u007f]{0,2000}$/;

export class HostError extends Error {
  constructor(code, message, detail = '') {
    super(message);
    this.code = code;
    this.detail = detail;
  }
}

const usable = (worktrees, hostId) => (worktrees ?? []).filter((tree) => tree?.hostId === hostId
  && !tree.isArchived
  && typeof tree.worktreeId === 'string'
  && SAFE_ID.test(tree.worktreeId));

// The workspace to start the terminal in: the configured folder, else any live one on that host,
// the main checkout first.
export function pickWorktree(worktrees, hostId, folder = '') {
  const trees = usable(worktrees, hostId);
  if (folder) return trees.find((tree) => tree.path === folder)?.worktreeId ?? null;
  trees.sort((a, b) => Number(Boolean(b.isMainWorktree)) - Number(Boolean(a.isMainWorktree)));
  return trees[0]?.worktreeId ?? null;
}

const foldersOf = (worktrees, hostId) => [...new Set(usable(worktrees, hostId)
  .map((tree) => tree.path).filter((path) => typeof path === 'string' && SAFE_ID.test(path)))].sort();

async function closeStray(orca, worktree, tail) {
  try {
    const listed = await orca(['terminal', 'list', '--worktree', `id:${worktree}`, ...tail]);
    const strays = (listed?.terminals ?? []).filter((t) => t?.title === TITLE
      && typeof t.handle === 'string' && SAFE_ID.test(t.handle));
    for (const t of strays) await orca(['terminal', 'close', '--terminal', t.handle, ...tail]).catch(() => {});
  } catch {
    // Nothing more can be done from here; the error that led here is reported.
  }
}

// What a wait for a host does next. elapsed: ms since its first orca call; started: the script's first
// line was seen; quiet: ms since the last read that worked, 0 while they work; cancelled: Cancel was
// pressed. 'wait' goes on; every other answer ends the wait: 'cancelled'; 'limit', the script ran for as
// long as it may; 'no_start', it never began; 'lost', the reads failed for longer than the grace.
export function verdict({ elapsed, started, quiet, cancelled }, { limitMs, startMs, graceMs }) {
  if (cancelled) return 'cancelled';
  if (elapsed >= (started ? limitMs : Math.min(limitMs, startMs))) return started ? 'limit' : 'no_start';
  return quiet > 0 && quiet >= graceMs ? 'lost' : 'wait';
}

// Closing the terminal is what ends ccusage on the host, so a close that fails is tried again.
async function closeTerminal(orca, handle, tail, wait) {
  for (let tries = 1; ; tries += 1) {
    try {
      await orca(['terminal', 'close', '--terminal', handle, ...tail]);
      return;
    } catch {
      if (tries === 3) return;
      await wait();
    }
  }
}

const isBegin = (line) => line.trim() === 'CW_BEGIN';

// orca(argv, { timeoutMs }) runs one orca command and resolves with its JSON result. Resolves with
// the block the script printed; onFolders hears the project folders seen on that host. timeoutMs
// covers the whole run, from the first orca call; startMs is how long the script may take to begin, and
// graceMs how long reads of a running script may fail; signal stops it early. Either way a terminal
// that was opened is closed before this returns. An error with ranMs is a script that was still
// running when its time was up.
export async function runOnHost({
  orca, target, hostId, folder = '', script, timeoutMs, startMs = Infinity, graceMs = 0, pollMs = 1_500, sleep, onFolders, signal,
  now = Date.now,
}) {
  const tail = ['--environment', target, '--json'];
  const begun = now();
  let started = false;
  let failing = null;
  const left = () => (started ? timeoutMs : Math.min(timeoutMs, startMs)) - (now() - begun);
  const check = () => {
    // A first failed read counts as 1 ms, so without a grace it ends the run at once.
    const quiet = failing ? Math.max(1, now() - failing.since) : 0;
    switch (verdict({ elapsed: now() - begun, started, quiet, cancelled: Boolean(signal?.aborted) }, { limitMs: timeoutMs, startMs, graceMs })) {
      case 'cancelled': throw new HostError('cancelled', 'cancelled');
      case 'no_start': throw new HostError('timeout', `no answer in ${span(Math.min(timeoutMs, startMs))}`);
      case 'limit': throw Object.assign(new HostError('timeout', `no answer in ${span(timeoutMs)}`), { ranMs: timeoutMs });
      case 'lost': throw failing.error;
      default:
    }
  };
  const call = async (argv) => {
    check();
    try {
      return await orca(argv, { timeoutMs: left() });
    } catch (error) {
      // An orca call gets at least a second, so one that ran out of the host's own time ends just after.
      if (error.code === 'timeout' && left() <= 1_000) {
        await sleep(Math.max(0, left()), signal).catch(() => {});
        check();
      }
      throw error;
    }
  };
  const pause = () => sleep(Math.min(pollMs, Math.max(0, left())), signal).catch(() => {});
  const listing = await call(['worktree', 'ps', '--limit', '300', ...tail]);
  onFolders?.(foldersOf(listing?.worktrees, hostId));
  const worktree = pickWorktree(listing?.worktrees, hostId, folder);
  if (!worktree) {
    throw folder
      ? new HostError('no_folder', 'the configured project folder is not a workspace on this host')
      : new HostError('no_project', 'no project on this host to start a terminal in');
  }
  check();
  let created;
  try {
    created = await orca([
      'terminal', 'create', '--worktree', `id:${worktree}`,
      '--title', TITLE, '--command', typed(script), ...tail,
    ], { timeoutMs: left() });
  } catch (error) {
    // A create that timed out may still have opened the terminal.
    await closeStray(orca, worktree, tail);
    throw error;
  }
  const handle = created?.terminal?.handle;
  if (typeof handle !== 'string' || !SAFE_ID.test(handle)) {
    await closeStray(orca, worktree, tail);
    throw new HostError('bad_output', 'orca gave no terminal handle');
  }
  try {
    const lines = [];
    // Paged from the first retained line; a cursor is a string of digits.
    let cursor = '0';
    for (;;) {
      let read;
      try {
        read = await call([
          'terminal', 'read', '--terminal', handle, '--cursor', cursor,
          '--limit', String(READ_LIMIT), ...tail,
        ]);
        failing = null;
      } catch (error) {
        // The same cursor is read again, so nothing is lost or read twice.
        failing ??= { since: now(), error };
        failing.error = error;
        if (error instanceof HostError) throw error;
        check();
        await pause();
        continue;
      }
      const term = read?.terminal ?? {};
      if (term.truncated) throw new HostError('bad_output', 'the terminal dropped part of the output');
      const shown = Array.isArray(term.tail) ? term.tail.map(String) : [];
      started ||= shown.some(isBegin);
      lines.push(...shown);
      const next = String(term.nextCursor ?? '');
      if (/^\d{1,12}$/.test(next)) cursor = next;
      if (term.limited && cursor !== String(term.latestCursor)) continue;
      const block = readBlock(lines);
      if (block) return block;
      if (term.status === 'exited') throw new HostError('failed', 'the terminal ended early');
      check();
      // A cancel ends the wait early; the next call then stops.
      await pause();
    }
  } catch (error) {
    if (error instanceof ExtractError) throw new HostError(error.code, error.message, error.detail);
    throw error;
  } finally {
    await closeTerminal(orca, handle, tail, () => sleep(pollMs));
  }
}
