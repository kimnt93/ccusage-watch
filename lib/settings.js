// The view settings kept in the plugin's own storage (storage:own), apart from per-host Config and
// the consent: Offline, Show, Group by, "Keep ccusage latest", which legend series are chosen, the
// range of each view and the host filter. A stored value read back is cleaned to the default if it
// is anything unexpected; a value the page sends is refused with invalid_params instead.
import { KEEP_LATEST } from './config.js';
import { HOST_KEY } from './hosts.js';

// modelNames: Merged folds router prefixes and effort suffixes into one label (ui/models.js); Raw shows
// ccusage's names as they are.
export const CHOICES = Object.freeze({ metric: ['cost', 'tokens'], by: ['machine', 'harness', 'model'], modelNames: ['merged', 'raw'] });
export const GROUPS = Object.freeze(['machine', 'harness', 'model']);
export const VIEWS = Object.freeze(['daily', 'weekly', 'monthly', 'sessions']);
export const PRESETS = Object.freeze(['7d', '30d', '90d', '120d', '1y', 'all']);
// Daily: last 30 days, Weekly: last 120 days, Monthly: everything. Sessions keeps its All-time default.
export const DEFAULT_RANGES = Object.freeze({ daily: '30d', weekly: '120d', monthly: 'all', sessions: 'all' });
export const SETTING_NAMES = Object.freeze(['offline', 'keepLatest', 'metric', 'by', 'modelNames', 'legend', 'ranges', 'hosts']);

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_NAMES = 100;
const MAX_NAME = 300;

export const realDay = (text) => typeof text === 'string' && DAY.test(text)
  && Number.isFinite(Date.parse(`${text}T00:00:00Z`))
  && new Date(`${text}T00:00:00Z`).toISOString().slice(0, 10) === text;

// A preset, or { from, to } of two real calendar days with from <= to; otherwise null.
export function cleanRange(value) {
  if (PRESETS.includes(value)) return value;
  if (value && typeof value === 'object' && realDay(value.from) && realDay(value.to) && value.from <= value.to) {
    return { from: value.from, to: value.to };
  }
  return null;
}

// null (everything chosen) or a list of series names.
function cleanNames(value) {
  if (!Array.isArray(value)) return null;
  const names = value.filter((name) => typeof name === 'string' && name && name.length <= MAX_NAME);
  return [...new Set(names)].slice(0, MAX_NAMES);
}

// null (every host) or the chosen host keys, which may be none.
function cleanHosts(value) {
  if (!Array.isArray(value)) return null;
  return [...new Set(value.filter((key) => typeof key === 'string' && HOST_KEY.test(key)))].slice(0, 100);
}

export function cleanSettings(raw) {
  const value = raw && typeof raw === 'object' ? raw : {};
  const pick = (name) => (CHOICES[name].includes(value[name]) ? value[name] : CHOICES[name][0]);
  const legend = Object.fromEntries(GROUPS.map((by) => [by, cleanNames(value.legend?.[by])]));
  const ranges = Object.fromEntries(VIEWS.map((view) => [view, cleanRange(value.ranges?.[view]) ?? DEFAULT_RANGES[view]]));
  return {
    offline: value.offline === true,
    keepLatest: typeof value.keepLatest === 'boolean' ? value.keepLatest : KEEP_LATEST.on,
    metric: pick('metric'),
    by: pick('by'),
    modelNames: pick('modelNames'),
    legend,
    ranges,
    hosts: cleanHosts(value.hosts),
  };
}

const bad = (text) => Object.assign(new Error(text), { code: 'invalid_params' });

// Checks what the page sends and returns it in the shape cleanSettings keeps.
export function checkChange(change) {
  const out = {};
  for (const [name, value] of Object.entries(change)) {
    if (name === 'offline' || name === 'keepLatest') {
      if (typeof value !== 'boolean') throw bad(`${name} must be true or false`);
      out[name] = value;
    } else if (Object.hasOwn(CHOICES, name)) {
      if (!CHOICES[name].includes(value)) throw bad(`${name} must be one of ${CHOICES[name].join(', ')}`);
      out[name] = value;
    } else if (name === 'legend') {
      if (!value || typeof value !== 'object') throw bad('legend must be an object');
      out.legend = {};
      for (const [by, names] of Object.entries(value)) {
        if (!GROUPS.includes(by)) throw bad('legend: unknown group');
        if (names !== null && !(Array.isArray(names) && names.length <= MAX_NAMES && names.every((n) => typeof n === 'string' && n.length <= MAX_NAME))) {
          throw bad('legend: a list of series names, or null for all');
        }
        out.legend[by] = names;
      }
    } else if (name === 'ranges') {
      if (!value || typeof value !== 'object') throw bad('ranges must be an object');
      out.ranges = {};
      for (const [view, range] of Object.entries(value)) {
        if (!VIEWS.includes(view)) throw bad('ranges: unknown view');
        if (!cleanRange(range)) throw bad('ranges: a preset, or a from and to date with from on or before to');
        out.ranges[view] = cleanRange(range);
      }
    } else if (name === 'hosts') {
      if (value !== null && !(Array.isArray(value) && value.length <= 100 && value.every((key) => typeof key === 'string' && HOST_KEY.test(key)))) {
        throw bad('hosts: a list of host keys, or null for all');
      }
      out.hosts = value;
    } else {
      throw bad('unknown setting');
    }
  }
  return out;
}

// What a change does to the settings: legend and ranges merge per key, the rest replace.
export const apply = (current, change) => ({
  ...current,
  ...change,
  legend: { ...current.legend, ...change.legend },
  ranges: { ...current.ranges, ...change.ranges },
});
