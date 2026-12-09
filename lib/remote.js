// Runs one script on a host through an Orca terminal: create it in one of that host's workspaces,
// read its text until the end marker, and always close it.
import { ExtractError, readBlock } from './extract.js';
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

// orca(argv) runs one orca command and resolves with its JSON result. Resolves with the block
// the script printed; onFolders hears the project folders seen on that host.
export async function runOnHost({
  orca, target, hostId, folder = '', script, timeoutMs, pollMs = 1_500, sleep, onFolders,
}) {
  const tail = ['--environment', target, '--json'];
  const listing = await orca(['worktree', 'ps', '--limit', '300', ...tail]);
  onFolders?.(foldersOf(listing?.worktrees, hostId));
  const worktree = pickWorktree(listing?.worktrees, hostId, folder);
  if (!worktree) {
    throw folder
      ? new HostError('no_folder', 'the configured project folder is not a workspace on this host')
      : new HostError('no_project', 'no project on this host to start a terminal in');
  }
  let created;
  try {
    created = await orca([
      'terminal', 'create', '--worktree', `id:${worktree}`,
      '--title', TITLE, '--command', typed(script), ...tail,
    ]);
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
    const deadline = Date.now() + timeoutMs;
    const lines = [];
    // Paged from the first retained line; a cursor is a string of digits.
    let cursor = '0';
    for (;;) {
      const read = await orca([
        'terminal', 'read', '--terminal', handle, '--cursor', cursor,
        '--limit', String(READ_LIMIT), ...tail,
      ]);
      const term = read?.terminal ?? {};
      if (term.truncated) throw new HostError('bad_output', 'the terminal dropped part of the output');
      lines.push(...(Array.isArray(term.tail) ? term.tail.map(String) : []));
      const next = String(term.nextCursor ?? '');
      if (/^\d{1,12}$/.test(next)) cursor = next;
      if (term.limited && cursor !== String(term.latestCursor)) continue;
      const block = readBlock(lines);
      if (block) return block;
      if (term.status === 'exited') throw new HostError('failed', 'the terminal ended early');
      if (Date.now() > deadline) {
        throw new HostError('timeout', `no answer in ${Math.round(timeoutMs / 1000)} s`);
      }
      await sleep(pollMs);
    }
  } catch (error) {
    if (error instanceof ExtractError) throw new HostError(error.code, error.message, error.detail);
    throw error;
  } finally {
    await orca(['terminal', 'close', '--terminal', handle, ...tail]).catch(() => {});
  }
}
