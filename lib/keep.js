// "Keep ccusage latest": which hosts may be updated, unattended, before a Refresh. An unattended
// install is a write on a server, so each step is explicit and stays in this one file:
//   - the switch is on (settings.keepLatest, default KEEP_LATEST.on);
//   - a version is known: the exact string the last "Check for updates" got from npm, which is the
//     only version ever installed (never an unpinned @latest);
//   - the person said yes for this host in the one-time consent, for this exact command shape;
//   - the host was reached at its last read, and does not already have that version or newer;
//   - it was not tried in the last KEEP_LATEST.everyMs (success or failure alike).
import { createHash } from 'node:crypto';
import { KEEP_LATEST, compareVersions, isVersion } from './config.js';
import { HOST_KEY } from './hosts.js';
import { installCommands } from './scripts.js';

// Changes whenever the install commands change, so an older consent no longer covers them.
export const SHAPE = createHash('sha256').update(JSON.stringify(installCommands('0.0.0'))).digest('hex').slice(0, 16);

const keys = (list) => [...new Set((Array.isArray(list) ? list : []).filter((k) => typeof k === 'string' && HOST_KEY.test(k)))];

// The stored consent, or nothing at all when it is not for the current command shape.
export function cleanConsent(raw) {
  if (!raw || typeof raw !== 'object' || raw.shape !== SHAPE) return { shape: SHAPE, decided: [], allowed: [] };
  const decided = keys(raw.decided);
  return { shape: SHAPE, decided, allowed: keys(raw.allowed).filter((k) => decided.includes(k)) };
}

// The hosts the person has not been asked about yet.
export const unasked = (consent, hosts) => hosts.filter((host) => !consent.decided.includes(host.key));

// What one consent answer does: the hosts it listed are decided, and allowed where ticked.
export function decide(consent, listed, ticked) {
  const shown = new Set(listed);
  const allowed = new Set(ticked.filter((key) => shown.has(key)));
  return {
    shape: SHAPE,
    decided: [...new Set([...consent.decided, ...listed])],
    allowed: [...consent.allowed.filter((key) => !shown.has(key)), ...allowed],
  };
}

// For each host: { version } to update to now, or { why } (empty when there is nothing to say).
// versions: host key -> { code, version } from its last read; blocked: host key -> why it was not
// reached; attempts: host key -> time of the last try.
export function planUpdates({ keepLatest, latest, consent, attempts, hosts, versions, blocked, now, everyMs = KEEP_LATEST.everyMs }) {
  const plan = new Map();
  for (const { key } of hosts) {
    const seen = versions.get(key);
    const settle = (why = '') => plan.set(key, { why });
    if (!keepLatest || !isVersion(latest)) settle();
    else if (blocked.has(key) || seen?.code === 'missing') settle();
    else if (seen?.code === 'ok' && isVersion(seen.version) && compareVersions(seen.version, latest) >= 0) settle();
    else if (!consent.allowed.includes(key)) {
      settle(consent.decided.includes(key) ? 'Keep ccusage latest is not allowed for this host' : 'Keep ccusage latest: no consent for this host yet');
    } else if (now - (attempts[key] ?? -Infinity) < everyMs) {
      settle(`not updated: tried less than ${Math.round(everyMs / 3_600_000)} h ago`);
    } else plan.set(key, { version: latest });
  }
  return plan;
}
