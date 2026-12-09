// Pure data shaping for the page: ranges, grouping by week or month, merging hosts and totals.
// Dates are ccusage's local calendar days (YYYY-MM-DD), so all math here is on calendar dates.

const KINDS = ['input', 'output', 'cacheWrite', 'cacheRead', 'total', 'cost'];

export const zero = () => ({ input: 0, output: 0, cacheWrite: 0, cacheRead: 0, total: 0, cost: 0 });

function addInto(sum, row) {
  for (const kind of KINDS) sum[kind] += row[kind] ?? 0;
  return sum;
}

const toDay = (date) => Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10));
const fromDay = (ms) => new Date(ms).toISOString().slice(0, 10);

// Weeks start on Monday.
export function weekOf(date) {
  const ms = toDay(date);
  const weekday = (new Date(ms).getUTCDay() + 6) % 7;
  return fromDay(ms - weekday * 86_400_000);
}

export const monthOf = (date) => date.slice(0, 7);

function periodOf(date, view) {
  if (view === 'weekly') return weekOf(date);
  if (view === 'monthly') return monthOf(date);
  return date;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function periodLabel(key, view) {
  const month = MONTHS[+key.slice(5, 7) - 1];
  if (view === 'monthly') return `${month} ${key.slice(0, 4)}`;
  const day = `${+key.slice(8, 10)} ${month} ${key.slice(0, 4)}`;
  return view === 'weekly' ? `Week of ${day}` : day;
}

// The first day a range keeps, or null for all time. today is YYYY-MM-DD.
function rangeStart(range, today) {
  const days = { '7d': 7, '30d': 30, '90d': 90, '365d': 365 }[range];
  return days ? fromDay(toDay(today) - (days - 1) * 86_400_000) : null;
}

export function inRange(days, range, today) {
  const start = rangeStart(range, today);
  return start ? days.filter((d) => d.date >= start) : days;
}

export function groupDays(days, view) {
  const groups = new Map();
  for (const day of days) {
    const key = periodOf(day.date, view);
    let group = groups.get(key);
    if (!group) {
      group = { key, label: periodLabel(key, view), ...zero(), models: {}, agents: new Set() };
      groups.set(key, group);
    }
    addInto(group, day);
    for (const [name, [tokens, cost]] of Object.entries(day.models ?? {})) {
      const [t, c] = group.models[name] ?? [0, 0];
      group.models[name] = [t + tokens, c + cost];
    }
    for (const agent of day.agents ?? []) group.agents.add(agent);
  }
  return [...groups.values()]
    .map((g) => ({ ...g, agents: [...g.agents].sort() }))
    .sort((a, b) => b.key.localeCompare(a.key));
}

// Daily groups with the days that had no usage added as zeros, so a chart's spacing is time.
function fillDays(groups) {
  if (groups.length < 2) return groups;
  const by = new Map(groups.map((g) => [g.key, g]));
  const out = [];
  for (let ms = toDay(groups[0].key); ms >= toDay(groups.at(-1).key); ms -= 86_400_000) {
    const key = fromDay(ms);
    out.push(by.get(key) ?? { key, label: periodLabel(key, 'daily'), ...zero(), models: {}, agents: [] });
  }
  return out;
}

export function sumRows(rows) {
  return rows.reduce((sum, row) => addInto(sum, row), zero());
}

export function topModel(rows) {
  const by = {};
  for (const row of rows) {
    for (const [name, [tokens]] of Object.entries(row.models ?? {})) by[name] = (by[name] ?? 0) + tokens;
  }
  const best = Object.entries(by).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
  return best && best[1] > 0 ? best[0] : null;
}

export const modelsByUse = (models) => Object.entries(models ?? {})
  .sort((a, b) => b[1][0] - a[1][0] || a[0].localeCompare(b[0]))
  .map(([name]) => name);

// One report from several hosts' reports: days added up by date, sessions tagged with their host.
export function mergeReports(entries) {
  const byDate = new Map();
  const sessions = [];
  const unpriced = new Set();
  const skipped = [];
  let sessionCount = 0;
  for (const { host, report } of entries) {
    for (const day of report.days) {
      let into = byDate.get(day.date);
      if (!into) {
        into = { date: day.date, ...zero(), models: {}, agents: [] };
        byDate.set(day.date, into);
      }
      addInto(into, day);
      for (const [name, [tokens, cost]] of Object.entries(day.models ?? {})) {
        const [t, c] = into.models[name] ?? [0, 0];
        into.models[name] = [t + tokens, c + cost];
      }
      into.agents = [...new Set([...into.agents, ...day.agents])].sort();
    }
    for (const session of report.sessions) sessions.push({ ...session, host });
    for (const name of report.unpriced ?? []) unpriced.add(name);
    for (const skip of report.skipped ?? []) skipped.push({ ...skip, host });
    sessionCount += report.sessionCount ?? report.sessions.length;
  }
  return {
    days: [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)),
    sessions: sessions.sort((a, b) => b.last.localeCompare(a.last)),
    sessionCount,
    unpriced: [...unpriced].sort(),
    skipped,
  };
}

