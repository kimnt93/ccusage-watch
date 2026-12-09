// The dashboard. It asks the worker for nothing until Refresh is pressed, and keeps what it gets in
// this page's memory only.
import { ago, clock, compact, full, h, localDate, money, s } from './dom.js';
import {
  fillDays, folderName, groupDays, inRange, mergeReports, modelsByUse, sessionsInRange, sortSessions,
  sumRows, topModel,
} from './group.js';

const VIEWS = [['daily', 'Daily'], ['weekly', 'Weekly'], ['monthly', 'Monthly'], ['sessions', 'Sessions']];
const RANGES = [['7d', 'Last 7 days'], ['30d', 'Last 30 days'], ['90d', 'Last 90 days'],
  ['365d', 'Last 12 months'], ['all', 'All time']];
const CHART_MAX = 31;
const PAGE = 100;

const ICON_REFRESH = 'M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8 M3 3v5h5 M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16 M16 16h5v5';

export function createApp({ ask, root = document.getElementById('app'), now = () => Date.now() }) {
  const state = {
    host: 'all',
    view: 'daily',
    range: 'all',
    sort: { key: 'last', desc: true },
    limit: PAGE,
    known: [],
    hosts: new Map(),
    reports: new Map(),
    job: null,
    running: false,
    lastLoaded: null,
    warning: '',
    failed: false,
  };
  let timer = null;

  const icon = (path, cls) => s('svg', { viewBox: '0 0 24 24', class: cls, 'aria-hidden': 'true' },
    s('path', { d: path }));

  async function takeReport(job, host) {
    let text = '';
    for (let part = 0, parts = 1; part < parts; part += 1) {
      const answer = await ask('take', { job, host: host.id, part });
      if (!answer) return null;
      parts = answer.parts;
      text += answer.text;
    }
    return JSON.parse(text);
  }

  async function absorb(status) {
    if (!status?.job) return;
    state.job = status.job;
    state.running = status.running;
    state.warning = status.warning ?? '';
    if (status.known?.length) state.known = status.known;
    for (const host of status.hosts ?? []) {
      const seen = state.hosts.get(host.id);
      const fresh = !seen || seen.job !== status.job || seen.state !== host.state;
      state.hosts.set(host.id, { ...host, job: status.job });
      if (fresh && host.state === 'ok' && host.parts > 0) {
        try {
          const report = await takeReport(status.job, host);
          if (report) state.reports.set(host.id, { name: host.name, report, at: host.refreshedAt });
        } catch {
          state.hosts.set(host.id, { ...host, job: status.job, state: 'error', message: `${host.name}: the result could not be read` });
        }
      }
      if (host.state === 'error') state.reports.delete(host.id);
    }
    if (!status.running) {
      state.lastLoaded = status.finishedAt;
      const hosts = status.hosts ?? [];
      state.failed = Boolean(status.warning) || (hosts.length > 0 && hosts.every((x) => x.state === 'error'));
    }
  }

  async function poll() {
    timer = null;
    try {
      await absorb(await ask('status', {}));
    } catch {
      state.running = false;
      state.failed = true;
      state.warning = 'the plugin worker did not answer';
    }
    render();
    if (state.running) timer = setTimeout(poll, 1_000);
  }

  async function refresh() {
    if (state.running) return;
    state.running = true;
    state.failed = false;
    render();
    try {
      await absorb(await ask('refresh', { host: state.host }));
    } catch {
      state.running = false;
      state.failed = true;
      state.warning = 'the plugin worker did not answer';
    }
    render();
    if (state.running && !timer) timer = setTimeout(poll, 1_000);
  }

  function chosen() {
    const ids = state.host === 'all' ? [...state.reports.keys()] : [state.host];
    const entries = ids.filter((id) => state.reports.has(id))
      .map((id) => ({ host: state.reports.get(id).name, report: state.reports.get(id).report }));
    return entries.length ? mergeReports(entries) : null;
  }

  // ---- pieces ----

  function header() {
    const failed = state.failed && !state.running;
    const button = h('button', {
      type: 'button', class: failed ? 'btn failed' : 'btn primary', onClick: refresh, disabled: state.running,
      'aria-busy': state.running ? 'true' : null,
    }, icon(ICON_REFRESH, state.running ? 'ico spin' : 'ico'),
    h('span', { text: state.running ? 'Refreshing' : failed ? 'Retry' : 'Refresh' }));
    const loaded = state.running ? 'refreshing…'
      : failed ? 'refresh failed, see below'
        : state.lastLoaded ? `loaded ${ago(state.lastLoaded, now())}` : 'not loaded yet';
    return h('header', { class: 'top' },
      h('div', { class: 'title' }, h('h1', { text: 'ccusage-watch' }),
        h('span', { class: failed ? 'error' : 'muted', text: loaded, title: state.lastLoaded ? clock(state.lastLoaded) : null })),
      button);
  }

  function select(label, value, options, onChange) {
    return h('label', { class: 'field' }, h('span', { class: 'label', text: label }),
      h('select', { onChange: (e) => onChange(e.target.value) },
        ...options.map(([v, text]) => h('option', { value: v, text, selected: v === value }))));
  }

  function controls() {
    const hostOptions = [['all', 'All hosts'], ...state.known.map((host) => [host.id, host.name])];
    if (state.host !== 'all' && !state.known.some((x) => x.id === state.host)) state.host = 'all';
    const tabs = h('div', { class: 'tabs', role: 'tablist' }, ...VIEWS.map(([id, text]) => h('button', {
      type: 'button', role: 'tab', 'aria-selected': state.view === id ? 'true' : 'false',
      text, onClick: () => { state.view = id; state.limit = PAGE; render(); },
    })));
    return h('div', { class: 'controls' },
      select('Host', state.host, hostOptions, (v) => { state.host = v; render(); }),
      select('Range', state.range, RANGES, (v) => { state.range = v; state.limit = PAGE; render(); }),
      tabs);
  }

  function hostList() {
    const rows = [...state.hosts.values()]
      .filter((host) => state.host === 'all' || host.id === state.host);
    if (!rows.length && !state.warning) return null;
    return h('ul', { class: 'hosts' },
      state.warning ? h('li', { class: 'host', 'data-state': 'error' }, h('span', { class: 'dot' }),
        h('span', { text: state.warning })) : null,
      ...rows.map((host) => {
        const text = host.state === 'ok' ? `loaded ${clock(host.refreshedAt)}`
          : host.state === 'error' ? host.message
            : 'refreshing…';
        return h('li', { class: 'host', 'data-state': host.state },
          h('span', { class: 'dot', 'aria-hidden': 'true' }),
          h('span', { class: 'name', text: host.name }),
          h('span', { class: 'muted', text }),
          ...(host.skipped ?? []).map((skip) => h('span', {
            class: 'badge warn', text: `${skip.agent}: ${skip.reason}, not counted`,
          })));
      }));
  }

  function stat(label, value, title, ...extra) {
    return h('div', { class: 'card stat' }, h('div', { class: 'label', text: label }),
      h('div', { class: 'value', text: value, title }), ...extra);
  }

  function totals(days, sessions, data) {
    const sum = sumRows(days);
    const kinds = [['Input', sum.input], ['Output', sum.output], ['Cache write', sum.cacheWrite], ['Cache read', sum.cacheRead]];
    const model = topModel(days);
    return h('section', { class: 'stats' },
      stat('Total tokens', compact(sum.total), `${full(sum.total)} tokens`,
        h('dl', { class: 'kinds' }, ...kinds.flatMap(([k, v]) => [
          h('dt', { text: k }), h('dd', { text: compact(v), title: full(v) })]))),
      stat('Cost (est.)', money(sum.cost), `$${sum.cost.toFixed(4)}, ccusage's estimate`,
        h('div', { class: 'hint', text: 'ccusage estimate, not a bill' })),
      stat('Sessions', full(sessions.length), state.range === 'all' ? 'every session ccusage found' : 'sessions active in this range'),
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
        class: 'badge warn', text: `${skip.agent} skipped (${skip.reason}${state.host === 'all' ? `, ${skip.host}` : ''})`,
      })));
  }

  function perHost(today) {
    if (state.host !== 'all' || state.reports.size < 1) return null;
    const rows = [...state.reports.entries()].map(([id, { name, report, at }]) => {
      const days = inRange(report.days, state.range, today);
      const sum = sumRows(days);
      return h('tr', {},
        h('td', { text: name }),
        h('td', { class: 'num', text: compact(sum.total), title: full(sum.total) }),
        h('td', { class: 'num', text: money(sum.cost) }),
        h('td', { class: 'num', text: full(sessionsInRange(report.sessions, state.range, today).length) }),
        h('td', { class: 'muted nowrap wide', text: clock(at), 'data-host': id }));
    });
    return h('section', { class: 'card' }, h('h2', { text: 'Per host' }),
      h('div', { class: 'scroll' }, h('table', {},
        h('thead', {}, h('tr', {}, ...['Host', 'Tokens', 'Cost', 'Sessions', 'Refreshed'].map((t, i) => h('th', { class: ['', 'num', 'num', 'num', 'wide'][i] || null, text: t })))),
        h('tbody', {}, ...rows))));
  }

  function bars(groups, key, format, label) {
    const series = groups.slice(0, CHART_MAX).reverse();
    const max = Math.max(...series.map((g) => g[key]), 0);
    const width = 600;
    const height = 72;
    const gap = series.length > 20 ? 1 : 2;
    const bw = series.length ? width / series.length : width;
    const svg = s('svg', { viewBox: `0 0 ${width} ${height}`, preserveAspectRatio: 'none', class: 'bars', role: 'img', 'aria-label': label },
      ...series.map((g, i) => {
        const bh = max > 0 ? Math.max(g[key] > 0 ? 1 : 0, (g[key] / max) * (height - 2)) : 0;
        return s('rect', { x: i * bw + gap / 2, y: height - bh, width: Math.max(1, bw - gap), height: bh, rx: 1.5 },
          s('title', { text: `${g.label}: ${format(g[key])}` }));
      }));
    return h('div', { class: 'chart' },
      h('div', { class: 'chart-head' }, h('span', { class: 'label', text: label }), h('span', { class: 'muted', text: `max ${format(max)}` })),
      svg,
      h('div', { class: 'axis' }, h('span', { text: series[0]?.label ?? '' }), h('span', { text: series.at(-1)?.label ?? '' })));
  }

  function periods(days, unpriced) {
    const groups = groupDays(days, state.view);
    if (!groups.length) return h('p', { class: 'empty', text: 'No usage in this range.' });
    const chartGroups = state.view === 'daily' ? fillDays(groups) : groups;
    const shown = groups.slice(0, state.limit);
    const rows = shown.map((g) => {
      const names = modelsByUse(g.models);
      return h('tr', {},
        h('td', { class: 'nowrap', text: g.label }),
        h('td', { title: modelCosts(g.models, unpriced) }, h('div', { class: 'models', text: modelText(names, unpriced) }),
          h('div', { class: 'muted small', text: g.agents.join(', ') })),
        h('td', { class: 'num', text: compact(g.total), title: `${full(g.total)} tokens · input ${full(g.input)} · output ${full(g.output)} · cache write ${full(g.cacheWrite)} · cache read ${full(g.cacheRead)}` }),
        h('td', { class: 'num', text: money(g.cost), title: `$${g.cost.toFixed(4)}` }));
    });
    return h('div', { class: 'stack' },
      h('section', { class: 'card charts' },
        bars(chartGroups, 'total', compact, 'Tokens'),
        bars(chartGroups, 'cost', money, 'Cost (est.)')),
      h('section', { class: 'card' }, h('div', { class: 'scroll' }, h('table', {},
        h('thead', {}, h('tr', {}, h('th', { text: 'Period' }), h('th', { text: 'Models and agents' }), h('th', { class: 'num', text: 'Tokens' }), h('th', { class: 'num', text: 'Cost' }))),
        h('tbody', {}, ...rows))),
      more(groups.length)));
  }

  function more(total) {
    if (total <= state.limit) return null;
    return h('button', { type: 'button', class: 'btn more', text: `Show more (${full(total - state.limit)} left)`, onClick: () => { state.limit += PAGE; render(); } });
  }

  function sessionsView(sessions, unpriced) {
    if (!sessions.length) return h('p', { class: 'empty', text: 'No sessions in this range.' });
    const sorted = sortSessions(sessions, state.sort.key, state.sort.desc);
    const all = state.host === 'all' && state.reports.size > 1;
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
      all ? h('td', { class: 'nowrap', text: row.host }) : null,
      h('td', {}, h('div', { class: 'models', text: modelText(row.models, unpriced) }),
        h('div', { class: 'muted small', text: row.agents.join(', ') })),
      h('td', { class: 'num', text: compact(row.total), title: `${full(row.total)} tokens · input ${full(row.input)} · output ${full(row.output)} · cache write ${full(row.cacheWrite)} · cache read ${full(row.cacheRead)}` }),
      h('td', { class: 'num', text: money(row.cost) }),
      h('td', { class: 'nowrap muted', text: row.last ? clock(Date.parse(row.last)) : '—', title: row.last })));
    return h('section', { class: 'card' }, h('div', { class: 'scroll' }, h('table', { class: 'sessions' },
      h('thead', {}, h('tr', {}, ...head)), h('tbody', {}, ...rows))), more(sorted.length));
  }

  function empty() {
    if (state.running) {
      return h('section', { class: 'card empty-state' },
        h('p', { text: 'Running ccusage…' }),
        h('p', { class: 'muted', text: 'A long history can take a few minutes. Each host appears as soon as it answers.' }));
    }
    if (state.lastLoaded) {
      return h('section', { class: 'card empty-state' },
        h('p', { text: 'No usage loaded for this choice.' }),
        h('p', { class: 'muted', text: 'The message above says why. Pick another host or press Refresh to try again.' }));
    }
    return h('section', { class: 'card empty-state' },
      h('p', { text: 'Press Refresh to run ccusage on the chosen host.' }),
      h('p', { class: 'muted', text: 'Nothing runs until you do. Results stay in this panel only and are gone when it closes.' }));
  }

  function render() {
    const today = localDate(now());
    const data = chosen();
    const body = [];
    if (!data) {
      body.push(empty());
    } else {
      const days = inRange(data.days, state.range, today);
      const sessions = sessionsInRange(data.sessions, state.range, today);
      const unpriced = new Set(data.unpriced);
      body.push(totals(days, sessions, data), agentsLine(days, data), priceNote(data), perHost(today));
      body.push(state.view === 'sessions' ? sessionsView(sessions, unpriced) : periods(days, unpriced));
    }
    root.replaceChildren(header(), controls(), hostList() ?? '', ...body.filter(Boolean),
      h('footer', { class: 'muted small', text: 'Cost is ccusage\'s estimate from its cached price list, not a bill. Tokens and cost are exactly what ccusage reports.' }));
  }

  render();
  return { render, refresh, state };
}
