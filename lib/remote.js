// Runs ccusage on another host through an Orca terminal: create it in one of that host's
// workspaces, read its text until the end marker, and always close it.
import { extract, ExtractError } from './extract.js';
import { CCUSAGE_ARGS, SKIP_ENV, SKIP_PATH } from './ccusage.js';

const ENV_NAMES = new Set(Object.values(SKIP_ENV));

// Typed into the host's own shell (bash, zsh or fish), so the whole script sits in one pair of
// single quotes and uses none inside. Each marker is split by "" so the echoed command never
// matches. stdout goes compressed to the terminal on fd 3; stderr is kept to name a locked agent.
export function remoteCommand(skipEnvNames = []) {
  const skips = skipEnvNames.map((name) => {
    if (!ENV_NAMES.has(name)) throw new Error(`unknown skip variable: ${name}`);
    return `${name}=${SKIP_PATH} `;
  }).join('');
  return "bash -c 'set -o pipefail; echo CW_BEG\"\"IN; "
    + 'if command -v ccusage >/dev/null 2>&1; then '
    + `{ err=$( { ${skips}ccusage ${CCUSAGE_ARGS.join(' ')} | gzip -c | base64 >&3; } 2>&1 ); code=$?; } 3>&1; `
    + 'if [ -n "$err" ]; then printf "%s\\n" "$err" | head -c 2000 | sed "s/^/CW_E""RR /"; fi; echo CW_EXIT_$code; '
    + "else echo CW_NO_CC\"\"USAGE; fi; echo CW_E\"\"ND'";
}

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

// The workspace to start the terminal in: any live one on that host, the main checkout first.
export function pickWorktree(worktrees, hostId) {
  const usable = (worktrees ?? []).filter((tree) => tree?.hostId === hostId
    && !tree.isArchived
    && typeof tree.worktreeId === 'string'
    && SAFE_ID.test(tree.worktreeId));
  usable.sort((a, b) => Number(Boolean(b.isMainWorktree)) - Number(Boolean(a.isMainWorktree)));
  return usable[0]?.worktreeId ?? null;
}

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

// orca(argv) runs one orca command and resolves with its JSON result.
export async function runRemote({
  orca, target, hostId, skipEnvNames = [], timeoutMs, pollMs = 1_500, sleep,
}) {
  const tail = ['--environment', target, '--json'];
  const listing = await orca(['worktree', 'ps', '--limit', '300', ...tail]);
  const worktree = pickWorktree(listing?.worktrees, hostId);
  if (!worktree) throw new HostError('no_project', 'no project on this host to start a terminal in');

  let created;
  try {
    created = await orca([
      'terminal', 'create', '--worktree', `id:${worktree}`,
      '--title', TITLE, '--command', remoteCommand(skipEnvNames), ...tail,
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
      const data = extract(lines);
      if (data) return data;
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
