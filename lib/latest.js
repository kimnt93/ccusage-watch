// "Check for updates": the one registry lookup of the plugin, made by npm and not by the plugin. It
// runs `npm view ccusage version` on the machine the Orca app runs on, only when the person presses
// the button. What npm prints is untrusted text: only a strict MAJOR.MINOR.PATCH is accepted, and
// that exact string is what later installs name. Hosts need no network access for the check: each
// one only answers `ccusage --version`.
import { SEMVER, compareVersions, isVersion } from './config.js';

export const LOOKUP_ARGS = Object.freeze(['view', 'ccusage', 'version']);
const LOOKUP_MS = 30_000;

export class LookupError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

// The version npm printed, or a LookupError. Nothing else about the output is used.
export function parseLookup(stdout) {
  const text = String(stdout ?? '').trim();
  if (!SEMVER.test(text)) {
    throw new LookupError('bad_version', 'npm did not answer with a plain version number (x.y.z)');
  }
  return text;
}

// run(bin, argv, { timeoutMs, maxOutput }) is the worker's runner; bin is npm on this machine.
export async function lookupLatest({ run, bin, timeoutMs = LOOKUP_MS }) {
  if (!bin) throw new LookupError('no_npm', 'npm not found on this machine, so the latest version cannot be asked for');
  let result;
  try {
    result = await run(bin, [...LOOKUP_ARGS], { timeoutMs, maxOutput: 64 * 1024 });
  } catch (error) {
    if (error.code === 'timeout') throw new LookupError('timeout', `npm did not answer in ${Math.round(timeoutMs / 1000)} s`);
    throw new LookupError(error.code ?? 'failed', 'npm could not be started');
  }
  if (result.code !== 0) throw new LookupError('failed', `npm view failed (exit ${result.code})`);
  return parseLookup(result.stdout);
}

// The version a host's `ccusage --version` printed, or null. ccusage prints its name and the number;
// anything that is not a plain release (a pre-release, a path, other text) is not read as a version.
export function parseInstalled(text) {
  for (const word of String(text ?? '').split(/\s+/)) if (SEMVER.test(word)) return word;
  return null;
}

// Where a host stands against the latest: current, outdated, missing or unreachable; '' while the
// latest is not known. `code` is how the host's last read ended. A host that did not answer at all
// is unreachable; a ccusage that answered but whose version cannot be read counts as outdated, since
// installing the latest is the fix.
export function statusOf({ code, version, latest }) {
  if (!code) return '';
  if (code === 'missing') return 'missing';
  if (!['ok', 'failed', 'bad_output'].includes(code)) return 'unreachable';
  if (!isVersion(latest)) return '';
  return isVersion(version) && compareVersions(version, latest) >= 0 ? 'current' : 'outdated';
}

export const STATUS_TEXT = Object.freeze({
  current: 'up to date', outdated: 'outdated', missing: 'not installed', unreachable: 'unreachable',
});
