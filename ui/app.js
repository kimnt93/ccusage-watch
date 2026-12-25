// The dashboard. It runs nothing on a host until Refresh, Update or Install is pressed (the last two
// on one server or on several ticked ones, after one confirmation), and keeps usage in this page's
// memory only. Opening it reads the stored switches (Offline, metric, group
// by); opening Config reads the plugin's own stored per-host settings.
import { ago, clock, compact, full, h, localDate, money, progress, s, span } from './dom.js';
import {
  DEFAULT_RANGES, folderName, groupDays, inRange, mergeReports, modelsByUse, OTHER, sessionsInRange, sortSessions,
  stackBy, sumRows, topModel, TOP,
} from './group.js';
import { hostFilter, legend as legendOf, rangePicker } from './filters.js';
import { configArea, build as buildConfig, newDraft, resetAll, paint as paintPreview } from './config.js';
import { consentDialog, updatesPanel } from './updates.js';
import { createResolver, mergeReport, namesOf } from './models.js';

const VIEWS = [['daily', 'Daily'], ['weekly', 'Weekly'], ['monthly', 'Monthly'], ['sessions', 'Sessions']];
const NAMES = [['merged', 'Merged'], ['raw', 'Raw']];
const CHART_MAX = 31;
const PAGE = 100;
// A busy worker may miss a question: only this many missed in a row end a load on the page.
const MISSES = 5;
const SERIES = 6;
const METRICS = [['cost', 'Cost'], ['tokens', 'Tokens']];
const GROUPS = [['machine', 'Machine'], ['harness', 'Harness'], ['model', 'Model']];
const KIND_COLUMNS = [['input', 'Input'], ['output', 'Output'], ['cacheWrite', 'Cache write'], ['cacheRead', 'Cache read']];

const ICON_REFRESH = 'M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8 M3 3v5h5 M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16 M16 16h5v5';
const ICON_CHEVRON = 'M6 9l6 6 6-6';
const ICON_SETTINGS = 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z';

