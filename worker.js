// The plugin's worker. It runs ccusage only when a panel asks for a refresh, asks npm for the latest
// version only when "Check for updates" is pressed, and changes hosts only for an Update or Install
// batch the person confirmed, or for the hosts they allowed once under "Keep ccusage latest".
import './lib/lean.js';
import { createService } from './lib/service.js';
import { SETTING_NAMES } from './lib/settings.js';

let service = null;

// The plugin's own store on the Orca host (storage:own): per-host Config, the view settings, the
// last latest version, and the one-time consent.
const storeOf = (orca) => ({
  get: async (key) => (await orca.host.call('storage.get', { key }))?.value ?? null,
  set: async (key, value) => { await orca.host.call('storage.set', { key, value }); },
  delete: async (key) => { await orca.host.call('storage.delete', { key }); },
  keys: async () => (await orca.host.call('storage.keys', {}))?.keys ?? [],
});

export default function activate(orca) {
  const get = () => (service ??= createService({ storage: storeOf(orca) }));
  const handle = (name, fn) => orca.panels.handle(name, (input = {}) => fn(input ?? {}));
  handle('refresh', ({ host, mode }) => get().refresh({ host: String(host ?? 'all'), mode: mode === 'full' ? 'full' : 'incremental' }));
  handle('cache.info', () => get().cacheInfo());
  handle('cache.clear', ({ host }) => get().cacheClear({ host: String(host ?? 'all') }));
  handle('check', () => get().check());
  handle('status', () => service?.status() ?? { job: null, running: false });
  handle('cancel', () => service?.cancel() ?? { job: null, running: false });
  handle('take', ({ job, host, part }) => service?.take({
    job: Number(job), host: String(host), part: Number(part) || 0,
  }) ?? null);
  handle('settings.get', () => get().settingsGet());
  handle('settings.set', (input) => get().settingsSet(Object.fromEntries(
    SETTING_NAMES.filter((name) => input[name] !== undefined).map((name) => [name, input[name]]),
  )));
  handle('consent.get', ({ all }) => get().consentGet({ all: all === true }));
  handle('consent.save', ({ token, allowed }) => get().consentSave({
    token: String(token), allowed: Array.isArray(allowed) ? allowed : [],
  }));
  handle('config.get', ({ host }) => get().configGet({ host: String(host) }));
  handle('config.preview', ({ host, config }) => get().configPreview({ host: String(host), config }));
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
