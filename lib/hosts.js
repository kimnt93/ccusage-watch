// The nodes one Refresh reads: this machine and the Orca servers saved in this Orca, as the Orca
// app lists them. SSH targets are not nodes and are never listed. The rules are in the README
// under "Hosts".
const ID = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,79}$/;
const NAME_MAX = 80;

const clean = (value) => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, NAME_MAX);

export const LOCAL = Object.freeze({ key: 'local:local', id: 'local', name: 'this machine', kind: 'local', also: [] });

// `kind:id`, the only identity the worker and the page use for a host.
export const HOST_KEY = /^(local|environment):[A-Za-z0-9_][A-Za-z0-9_.:-]{0,79}$/;

// status: `orca status --json`; named: `orca host name --json`; environments: `orca environment
// list --json`. Any of them may be missing.
export function parseNodes({ status, named, environments } = {}) {
  const self = status?.runtime?.runtimeId || null;
  const local = { ...LOCAL, name: clean(named?.machineName) || LOCAL.name, also: [] };
  const out = [local];
  const byRuntime = new Map();
  const seen = new Set();
  for (const env of Array.isArray(environments?.environments) ? environments.environments : []) {
    if (typeof env?.id !== 'string' || !ID.test(env.id) || seen.has(env.id)) continue;
    seen.add(env.id);
    const name = clean(env.name) || env.id;
    const runtime = typeof env.runtimeId === 'string' && env.runtimeId ? env.runtimeId : null;
    const first = runtime === self && self ? local : byRuntime.get(runtime);
    if (runtime && first) {
      if (name !== first.name && !first.also.includes(name)) first.also.push(name);
      continue;
    }
    const row = { key: `environment:${env.id}`, id: env.id, name, kind: 'environment', also: [] };
    if (runtime) byRuntime.set(runtime, row);
    out.push(row);
  }
  return label(out);
}

// Servers saved under the same name are told apart by their place in the list: "lab", "lab (2)".
function label(hosts) {
  const taken = new Set();
  for (const host of hosts) {
    let name = host.name;
    for (let n = 2; taken.has(name); n += 1) name = `${host.name} (${n})`;
    host.name = name;
    taken.add(name);
  }
  return hosts;
}