export function createApp({ ask, root = document.getElementById('app'), now = () => Date.now() }) {
  const state = {
    view: 'daily',
    // The view filters, all kept in the plugin's storage: the hosts shown (null: all), the range of
    // each view, the legend choice of each Group by (null: all) and Merged or Raw model names.
    filter: null,
    ranges: { ...DEFAULT_RANGES },
    legend: { machine: null, harness: null, model: null },
    names: 'merged',
    keepLatest: true,
    menu: { hosts: false, range: false, split: false, search: '', draft: null },
    // The local history cache: what the Config area lists, the dialog that asks before Reload all
    // history, and the last word on Clear cache.
    cache: null,
    reload: false,
    cacheNote: '',
    sort: { key: 'last', desc: true },
    limit: PAGE,
    known: [],
    hosts: new Map(),
    reports: new Map(),
    job: null,
    kind: 'load',
    running: false,
    cancelling: false,
    timeoutMs: null,
    loadLimitMs: null,
    offline: false,
    metric: 'cost',
    by: 'machine',
    lastLoaded: null,
    warning: '',
    failed: false,
    config: null,
    draft: newDraft(),
    configOpen: false,
    configNote: '',
    confirm: null,
    // ccusage versions: the latest npm answer (from the last Check), each host's own version and
    // status, the consent for Keep ccusage latest and the dialog that asks for it.
    latest: null,
    versions: new Map(),
    checkLive: new Map(),
    checkNote: '',
    updatesOpen: false,
    consent: null,
    consentAsk: null,
    consentTicks: new Set(),
    everyHours: 6,
    // The servers ticked for Config, Update and Install, and the latest Update or Install job with
    // one result line per host.
    picked: new Set(),
    batch: null,
  };
  let timer = null;

  const icon = (path, cls) => s('svg', { viewBox: '0 0 24 24', class: cls, 'aria-hidden': 'true' },
    s('path', { d: path }));
  // A host keeps its colour: its place among the hosts loaded so far.
  const hostIndex = (name) => [...state.reports.values()].findIndex((r) => r.name === name);
  const tone = (name) => (hostIndex(name) < 0 ? '' : `s${hostIndex(name) % SERIES}`);

  async function takeReport(job, host) {
    let text = '';
    for (let part = 0, parts = 1; part < parts; part += 1) {
      const answer = await ask('take', { job, host: host.key, part });
      if (!answer) return null;
      parts = answer.parts;
      text += answer.text;
    }
    return JSON.parse(text);
  }

  async function absorb(status) {
    if (!status?.job) return;
    state.job = status.job;
    state.kind = status.kind ?? state.kind;
    state.running = status.running;
    state.cancelling = Boolean(status.cancelling);
    state.timeoutMs = status.timeoutMs ?? state.timeoutMs;
    if (status.known?.length) forget(status.known);
    const write = status.kind === 'install' || status.kind === 'update';
    if (status.latest) state.latest = status.latest;
    for (const host of status.hosts ?? []) {
      if (host.version !== undefined) {
        state.versions.set(host.key, {
          name: host.name, version: host.version, status: host.status ?? '', outdated: host.outdated ?? '',
          message: host.state === 'error' ? host.message : '', update: host.update ?? '',
        });
      }
    }
    if (status.kind === 'check') {
      state.checkLive = new Map((status.hosts ?? []).map((host) => [host.key, host]));
      state.checkNote = status.running ? '' : status.warning ?? '';
      return;
    }
    if (write) {
      state.batch = {
        kind: status.kind, running: status.running, startedAt: status.startedAt, timeoutMs: status.timeoutMs,
        hosts: status.hosts ?? [],
      };
    } else {
      state.warning = status.warning ?? '';
    }
    for (const host of status.hosts ?? []) {
      // An Install loads each host it installed on; only those rows and reports change. The rest
      // of the batch shows in its own result lines.
      if (write && !(host.note || (host.state === 'ok' && host.parts > 0))) continue;
      const seen = state.hosts.get(host.key);
      const fresh = !seen || seen.job !== status.job || seen.state !== host.state;
      state.hosts.set(host.key, { ...host, job: status.job });
      const shown = host.state === 'ok' || host.cache?.stale;
      if (fresh && shown && host.parts > 0) {
        try {
          const report = await takeReport(status.job, host);
          if (report) state.reports.set(host.key, { name: host.name, report, at: host.refreshedAt });
        } catch {
          state.hosts.set(host.key, { ...host, job: status.job, state: 'error', message: `${host.name}: the result could not be read` });
        }
      }
      if (host.state === 'error' && !host.cache?.stale) state.reports.delete(host.key);
    }
    if (write) return;
    if (!status.running) {
      state.lastLoaded = status.finishedAt;
      const hosts = status.hosts ?? [];
      state.failed = Boolean(status.warning) || (hosts.length > 0 && hosts.every((x) => x.state === 'error'));
    }
  }

  // The latest host list is the only one: a host no longer listed (removed, or now folded into
  // another) loses its row and its data, and a kept host takes its current name.
  function forget(known) {
    state.known = known;
    const names = new Map(known.map((host) => [host.key, host.name]));
    for (const key of state.picked) if (!names.has(key)) state.picked.delete(key);
    for (const key of state.versions.keys()) if (!names.has(key)) state.versions.delete(key);
    if (state.filter) state.filter = state.filter.filter((key) => names.has(key));
    for (const map of [state.hosts, state.reports]) {
      for (const [key, value] of map) {
        if (!names.has(key)) map.delete(key);
        else value.name = names.get(key);
      }
    }
  }

  // The page stops waiting for what runs: no row may go on saying that it loads.
  function giveUp(why) {
    const end = (host) => (host.state === 'running' || host.state === 'waiting'
      ? { ...host, state: 'error', message: `${host.name}: its result did not arrive` } : host);
    state.running = false;
    state.cancelling = false;
    state.failed = true;
    state.warning = why;
    for (const map of [state.hosts, state.checkLive]) for (const [key, host] of map) map.set(key, end(host));
    if (state.batch) state.batch = { ...state.batch, running: false, hosts: state.batch.hosts.map(end) };
  }

  let missed = 0;
  async function poll() {
    timer = null;
    try {
      const status = await ask('status', {});
      missed = 0;
      if (status && !status.job) {
        giveUp(`the plugin was restarted and this ${state.kind === 'load' ? 'load' : 'job'} ended with it; press Refresh to load again`);
      } else await absorb(status);
    } catch {
      missed += 1;
      if (missed >= MISSES) {
        missed = 0;
        giveUp('the plugin worker did not answer');
      }
    }
    render();
    if (state.running) timer = setTimeout(poll, 1_000);
  }

  async function begin(request) {
    try {
      const answer = await request();
      if (answer?.refused === 'busy') state.configNote = 'Another load, install or update is running; try again when it ends.';
      else if (answer?.refused) state.configNote = 'That action was not confirmed; nothing ran.';
      if (answer?.refused) state.running = Boolean(answer.running);
      await absorb(answer);
    } catch {
      state.running = false;
      state.failed = true;
      state.warning = 'the plugin worker did not answer';
    }
    render();
    if (state.running && !timer) timer = setTimeout(poll, 1_000);
  }

  // mode 'full' is Reload all history; the default asks ccusage only for the newest days when it can.
  function startRefresh(mode = 'incremental') {
    state.running = true;
    state.kind = 'load';
    state.failed = false;
    state.batch = null;
    state.cacheNote = '';
    render();
    begin(() => ask('refresh', { host: 'all', mode }));
  }

  // Refresh first asks whether Keep ccusage latest has hosts to ask about (one time per host).
  let asking = false;
  async function refresh(mode = 'incremental') {
    if (state.running || asking) return;
    asking = true;
    try {
      const answer = await ask('consent.get', {});
      if (answer?.ok && answer.needed) {
        openConsentDialog(answer, true, mode);
        return;
      }
    } catch {
      // The consent is not needed to read usage: without it no host is updated.
    } finally {
      asking = false;
    }
    startRefresh(mode);
  }

  function openConsentDialog(answer, forRefresh, mode = 'incremental') {
    state.consentAsk = { ...answer, forRefresh, mode };
    state.consentTicks = new Set(answer.items.filter((item) => item.allowed).map((item) => item.key));
    state.everyHours = answer.everyHours ?? state.everyHours;
    render();
  }

  async function openConsent() {
    try {
      const answer = await ask('consent.get', { all: true });
      if (answer?.ok && answer.needed) openConsentDialog(answer, false);
      else state.checkNote = answer?.error ?? 'Press Check for updates first.';
    } catch {
      state.checkNote = 'the plugin worker did not answer';
    }
    render();
  }

  async function saveConsent() {
    const { token, forRefresh, mode } = state.consentAsk;
    const allowed = [...state.consentTicks];
    state.consentAsk = null;
    try {
      const answer = await ask('consent.save', { token, allowed });
      if (answer?.ok) state.consent = answer.consent;
      else state.checkNote = 'The choice was not saved; nothing will be updated.';
    } catch {
      state.checkNote = 'The choice could not be saved; nothing will be updated.';
    }
    render();
    if (forRefresh) startRefresh(mode);
  }

  function closeConsent(proceed) {
    const { forRefresh, mode } = state.consentAsk;
    state.consentAsk = null;
    render();
    if (forRefresh && proceed) startRefresh(mode);
  }

  // ---- the cache ----

  async function readCache() {
    try {
      state.cache = await ask('cache.info', {});
    } catch {
      state.cache = null;
    }
  }

  async function clearCache(host = 'all') {
    if (state.running) return;
    state.menu = { ...state.menu, split: false };
    try {
      const answer = await ask('cache.clear', { host });
      state.cacheNote = answer?.ok
        ? 'Cache cleared. The next Refresh calls ccusage for the whole history, like the first one.'
        : 'The cache was not cleared: another load, install or update is running.';
    } catch {
      state.cacheNote = 'The cache could not be cleared.';
    }
    await readCache();
    render();
  }

  function askReload() {
    if (state.running) return;
    state.menu = { ...state.menu, split: false };
    state.reload = true;
    render();
  }

  function confirmReload() {
    state.reload = false;
    refresh('full');
  }

  function check() {
    if (state.running) return;
    state.running = true;
    state.kind = 'check';
    state.updatesOpen = true;
    state.checkNote = '';
    state.batch = null;
    render();
    begin(() => ask('check', {}));
  }

  async function cancel() {
    if (!state.running) return;
    state.cancelling = true;
    render();
    try {
      await absorb(await ask('cancel', {}));
    } catch {
      state.warning = 'the plugin worker did not answer';
    }
    render();
  }

  // What the plugin keeps for the page, in the page's own words.
  function takeSettings(settings) {
    if (!settings) return;
    state.offline = settings.offline === true;
    if (typeof settings.keepLatest === 'boolean') state.keepLatest = settings.keepLatest;
    if (METRICS.some(([id]) => id === settings.metric)) state.metric = settings.metric;
    if (GROUPS.some(([id]) => id === settings.by)) state.by = settings.by;
    if (NAMES.some(([id]) => id === settings.modelNames)) state.names = settings.modelNames;
    if (settings.legend) state.legend = { ...state.legend, ...settings.legend };
    if (settings.ranges) state.ranges = { ...state.ranges, ...settings.ranges };
    if (settings.hosts === null || (Array.isArray(settings.hosts) && settings.hosts.every((key) => typeof key === 'string'))) state.filter = settings.hosts;
    if (settings.latest) state.latest = settings.latest;
    if (settings.consent) state.consent = settings.consent;
    if (settings.loadLimitMs) state.loadLimitMs = settings.loadLimitMs;
  }

  // Saves a view setting; the page already shows it. The stored value is only for next time.
  async function save(change) {
    try {
      takeSettings((await ask('settings.set', change))?.settings);
    } catch {
      state.warning = 'the setting could not be saved';
    }
    render();
  }

  const SETTING_STATE = { offline: 'offline', keepLatest: 'keepLatest', metric: 'metric', by: 'by', modelNames: 'names' };
  function setSetting(change) {
    for (const [name, value] of Object.entries(change)) state[SETTING_STATE[name]] = value;
    render();
    return save(change);
  }

  // The servers ticked in the list: what Config, Update and Install act on. The Hosts filter above
  // the charts is separate and never changes this.
  const targets = () => state.known.map((host) => host.key).filter((key) => state.picked.has(key));
  const nameOf = (key) => state.known.find((host) => host.key === key)?.name ?? key;
  const versionOf = (key) => state.versions.get(key)?.version || state.hosts.get(key)?.version || '';
  // Servers that a change may be applied to: listed, and reached at the last load.
  const selectable = () => [...state.hosts.values()].filter((host) => !host.blocked && state.known.some((k) => k.key === host.key));
  // With every selectable server ticked, the worker is asked for 'all', so it lists the others as
  // skipped, with the reason, in the confirmation.
  const everyPicked = () => {
    const keys = selectable().map((host) => host.key);
    return keys.length > 0 && keys.every((key) => state.picked.has(key));
  };
  const asked = (keys) => (everyPicked() && keys.length === state.picked.size ? 'all' : keys);

  async function loadConfig() {
    const keys = targets();
    state.config = null;
    state.draft = newDraft();
    if (!keys.length) return;
    try {
      const infos = await Promise.all(keys.map((host) => ask('config.get', { host })));
      if (keys.join() !== targets().join()) return;
      state.config = { infos, model: infos[0].model, version: infos[0].version };
    } catch {
      state.configNote = 'The stored Config could not be read.';
    }
  }

  async function openConfig() {
    state.configOpen = !state.configOpen;
    state.configNote = '';
    if (state.configOpen) await Promise.all([loadConfig(), readCache()]);
    render();
  }

  async function setPicked(keys) {
    state.picked = new Set(keys);
    state.configNote = '';
    if (state.configOpen) {
      render();
      await loadConfig();
    }
    render();
  }

  // Each ticked server gets its own full Config, stored under its own key.
  async function saveConfig() {
    const items = state.config.infos.map((info) => ({ host: info.host, config: buildConfig(state, info) }));
    const answer = await ask('config.save', { items });
    if (answer?.ok) {
      await loadConfig();
      state.configNote = `Saved for ${items.length === 1 ? nameOf(items[0].host) : `${items.length} servers`}. It is used from the next Refresh, Install or Update.`;
    } else {
      state.configNote = answer?.error ?? 'Not saved.';
    }
    render();
  }

  // keys: host keys or 'all'. The worker answers with every host it would touch, the command for
  // each and the hosts it skips with the reason; nothing runs until Confirm.
  async function askToRun(kind, keys) {
    if (state.running) return;
    const answer = await ask('preview', { kind, hosts: keys });
    if (answer?.ok) {
      state.confirm = answer;
      state.configNote = '';
      state.checkNote = '';
    } else {
      state.configNote = answer?.error ?? 'Not available.';
      state.checkNote = state.configNote;
    }
    render();
  }

  function confirmRun() {
    const { token, kind } = state.confirm;
    state.confirm = null;
    state.kind = kind;
    state.running = true;
    state.batch = null;
    render();
    begin(() => ask('run', { token }));
  }

  // The reports the page shows: the hosts of the filter, with model names merged unless Raw. The
  // resolver reads every host's names, so a label is the same whichever hosts are filtered.
  const mergedCache = new WeakMap();
  function chosen() {
    const keys = state.filter === null ? [...state.reports.keys()] : state.filter;
    const picked = keys.filter((id) => state.reports.has(id));
    let resolve = null;
    if (state.names === 'merged') {
      const names = namesOf([...state.reports.values()].map((r) => r.report));
      const sig = [...names].sort().join('\n');
      resolve = { sig, fn: createResolver(names) };
    }
    return picked.map((id) => {
      const { name, report } = state.reports.get(id);
      if (!resolve) return { host: name, report };
      let hit = mergedCache.get(report);
      if (!hit || hit.sig !== resolve.sig) {
        hit = { sig: resolve.sig, report: mergeReport(report, resolve.fn) };
        mergedCache.set(report, hit);
      }
      return { host: name, report: hit.report };
    });
  }

  // ---- pieces ----

  // What the last Refresh did with the cache, in a few words for the header.
  function cacheSummary() {
    const lines = [...state.hosts.values()].map((host) => host.cache).filter(Boolean);
    if (!lines.length || state.failed) return '';
    if (lines.every((c) => c.mode === 'incremental')) {
      const days = Math.max(...lines.map((c) => c.refreshed));
      return `${days} day${days === 1 ? '' : 's'} refreshed`;
    }
    if (lines.some((c) => c.mode === 'full')) return 'full load';
    return '';
  }

  // Refresh, with a caret for the two rarer actions. Refresh asks ccusage only for the newest days
  // when a cache allows it; Reload all history calls everything and needs a confirmation.
  function refreshControl(failed, writing) {
    const busy = state.running;
    const main = h('button', {
      type: 'button', class: failed ? 'btn failed' : 'btn primary', onClick: () => refresh(), disabled: busy,
      'aria-busy': busy ? 'true' : null,
      title: 'Asks ccusage only for the newest days when this machine has a cache of the host; the first Refresh reads everything.',
    }, icon(ICON_REFRESH, busy && !writing ? 'ico spin' : 'ico'),
    h('span', { text: busy && !writing ? 'Refreshing' : failed ? 'Retry' : 'Refresh' }));
    const caret = h('button', {
      type: 'button', class: `btn caret ${failed ? 'failed' : 'primary'}`, disabled: busy,
      'aria-label': 'More: Reload all history, Clear cache', 'aria-haspopup': 'menu', 'aria-expanded': state.menu.split ? 'true' : 'false',
      onClick: (e) => {
        e.stopPropagation();
        state.menu = { hosts: false, range: false, search: '', draft: null, split: !state.menu.split };
        render();
      },
    }, icon(ICON_CHEVRON, 'ico'));
    const item = (title, text, onClick) => h('button', { type: 'button', role: 'menuitem', class: 'menu-item', onClick },
      h('span', { class: 'menu-title', text: title }), h('span', { class: 'muted small', text }));
    const menu = state.menu.split && !busy ? h('div', { class: 'split-menu card', role: 'menu', onClick: (e) => e.stopPropagation() },
      item('Reload all history\u2026', 'Calls ccusage for everything again and rebuilds the cache. Slow on a long history. Use it after importing or syncing another history, or after a ccusage price update.', askReload),
      item('Clear cache', 'Forgets what is kept here for every host. The next Refresh calls everything, like the first one.', () => clearCache('all'))) : null;
    return h('div', { class: 'split' }, main, caret, menu);
  }

  function header() {
    const failed = state.failed && !state.running;
    const writing = state.running && state.kind !== 'load';
    const button = refreshControl(failed, writing);
    const summary = cacheSummary();
    const loaded = state.running ? (writing ? 'changing hosts\u2026' : 'refreshing\u2026')
      : failed ? 'refresh failed, see below'
        : state.lastLoaded ? `loaded ${ago(state.lastLoaded, now())}${summary ? ` \u00b7 ${summary}` : ''}` : 'not loaded yet';
    const offline = h('label', { class: 'switch', title: 'Ticked: ccusage uses its cached prices and fetches nothing. Used from the next Refresh; it makes the next Refresh read everything again.' },
      h('input', { type: 'checkbox', checked: state.offline, disabled: state.running, onChange: (e) => setSetting({ offline: e.target.checked }) }),
      h('span', { text: 'Offline' }));
    const keep = h('label', { class: 'switch', title: 'On: Refresh may install the version the last Check for updates returned, on the hosts you allowed, at most once per host every 6 hours. Off: Refresh never changes a host.' },
      h('input', { type: 'checkbox', checked: state.keepLatest, disabled: state.running, onChange: (e) => setSetting({ keepLatest: e.target.checked }) }),
      h('span', { text: 'Keep ccusage latest' }));
    return h('header', { class: 'top' },
      h('div', { class: 'title' }, h('h1', { text: 'ccusage-watch' }),
        h('span', { class: failed ? 'error' : 'muted', text: loaded, title: state.lastLoaded ? clock(state.lastLoaded) : null })),
      h('div', { class: 'row' }, keep, offline, state.running ? h('button', {
        type: 'button', class: 'btn', onClick: cancel, disabled: state.cancelling,
        text: state.cancelling ? 'Cancelling\u2026' : 'Cancel',
      }) : null, button));
  }

  function controls() {
    const tabs = h('div', { class: 'tabs', role: 'tablist' }, ...VIEWS.map(([id, text]) => h('button', {
      type: 'button', role: 'tab', 'aria-selected': state.view === id ? 'true' : 'false',
      text,
      onClick: () => {
        state.view = id;
        state.limit = PAGE;
        state.menu = { hosts: false, range: false, split: false, search: '', draft: null };
        render();
      },
    })));
    const toggles = h('div', { class: 'row' },
      h('button', {
        type: 'button', class: 'btn', onClick: () => { state.updatesOpen = !state.updatesOpen; render(); },
        'aria-expanded': state.updatesOpen ? 'true' : 'false',
      }, h('span', { text: 'Updates' })),
      h('button', {
        type: 'button', class: 'btn', onClick: openConfig, 'aria-expanded': state.configOpen ? 'true' : 'false',
      }, icon(ICON_SETTINGS, 'ico'), h('span', { text: 'Config' })));
    return h('div', { class: 'controls' }, hostFilter(filterContext()), rangePicker(filterContext()), tabs, toggles);
  }

  const filterContext = () => ({
    state, root, render, save, nameOf, tone, today: localDate(now()), colour: colourOf,
  });

  // A host still loading shows how long it has run and its limit, so a slow one is plain to see.
  function loadingText(host) {
    if (host.state === 'waiting' || !host.startedAt) return 'waiting…';
    return `${state.cancelling ? 'cancelling' : 'loading'}… ${progress(now() - host.startedAt, state.timeoutMs)}`;
  }

  const tick = (props) => h('input', { type: 'checkbox', ...props });

  // The servers, one row each, with a box to tick it for Config, Update and Install. A server
  // that was not reached at the last Refresh cannot be ticked: the row says why.
  function hostList() {
    const order = state.known.map((host) => host.key);
    const rows = [...state.hosts.values()].sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
    if (!rows.length && !state.warning) return null;
    const pickable = selectable();
    const all = tick({
      checked: everyPicked(), disabled: state.running || !pickable.length,
      'aria-label': 'Select all servers',
      onChange: (e) => setPicked(e.target.checked ? pickable.map((host) => host.key) : []),
    });
    all.indeterminate = state.picked.size > 0 && !everyPicked();
    const bar = rows.length ? h('div', { class: 'row picker' },
      h('label', { class: 'check' }, all, h('span', { text: 'All servers' })),
      h('span', { class: 'muted small', text: `${state.picked.size} of ${pickable.length} selected` }),
      h('button', {
        type: 'button', class: 'btn small', disabled: state.running || !state.picked.size,
        title: 'Install ccusage where it is missing, on every ticked server, after one confirmation',
        onClick: () => askToRun('install', asked([...state.picked])), text: 'Install ccusage on selected',
      })) : null;
    return h('section', { class: 'servers' }, bar, h('ul', { class: 'hosts' },
      state.warning ? h('li', { class: 'host', 'data-state': 'error' }, h('span', { class: 'dot' }),
        h('span', { text: state.warning })) : null,
      ...rows.map((host) => {
        const text = host.state === 'ok' ? syncText(host)
          : host.state === 'error' ? host.message : loadingText(host);
        const box = tick({
          checked: state.picked.has(host.key), disabled: state.running || Boolean(host.blocked),
          'aria-label': `Select ${host.name}`,
          title: host.blocked ? `Not selectable: ${host.blocked}` : null,
          onChange: (e) => {
            const next = new Set(state.picked);
            if (e.target.checked) next.add(host.key);
            else next.delete(host.key);
            setPicked(next);
          },
        });
        return h('li', { class: 'host', 'data-state': host.state },
          box,
          h('span', { class: state.reports.has(host.key) ? `dot ${tone(host.name)}` : 'dot', 'aria-hidden': 'true' }),
          h('span', { class: 'name', text: host.name }),
          host.also?.length ? h('span', { class: 'muted small', text: `also paired as ${host.also.join(', ')}` }) : null,
          h('span', { class: 'muted', text }),
          host.state === 'error' && host.installable ? h('button', {
            type: 'button', class: 'btn small', disabled: state.running, text: 'Install ccusage',
            onClick: () => askToRun('install', [host.key]),
          }) : null,
          host.blocked ? h('span', { class: 'badge', text: `skipped for changes: ${host.blocked}` }) : null,
          host.outdated ? h('span', { class: 'badge warn', text: host.outdated, title: `ccusage ${host.version || 'version unknown'}${state.latest ? `, latest ${state.latest.version}` : ''}` }) : null,
          host.update ? h('span', { class: 'muted small', text: host.update }) : null,
          host.note ? h('span', { class: 'badge', text: host.note }) : null,
          ...cacheLines(host),
          ...(host.skipped ?? []).map((skip) => h('span', {
            class: 'badge warn', text: `${skip.agent}: ${skip.reason}, not counted`,
          })));
      })));
  }

  // The cache says what it did and what it holds, on the host's own row.
  function cacheLines(host) {
    const cache = host.cache;
    if (!cache || host.state === 'running' || host.state === 'waiting') return [];
    return [
      h('span', { class: 'cache-line muted small', 'data-cache': cache.mode, text: cache.text }),
      cache.warn ? h('span', { class: 'cache-line badge warn', text: cache.warn }) : null,
    ];
  }

  // The status text of a host row: when its numbers were last synced, how far the cache reaches and
  // which ccusage made them.
  const syncText = (host) => (host.cache
    ? `last synced ${clock(host.cache.fetchedAt)} \u00b7 cached through ${host.cache.through} \u00b7 ccusage ${host.cache.ccusage || 'version unknown'}`
    : `loaded ${clock(host.refreshedAt)}`);

  const RESULT = { ok: 'done', skipped: 'skipped', waiting: 'waiting', running: 'running' };

  // One line per host of the latest Install or Update: done, failed with the reason, cancelled
  // (it was stopped), skipped (it was not touched, and why).
  function resultText(host, batch) {
    if (host.state === 'waiting') return 'waiting…';
    if (host.state === 'running') {
      const ran = now() - host.startedAt;
      if (host.note) return `loading usage… ${span(ran)}`;
      return `${state.cancelling ? 'cancelling' : batch.kind === 'install' ? 'installing' : 'updating'}… ${progress(ran, batch.timeoutMs)}`;
    }
    if (host.state === 'ok') return host.note || host.message || 'done';
    if (host.code === 'cancelled') return 'cancelled';
    return host.note ? `${host.note}; but loading failed: ${host.message}` : host.message;
  }

  function batchArea() {
    const batch = state.batch;
    if (!batch || !batch.hosts.length) return null;
    const label = batch.kind === 'install' ? 'Install ccusage' : 'Update ccusage';
    const count = batch.hosts.filter((host) => host.state !== 'skipped').length;
    return h('section', { class: 'card batch' },
      h('h2', { text: `${label} · ${count} host${count === 1 ? '' : 's'}${batch.running ? ' · running' : ''}` }),
      h('ul', { class: 'hosts results' }, ...batch.hosts.map((host) => {
        const word = host.state === 'error' ? (host.code === 'cancelled' ? 'cancelled' : 'failed') : RESULT[host.state];
        return h('li', { class: 'host result', 'data-state': host.code === 'cancelled' ? 'cancelled' : host.state },
          h('span', { class: 'dot', 'aria-hidden': 'true' }),
          h('span', { class: 'name', text: host.name }),
          h('span', { class: 'badge', text: word }),
          h('span', { class: 'muted msg', text: resultText(host, batch) }));
      })));
  }

  // One confirmation for the whole batch: every host it will touch with its command, and the hosts
  // it will not touch with the reason.
  function dialog() {
    if (!state.confirm) return null;
    const { title, detail, items, skipped } = state.confirm;
    return h('div', { class: 'scrim' },
      h('div', { class: 'dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
        h('h2', { class: 'dtitle', text: title }),
        h('p', { class: 'muted', text: detail }),
        ...items.map((item) => h('div', { class: 'dhost' },
          h('div', { class: 'name', text: item.name }),
          h('pre', { class: 'code', text: item.command }))),
        skipped.length ? h('div', { class: 'dskipped' },
          h('div', { class: 'label', text: `Skipped, not touched (${skipped.length})` }),
          h('ul', {}, ...skipped.map((host) => h('li', {},
            h('span', { class: 'name', text: host.name }), h('span', { class: 'muted', text: `: ${host.reason}` }))))) : null,
        h('div', { class: 'row end' },
          h('button', { type: 'button', class: 'btn', text: 'Cancel', onClick: () => { state.confirm = null; render(); } }),
          h('button', { type: 'button', class: 'btn primary', text: 'Confirm', onClick: confirmRun }))));
  }

  // Reload all history asks first: it reads everything again, which can take minutes.
  function reloadDialog() {
    if (!state.reload) return null;
    return h('div', { class: 'scrim' },
      h('div', { class: 'dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Reload all history?' },
        h('h2', { class: 'dtitle', text: 'Reload all history?' }),
        h('p', { class: 'muted', text: `Calls ccusage for the whole history on every host and rebuilds this machine\u2019s cache of each. That can be slow on a long history: each host has its own limit${state.loadLimitMs ? ` of ${span(state.loadLimitMs)}` : ''}, and a host that is not done by then keeps the cache it had.` }),
        h('ul', { class: 'plain' },
          h('li', { text: 'Use it after importing or syncing another history. A normal Refresh reads only the newest days, so an older day that was added later is not seen until you do.' }),
          h('li', { text: 'Use it after a ccusage price update. Cost is ccusage\u2019s own number for each day as it was loaded; a cached day keeps that number until it is reloaded.' }),
          h('li', { text: 'Days that ccusage can no longer find on a host (for example logs that were deleted) are dropped from the cache.' })),
        h('div', { class: 'row end' },
          h('button', { type: 'button', class: 'btn', text: 'Cancel', onClick: () => { state.reload = false; render(); } }),
          h('button', { type: 'button', class: 'btn primary', 'data-reload': '1', text: 'Reload all history', onClick: confirmReload }))));
  }

  const kib = (bytes) => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} kB`);

  // What the plugin keeps on this machine, per host, and the way to clear it. Counts only, never rows.
  function cacheArea() {
    if (!state.configOpen) return null;
    const info = state.cache;
    const hosts = info?.hosts ?? [];
    return h('section', { class: 'card cachearea' },
      h('div', { class: 'row spread' }, h('h2', { text: 'Cache' }),
        h('button', { type: 'button', class: 'btn', disabled: state.running || !hosts.length, onClick: () => clearCache('all'), text: 'Clear cache' })),
      !info ? h('p', { class: 'muted', text: 'Reading the cache\u2026' }) : null,
      info && !hosts.length ? h('p', { class: 'muted', text: 'Nothing is kept yet. The first Refresh calls ccusage for everything and keeps the result here.' }) : null,
      hosts.length ? h('ul', { class: 'hosts' }, ...hosts.map((host) => h('li', { class: 'host' },
        h('span', { class: 'name', text: host.name }),
        h('span', { class: 'muted', text: host.state === 'ok'
          ? `${kib(host.bytes)} \u00b7 ${host.days} days, ${host.sessions} sessions${host.approx ? ` (${host.approx} marked \u2265)` : ''} \u00b7 from ${host.first || '\u2014'} through ${host.through} \u00b7 last synced ${clock(host.fetchedAt)} \u00b7 last full load ${clock(host.fullAt)} \u00b7 ccusage ${host.ccusage || 'version unknown'}`
          : 'cannot be read; the next Refresh reads everything again' }),
        h('button', { type: 'button', class: 'btn small', disabled: state.running, onClick: () => clearCache(host.host), text: 'Clear' })))) : null,
      state.cacheNote ? h('p', { class: 'note', text: state.cacheNote }) : null,
      h('p', { class: 'muted small', text: `Kept in this plugin\u2019s own storage on this machine only: the figures the page shows (tokens, cost, models, agents, session ids and project folder names), no prompt or chat text. Refresh asks ccusage for the days since the last load minus ${info?.rules?.overlapDays ?? 3} days (and a day for time zones), and replaces those days. It rebuilds everything by itself when ccusage or this host\u2019s Config changes, when the cache is unreadable or from another plugin version, and after ${info?.rules?.fullMaxAgeDays ?? 30} days. At most ${info?.rules?.maxDays ?? 1830} days and ${(info?.rules?.maxSessions ?? 20000).toLocaleString('en-US')} sessions per host are kept, the newest first.` }));
  }

  function stat(label, value, title, ...extra) {
    return h('div', { class: 'card stat' }, h('div', { class: 'label', text: label }),
      h('div', { class: 'value', text: value, title }), ...extra);
  }

  // The figures of the cards: from the legend's choice when there is a chart (so a deselected
  // series is out of the totals too), else from the days of the range.
  function totals(sum, sessions, model, rangeNote) {
    const kinds = [['Input', sum.input], ['Output', sum.output], ['Cache write', sum.cacheWrite], ['Cache read', sum.cacheRead]];
    return h('section', { class: 'stats' },
      stat('Total tokens', compact(sum.total), `${full(sum.total)} tokens`,
        h('dl', { class: 'kinds' }, ...kinds.flatMap(([k, v]) => [
          h('dt', { text: k }), h('dd', { text: compact(v), title: full(v) })]))),
      stat('Cost (est.)', money(sum.cost), `$${sum.cost.toFixed(4)}, ccusage's estimate`,
        h('div', { class: 'hint', text: 'ccusage estimate, not a bill' })),
      stat('Sessions', full(sessions), rangeNote),
      stat('Top model', model ?? '—', 'most tokens in this range'));
  }

  // Models ccusage has no price for: counted in tokens, left out of cost. A note, not an error.
  function priceNote(data) {
    const n = data.unpriced.length;
    if (!n) return null;
    return h('p', { class: 'note muted', text: `No price for ${n} model${n === 1 ? '' : 's'} (${data.unpriced.join(', ')}); their tokens are counted, their cost is not.` });
  }

  const modelText = (names, unpriced) => names
    .map((name) => (unpriced.has(name) ? `${name} (no price)` : name)).join(', ') || '—';

  const modelCosts = (models, unpriced) => Object.entries(models)
    .sort((a, b) => b[1][0] - a[1][0])
    .map(([name, [tokens, cost]]) => `${name}: ${compact(tokens)} tokens, ${unpriced.has(name) ? 'no price' : money(cost)}`)
    .join('\n');

  function agentsLine(days, data) {
    const agents = [...new Set(days.flatMap((d) => d.agents))].sort();
    return h('p', { class: 'agents' },
      h('span', { class: 'muted', text: 'Includes ' }),
      ...(agents.length ? agents : ['no agents']).map((a) => h('span', { class: 'badge', text: a })),
      ...data.skipped.map((skip) => h('span', {
        class: 'badge warn', text: `${skip.agent} skipped (${skip.reason}${state.reports.size > 1 ? `, ${skip.host}` : ''})`,
      })));
  }

  function perHost(entries, today) {
    if (entries.length < 2) return null;
    const range = state.ranges[state.view];
    const rows = entries.map(({ host, report }) => {
      const days = inRange(report.days, range, today);
      const sum = sumRows(days);
      const at = [...state.reports.values()].find((r) => r.name === host)?.at;
      return h('tr', {},
        h('td', {}, h('span', { class: `swatch ${tone(host)}` }), h('span', { text: host })),
        h('td', { class: 'num', text: compact(sum.total), title: full(sum.total) }),
        h('td', { class: 'num', text: money(sum.cost) }),
        h('td', { class: 'num', text: full(sessionsInRange(report.sessions, range, today).length) }),
        h('td', { class: 'muted nowrap', text: clock(at) }));
    });
    return h('section', { class: 'card' }, h('h2', { text: 'Per host' }),
      h('table', {},
        h('thead', {}, h('tr', {}, ...['Host', 'Tokens', 'Cost', 'Sessions', 'Refreshed'].map((t, i) => h('th', { class: i && i < 4 ? 'num' : null, text: t })))),
        h('tbody', {}, ...rows)));
  }

  // A group's colour: a machine keeps its host colour everywhere; a harness or model its rank.
  function colourOf(name, series) {
    if (state.by === 'machine') return tone(name);
    if (name === OTHER) return 'so';
    const at = series.indexOf(name);
    return at < 0 || at >= TOP ? 'sr' : `s${at % SERIES}`;
  }

  function segmented(label, setting, options, title) {
    const value = state[setting === 'modelNames' ? 'names' : setting];
    return h('div', { class: 'seg-field', title: title ?? null }, h('span', { class: 'label', text: label }),
      h('div', { class: 'tabs seg', role: 'group', 'aria-label': label }, ...options.map(([id, text]) => h('button', {
        type: 'button', text, 'aria-pressed': id === value ? 'true' : 'false',
        onClick: () => { if (id !== value) setSetting({ [setting === 'names' ? 'modelNames' : setting]: id }); },
      }))));
  }

  // The names a merged model label was made from, each with its own tokens and cost (ccusage's own
  // figures per original name, never repriced).
  function variantRows(group) {
    const names = Object.entries(group.variants ?? {}).sort((a, b) => b[1][0] - a[1][0]);
    if (state.names !== 'merged' || !names.length) return [];
    return names.map(([name, [tokens, cost]]) => h('tr', { class: 'variant', 'data-variant': name },
      h('td', { class: 'tt-name', colspan: KIND_COLUMNS.length + 1, title: name }, h('span', { class: 'folded-name', text: `↳ ${name}` })),
      h('td', { class: 'num', text: compact(tokens), title: full(tokens) }),
      h('td', { class: 'num', text: money(cost), title: `$${cost.toFixed(4)}` })));
  }

  // Everything for one period: both totals, then each group's kinds, tokens and cost.
  function tooltipFor(row, series) {
    const key = state.metric === 'tokens' ? 'total' : 'cost';
    const loose = row.all.reduce((a, g) => a + Math.max(0, g.total - g.input - g.output - g.cacheWrite - g.cacheRead), 0);
    const cell = (value, title) => h('td', { class: 'num', text: compact(value), title: title ?? full(value) });
    return [
      h('div', { class: 'tt-title', text: row.label }),
      h('div', { class: 'tt-sum' },
        h('span', {}, h('span', { class: 'muted', text: 'Cost ' }), h('b', { text: money(row.cost) })),
        h('span', {}, h('span', { class: 'muted', text: 'Tokens ' }), h('b', { text: compact(row.total), title: full(row.total) }))),
      h('table', { class: 'tt' },
        h('thead', {}, h('tr', {}, h('th', { text: GROUPS.find(([id]) => id === state.by)[1] }),
          ...KIND_COLUMNS.map(([, text]) => h('th', { class: 'num', text })),
          h('th', { class: key === 'total' ? 'num on' : 'num', text: 'Tokens' }),
          h('th', { class: key === 'cost' ? 'num on' : 'num', text: 'Cost' }))),
        h('tbody', {}, ...row.all.flatMap((group) => [h('tr', { class: group.series === OTHER ? 'folded' : null },
          h('td', { class: 'tt-name', title: group.name },
            h('span', { class: `swatch ${colourOf(group.series, series)}` }), h('span', { text: group.name })),
          ...KIND_COLUMNS.map(([kind]) => cell(group[kind])),
          cell(group.total),
          h('td', { class: 'num', text: money(group.cost), title: `$${group.cost.toFixed(4)}` })),
        ...variantRows(group)]))),
      row.all.some((g) => g.series === OTHER)
        ? h('p', { class: 'tt-note', text: 'Rows in grey are folded into Other in the chart.' }) : null,
      loose > 0
        ? h('p', { class: 'tt-note', text: `Tokens include ${full(loose)} that ccusage counts in the total but in no kind (input, output or cache).` }) : null,
    ];
  }

  function chart(stack, label) {
    const key = state.metric === 'tokens' ? 'total' : 'cost';
    const format = key === 'total' ? compact : money;
    const rows = stack.rows.slice(0, CHART_MAX).reverse();
    const max = Math.max(...rows.map((r) => r[key]), 0);
    const width = 600;
    const height = 160;
    const gap = rows.length > 20 ? 2 : 4;
    const bw = rows.length ? width / rows.length : width;
    const tip = h('div', { class: 'tooltip', hidden: true, role: 'tooltip' });
    const plot = h('div', { class: 'plot' });
    const columns = rows.map((row, i) => {
      let y = height;
      const segments = row.parts.filter((p) => p[key] > 0).map((part) => {
        const bh = max > 0 ? (part[key] / max) * (height - 2) : 0;
        y -= bh;
        return s('rect', { x: i * bw + gap / 2, y, width: Math.max(1, bw - gap), height: Math.max(bh, 0.5), class: colourOf(part.name, stack.series) });
      });
      const column = s('g', { class: 'col', 'data-period': row.key }, ...segments,
        s('rect', { x: i * bw, y: 0, width: bw, height, class: 'hit' }));
      column.addEventListener('mouseenter', () => {
        tip.replaceChildren(...tooltipFor(row, stack.series).filter(Boolean));
        tip.hidden = false;
        // Centred on the bar, but never past either edge of the chart.
        const room = plot.clientWidth;
        const left = ((i + 0.5) / rows.length) * room - tip.offsetWidth / 2;
        tip.style.left = `${Math.max(0, Math.min(left, room - tip.offsetWidth))}px`;
      });
      column.addEventListener('mouseleave', () => { tip.hidden = true; });
      return column;
    });
    plot.append(s('svg', { viewBox: `0 0 ${width} ${height}`, preserveAspectRatio: 'none', class: 'bars', role: 'img', 'aria-label': label }, ...columns), tip);
    return h('div', { class: 'chart' },
      h('div', { class: 'chart-head' }, h('span', { class: 'label', text: label }), h('span', { class: 'muted', text: `max ${format(max)}` })),
      plot,
      h('div', { class: 'axis' }, h('span', { text: rows[0]?.label ?? '' }), h('span', { text: rows.at(-1)?.label ?? '' })));
  }

  function chartNotes(stack) {
    const what = state.by === 'model' ? 'models' : 'harnesses';
    return [
      stack.folded.length ? h('p', { class: 'note muted', text: `Top ${TOP} ${what} by ${state.metric}; ${stack.folded.length} more are folded into Other: ${stack.folded.join(', ')}.` }) : null,
      stack.rest ? h('p', { class: 'note muted', text: state.by === 'model'
        ? 'Not split by model: tokens ccusage counts in a day\'s total but gives no model for (it splits models by input, output and cache only). Shown as measured, not spread over models.'
        : 'Not split by harness: usage ccusage gave no agent row for. Shown as measured, not spread over harnesses.' }) : null,
    ];
  }

  function periods(days, stack, unpriced) {
    const groups = groupDays(days, state.view);
    if (!groups.length) return h('p', { class: 'empty', text: 'No usage in this range.' });
    const rows = groups.slice(0, state.limit).map((g) => {
      const names = modelsByUse(g.models);
      return h('tr', {},
        h('td', { class: 'nowrap', text: g.label }),
        h('td', { title: modelCosts(g.models, unpriced) }, h('div', { class: 'models', text: modelText(names, unpriced) }),
          h('div', { class: 'muted small', text: g.agents.join(', ') })),
        h('td', { class: 'num', text: compact(g.total), title: `${full(g.total)} tokens · input ${full(g.input)} · output ${full(g.output)} · cache write ${full(g.cacheWrite)} · cache read ${full(g.cacheRead)}` }),
        h('td', { class: 'num', text: money(g.cost), title: `$${g.cost.toFixed(4)}` }));
    });
    const metricLabel = state.metric === 'tokens' ? 'Tokens' : 'Cost (est.)';
    return h('div', { class: 'stack' },
      h('section', { class: 'card' },
        h('div', { class: 'chart-bar' },
          segmented('Show', 'metric', METRICS),
          segmented('Group by', 'by', GROUPS),
          segmented('Model names', 'names', NAMES, 'Merged folds router prefixes (cx/, openrouter/) and effort suffixes (-high, -medium, -low) into one label for display. Raw shows ccusage\'s names. Cost and tokens are the same either way.')),
        legendOf(filterContext(), stack),
        chart(stack, `${metricLabel} by ${state.by}`),
        ...chartNotes(stack)),
      h('section', { class: 'card' }, h('table', {},
        h('thead', {}, h('tr', {}, h('th', { text: 'Period' }), h('th', { text: 'Models and agents' }), h('th', { class: 'num', text: 'Tokens' }), h('th', { class: 'num', text: 'Cost' }))),
        h('tbody', {}, ...rows)),
      more(groups.length)));
  }

  function more(total) {
    if (total <= state.limit) return null;
    return h('button', { type: 'button', class: 'btn more', text: `Show more (${full(total - state.limit)} left)`, onClick: () => { state.limit += PAGE; render(); } });
  }

  function sessionsView(sessions, unpriced) {
    if (!sessions.length) return h('p', { class: 'empty', text: 'No sessions in this range.' });
    const sorted = sortSessions(sessions, state.sort.key, state.sort.desc);
    const all = state.reports.size > 1 && (state.filter === null || state.filter.length > 1);
    const cols = [['project', 'Project folder', ''], ...(all ? [['host', 'Host', '']] : []),
      ['models', 'Models', ''], ['total', 'Tokens', 'num'], ['cost', 'Cost', 'num'], ['last', 'Last active', '']];
    const head = cols.map(([key, text, cls]) => {
      const active = state.sort.key === key;
      return h('th', { class: cls || null, 'aria-sort': active ? (state.sort.desc ? 'descending' : 'ascending') : null },
        h('button', { type: 'button', class: 'sort', onClick: () => {
          state.sort = { key, desc: active ? !state.sort.desc : key !== 'project' && key !== 'models' && key !== 'host' };
          render();
        } }, h('span', { text }), h('span', { class: 'arrow', text: active ? (state.sort.desc ? '↓' : '↑') : '' })));
    });
    const rows = sorted.slice(0, state.limit).map((row) => h('tr', {},
      h('td', { class: 'project', title: row.project, text: folderName(row.project) || '—' }),
      all ? h('td', { class: 'nowrap' }, h('span', { class: `swatch ${tone(row.host)}` }), h('span', { text: row.host })) : null,
      h('td', {}, h('div', { class: 'models', text: modelText(row.models, unpriced) }),
        h('div', { class: 'muted small', text: row.agents.join(', ') })),
      h('td', { class: 'num', 'data-approx': row.approx ? '1' : null, text: `${row.approx ? '\u2265 ' : ''}${compact(row.total)}`, title: `${row.approx ? 'At least: this session ran across the start of the days the last Refresh read, so only a lower bound is kept until Reload all history. ' : ''}${full(row.total)} tokens · input ${full(row.input)} · output ${full(row.output)} · cache write ${full(row.cacheWrite)} · cache read ${full(row.cacheRead)}` }),
      h('td', { class: 'num', text: `${row.approx ? '\u2265 ' : ''}${money(row.cost)}` }),
      h('td', { class: 'nowrap muted', text: row.last ? clock(Date.parse(row.last)) : '—', title: row.last })));
    const approx = sorted.filter((row) => row.approx).length;
    return h('section', { class: 'card' }, h('table', { class: 'sessions' },
      h('thead', {}, h('tr', {}, ...head)), h('tbody', {}, ...rows)),
    approx ? h('p', { class: 'note muted', 'data-approx-note': '1', text: `\u2265 marks ${approx} session${approx === 1 ? '' : 's'} that began before the days the last Refresh read: their tokens and cost are a lower bound until you press Reload all history. The daily, weekly and monthly figures are not affected.` }) : null,
    more(sorted.length));
  }

  function empty() {
    if (state.running && state.kind === 'install') {
      return h('section', { class: 'card empty-state' },
        h('p', { text: 'Installing ccusage…' }),
        h('p', { class: 'muted', text: 'Each host is loaded once its install ends.' }));
    }
    if (state.running && state.kind === 'update') {
      return h('section', { class: 'card empty-state' }, h('p', { text: 'Updating ccusage…' }));
    }
    if (state.running) {
      return h('section', { class: 'card empty-state' },
        h('p', { text: 'Running ccusage…' }),
        h('p', { class: 'muted', text: 'The first load of a very long history can take many minutes; a Refresh after that asks only for the newest days. Each host appears as soon as it answers. You can close this panel and open it again: the load goes on.' }));
    }
    if (state.reports.size && state.filter !== null) {
      return h('section', { class: 'card empty-state' },
        h('p', { text: state.filter.length ? 'No usage loaded for the chosen hosts.' : 'No host is selected in the Hosts filter.' }),
        h('p', { class: 'muted', text: 'Open Hosts above and tick one or more, or choose All.' }));
    }
    if (state.lastLoaded) {
      return h('section', { class: 'card empty-state' },
        h('p', { text: 'No usage loaded for this choice.' }),
        h('p', { class: 'muted', text: 'The message above says why. Pick another host or press Refresh to try again.' }));
    }
    return h('section', { class: 'card empty-state' },
      h('p', { text: 'Press Refresh to run ccusage on the chosen host.' }),
      h('p', { class: 'muted', text: 'Nothing runs until you do. The first load calls ccusage for the whole history and keeps it in a cache on this machine; later Refreshes ask only for the newest days. Results are shown in this panel and are gone when it closes.' }));
  }

  // Sessions kept by the legend: a machine series is a host, a harness series an agent, a model
  // series a (merged) model label, where Other holds the folded ones.
  function sessionKept(stack) {
    const on = stack.selected;
    if (!on) return () => true;
    if (state.by === 'machine') return (row) => on.has(row.host);
    if (state.by === 'harness') return (row) => row.agents.some((agent) => on.has(agent));
    return (row) => row.models.some((name) => on.has(stack.seriesOf(name)));
  }

  function topOf(entries, days, stack, today) {
    const on = stack?.selected;
    if (!on) return topModel(days);
    if (state.by === 'machine') {
      return topModel(inRange(mergeReports(entries.filter((e) => on.has(e.host))).days, state.ranges[state.view], today));
    }
    if (state.by === 'model') {
      const by = new Map();
      for (const row of stack.rows) for (const g of row.all) if (g.name !== stack.rest) by.set(g.name, (by.get(g.name) ?? 0) + g.total);
      return [...by].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? null;
    }
    return topModel(days);
  }

  // A result from a host with an old ccusage may hold placeholder model names: say so next to it.
  function outdatedNotes(entries) {
    const shown = new Set(entries.map((e) => e.host));
    const old = [...state.hosts.values()].filter((host) => host.outdated && shown.has(host.name));
    const placeholder = entries.some((e) => e.report.placeholder);
    return h('div', { class: 'stack small-gap' },
      ...old.map((host) => h('p', { class: 'note warn-note', 'data-outdated': host.name },
        h('b', { text: `${host.name}: ` }), h('span', { text: host.outdated }),
        h('span', { class: 'muted', text: ` (ccusage ${host.version || 'version unknown'}${state.latest ? `, latest ${state.latest.version}` : ''}). Press Check for updates, then Update.` }))),
      placeholder ? h('p', { class: 'note muted', text: 'Models shown as "unknown" are ccusage placeholder names (model_placeholder_…) put in one bucket; their tokens and cost are kept.' }) : null);
  }

  function render() {
    const today = localDate(now());
    const entries = chosen();
    const body = [];
    if (!entries.length) {
      body.push(empty());
    } else {
      const range = state.ranges[state.view];
      const data = mergeReports(entries);
      const days = inRange(data.days, range, today);
      const unpriced = new Set(data.unpriced);
      let sessions = sessionsInRange(data.sessions, range, today);
      let stack = null;
      let sum = sumRows(days);
      if (state.view !== 'sessions') {
        stack = stackBy(entries, { view: state.view, range, today, by: state.by, metric: state.metric, select: state.legend[state.by] });
        sum = stack.total;
        sessions = sessions.filter(sessionKept(stack));
      }
      const note = stack?.selected ? 'sessions of the series shown'
        : range === 'all' ? 'every session ccusage found' : 'sessions active in this range';
      body.push(totals(sum, sessions.length, topOf(entries, days, stack, today), note), agentsLine(days, data),
        outdatedNotes(entries), priceNote(data), perHost(entries, today));
      body.push(state.view === 'sessions' ? sessionsView(sessions, unpriced) : periods(days, stack, unpriced));
    }
    const config = configArea({
      state, ask, render, nameOf, targets, asked, askToRun, saveConfig, versionOf,
      resetAll: () => resetAll(configContext()), paintPreview: () => state.draft.previewNode && paintPreview(configContext(), state.draft.previewNode),
    });
    root.replaceChildren(header(), controls(), state.cacheNote && !state.configOpen ? h('p', { class: 'note', text: state.cacheNote }) : '', updatesPanel(updatesContext()) ?? '', config ?? '', cacheArea() ?? '', hostList() ?? '', batchArea() ?? '', ...body.filter(Boolean),
      h('footer', { class: 'muted small', text: 'Cost is ccusage\'s estimate from its cached price list, not a bill. Tokens and cost are exactly what ccusage reports, as they were when each day was loaded: a later price update reaches an older day after Reload all history.' }),
      dialog() ?? '', reloadDialog() ?? '', consentDialog({ state, saveConsent, closeConsent }) ?? '');
  }

  const configContext = () => ({
    state, ask, render, nameOf,
    paintPreview: () => state.draft.previewNode && paintPreview(configContext(), state.draft.previewNode),
  });
  const updatesContext = () => ({ state, now, nameOf, check, askToRun, setPicked, openConsent, setSetting });

  // A click anywhere else, or Escape, closes the open Hosts or Range menu.
  const closeMenus = () => {
    if (!state.menu.hosts && !state.menu.range && !state.menu.split) return;
    state.menu = { hosts: false, range: false, split: false, search: '', draft: null };
    render();
  };
  root.ownerDocument.addEventListener('click', (e) => {
    const path = e.composedPath();
    if (!path.some((node) => node.classList?.contains('hostfilter') || node.classList?.contains('rangepick') || node.classList?.contains('split'))) closeMenus();
  });
  root.ownerDocument.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenus(); });

  render();
  ask('settings.get', {}).then((settings) => {
    takeSettings(settings);
    render();
    // A load that was started before this panel opened: show it, and offer no second one.
    if (settings?.running && !state.running) {
      state.running = true;
      render();
      poll();
    }
  }, () => {});
  return { render, refresh, state };
}