export function sessionsInRange(sessions, range, today) {
  const start = rangeStart(range, today);
  return start ? sessions.filter((s) => s.last.slice(0, 10) >= start) : sessions;
}

const SORTERS = {
  project: (s) => s.project.toLowerCase(),
  models: (s) => s.models.join(', ').toLowerCase(),
  total: (s) => s.total,
  cost: (s) => s.cost,
  last: (s) => s.last,
  host: (s) => (s.host ?? '').toLowerCase(),
};

export function sortSessions(sessions, key, descending) {
  const pick = SORTERS[key] ?? SORTERS.last;
  const sign = descending ? -1 : 1;
  return [...sessions].sort((a, b) => {
    const x = pick(a);
    const y = pick(b);
    return (x < y ? -1 : x > y ? 1 : 0) * sign;
  });
}

// The last folder of a project path, for a narrow column; the full path goes in the title.
export const folderName = (path) => String(path ?? '').split(/[\\/]/).filter(Boolean).pop() ?? '';

export const TOP = 6;
export const OTHER = 'Other';
const REST = Object.freeze({ harness: 'not split by harness', model: 'not split by model' });

const fromSplit = ([input, output, cacheWrite, cacheRead, total, cost]) => ({
  input, output, cacheWrite, cacheRead, total, cost,
});

// One day's figures for a grouping, as [name, figures]. Harness and model figures are ccusage's own
// per-agent and per-model rows. Whatever the day holds beyond them (a model's tokens are only its
// four kinds, while a day's total can hold tokens that are in no kind) is kept as its own part, so
// the parts always add up to the day and nothing is spread over groups by guess.
export function dayParts(day, by, host) {
  if (by === 'machine') return [[host, addInto(zero(), day)]];
  const parts = Object.entries((by === 'harness' ? day.byAgent : day.byModel) ?? {})
    .map(([name, values]) => [name, fromSplit(values)]);
  const rest = zero();
  for (const kind of KINDS) {
    rest[kind] = Math.max(0, (day[kind] ?? 0) - parts.reduce((a, [, p]) => a + p[kind], 0));
  }
  if (rest.total > 0 || rest.cost > 1e-9) parts.push([REST[by], rest]);
  return parts;
}

function slot(map, name) {
  let figures = map.get(name);
  if (!figures) {
    figures = zero();
    map.set(name, figures);
  }
  return figures;
}

// One row per period for the stacked chart. by: machine | harness | model; metric: cost | tokens.
// Groups are ranked by the metric over the whole range; past the top six, harnesses and models
// are folded into Other. Each row keeps every group's own figures for the tooltip.
export function stackBy(entries, { view, range, today, by, metric }) {
  const key = metric === 'tokens' ? 'total' : 'cost';
  const periods = new Map();
  const totals = new Map();
  for (const { host, report } of entries) {
    for (const day of inRange(report.days, range, today)) {
      const period = periodOf(day.date, view);
      let row = periods.get(period);
      if (!row) {
        row = { key: period, label: periodLabel(period, view), ...zero(), groups: new Map() };
        periods.set(period, row);
      }
      addInto(row, day);
      for (const [name, figures] of dayParts(day, by, host)) {
        addInto(slot(row.groups, name), figures);
        addInto(slot(totals, name), figures);
      }
    }
  }
  const rest = REST[by];
  const ranked = [...totals].filter(([name]) => name !== rest)
    .sort((a, b) => b[1][key] - a[1][key] || a[0].localeCompare(b[0]))
    .map(([name]) => name);
  const fold = by !== 'machine' && ranked.length > TOP;
  const folded = new Set(fold ? ranked.slice(TOP) : []);
  const series = [...(fold ? ranked.slice(0, TOP) : ranked), ...(fold ? [OTHER] : []), ...(totals.has(rest) ? [rest] : [])];
  const seriesOf = (name) => (folded.has(name) ? OTHER : name);
  const shaped = [...periods.values()].map(({ groups, ...row }) => {
    const sums = new Map();
    for (const [name, figures] of groups) addInto(slot(sums, seriesOf(name)), figures);
    return {
      ...row,
      parts: series.filter((name) => sums.has(name)).map((name) => ({ name, ...sums.get(name) }))
        .filter((part) => part.total > 0 || part.cost > 0),
      all: [...groups].map(([name, figures]) => ({ name, series: seriesOf(name), ...figures }))
        .sort((a, b) => b[key] - a[key] || a.name.localeCompare(b.name)),
    };
  }).sort((a, b) => b.key.localeCompare(a.key));
  const rows = view === 'daily' && shaped.length > 1
    ? fillDays(shaped).map((row) => ({ parts: [], all: [], ...row }))
    : shaped;
  return { rows, series, folded: [...folded], rest: totals.has(rest) ? rest : null };
}
