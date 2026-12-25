// Every time limit of the worker, in one place, with what each one is for. The rules are in the README
// under "Limits".
const SECOND = 1_000;
const MINUTE = 60 * SECOND;

export const LIMITS = Object.freeze({
  // One host's whole load: ccusage, a retry after a locked database, reading the answer. A computer with
  // a very large history was seen to need 220 s for 30 days at low priority; this leaves eight times
  // that for the first full load or a busier machine, and is still an end. A Refresh with --since has
  // the same limit: ccusage opens or reads files older than the start too, so it can take as long.
  loadMs: 30 * MINUTE,
  // How long a server's terminal may take to start the script. A host that never starts it is given up
  // long before a load's limit.
  startMs: 3 * MINUTE,
  // How long a server may fail to answer reads of its terminal, in the middle of a load, before it is
  // given up. The load itself goes on in the terminal meanwhile.
  graceMs: 2 * MINUTE,
  // The short calls: ccusage --version before a local load, and per host for a Check; an install.
  versionMs: 10 * SECOND,
  checkMs: MINUTE,
  writeMs: 10 * MINUTE,
  // While a job runs the worker makes one small storage call this often: Orca stops a plugin's worker
  // that has had no call in either direction for 5 minutes, as happens when the panel is closed.
  beatMs: MINUTE,
});

// "180 s", "600 s", "12 min 30 s": seconds up to ten minutes, then minutes.
export function span(ms) {
  const seconds = Math.max(0, Math.round(ms / SECOND));
  if (seconds <= 600) return `${seconds} s`;
  const rest = seconds % 60;
  return `${Math.floor(seconds / 60)} min${rest ? ` ${rest} s` : ''}`;
}
