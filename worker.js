// The plugin's worker. It runs ccusage only when a panel asks for a refresh, and changes hosts
// only for an Update or Install batch the person confirmed.
import './lib/lean.js';
import { createService } from './lib/service.js';

let service = null;

// The plugin's own store on the Orca host (storage:own). Only per-host Config and the Offline,
// Show and Group by switches live there.
const storeOf = (orca) => ({
  get: async (key) => (await orca.host.call('storage.get', { key }))?.value ?? null,
  set: async (key, value) => { await orca.host.call('storage.set', { key, value }); },
});

export default function activate(orca) {
  const get = () => (service ??= createService({ storage: storeOf(orca) }));
  const handle = (name, fn) => orca.panels.handle(name, (input = {}) => fn(input ?? {}));
  handle('refresh', ({ host }) => get().refresh({ host: String(host ?? 'all') }));
  handle('status', () => service?.status() ?? { job: null, running: false });
  handle('cancel', () => service?.cancel() ?? { job: null, running: false });
  handle('take', ({ job, host, part }) => service?.take({
    job: Number(job), host: String(host), part: Number(part) || 0,
  }) ?? null);
  handle('settings.get', () => get().settingsGet());
  handle('settings.set', ({ offline, metric, by }) => get().settingsSet(Object.fromEntries(
    Object.entries({ offline, metric, by }).filter(([, value]) => value !== undefined),
  )));
  handle('config.get', ({ host }) => get().configGet({ host: String(host) }));
  handle('config.save', ({ host, config, items }) => get().configSave({
    host: String(host), config, items: Array.isArray(items) ? items : undefined,
  }));
  handle('preview', ({ kind, host, hosts }) => get().preview({
    kind: String(kind),
    host: String(host),
    hosts: hosts === 'all' ? 'all' : Array.isArray(hosts) ? hosts.map(String) : undefined,
  }));
  handle('run', ({ token }) => get().run({ token: String(token) }));
}

export function deactivate() {
  service?.close();
  service = null;
}
