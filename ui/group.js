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

// One row per period with each host's share, for stacked charts. entries: [{ host, report }];
// hosts keep their order, so a host keeps its colour.
export function stackByHost(entries, view, range, today) {
  const periods = new Map();
  entries.forEach(({ host, report }, index) => {
    for (const group of groupDays(inRange(report.days, range, today), view)) {
      let row = periods.get(group.key);
      if (!row) {
        row = { key: group.key, label: group.label, total: 0, cost: 0, parts: [] };
        periods.set(group.key, row);
      }
      row.parts.push({ host, index, total: group.total, cost: group.cost });
      row.total += group.total;
      row.cost += group.cost;
    }
  });
  const rows = [...periods.values()].sort((a, b) => b.key.localeCompare(a.key));
  if (view !== 'daily' || rows.length < 2) return rows;
  return fillDays(rows).map((row) => ({ parts: [], ...row }));
}
