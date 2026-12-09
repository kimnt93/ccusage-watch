// The plugin's worker. It runs ccusage only when a panel asks for a refresh.
import './lib/lean.js';
import { createService } from './lib/service.js';

let service = null;

export default function activate(orca) {
  const get = () => (service ??= createService());
  orca.panels.handle('refresh', ({ host } = {}) => get().refresh({ host: String(host ?? 'all') }));
  orca.panels.handle('status', () => service?.status() ?? { job: null, running: false });
  orca.panels.handle('take', ({ job, host, part } = {}) => service?.take({
    job: Number(job), host: String(host), part: Number(part) || 0,
  }) ?? null);
}

export function deactivate() {
  service?.close();
  service = null;
}
