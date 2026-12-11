// The legend choice, the range and the host filter, as the numbers behind the page: a deselected
// series is out of the rows, the tooltip and the totals but keeps its place and its colour; ranges
// have defaults per view and a validated custom from-to; the settings keep all of it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_RANGES, OTHER, checkRange, inRange, mergeReports, rangeBounds, rangeText, stackBy, sumRows } from '../ui/group.js';
import { cleanRange, cleanSettings, checkChange, apply } from '../lib/settings.js';
import { demoState } from '../scripts/demo.js';

const demo = demoState();
const entries = Object.entries(demo.reports).map(([host, report]) => ({ host: demo.hosts.find((h) => h.key === host).name, report }));
const today = new Date(demo.now).toISOString().slice(0, 10);
const base = { view: 'daily', range: 'all', today, metric: 'cost' };
const cents = (n) => Math.round(n * 100);

test('a legend choice filters the rows, the tooltip groups and the totals, for every Group by', () => {
  for (const by of ['machine', 'harness', 'model']) {
    const all = stackBy(entries, { ...base, by });
    assert.equal(all.selected, null);
    const pick = all.series.slice(0, 3);
    const some = stackBy(entries, { ...base, by, select: pick });
    assert.deepEqual(some.series, all.series, `${by}: a deselected series keeps its place, so it keeps its colour`);
    assert.deepEqual([...some.selected].sort(), [...pick].sort());
    for (const row of some.rows) {
      assert.ok(row.parts.every((p) => pick.includes(p.name)), 'only chosen series in the bars');
      assert.ok(row.all.every((g) => pick.includes(g.series)), 'only chosen groups in the tooltip');
      assert.equal(cents(row.cost), cents(row.parts.reduce((a, p) => a + p.cost, 0)), 'the row total is the chosen parts');
      assert.equal(row.total, row.parts.reduce((a, p) => a + p.total, 0));
    }
    const sum = some.rows.reduce((a, row) => a + row.cost, 0);
    assert.equal(cents(some.total.cost), cents(sum), 'the totals cards come from the chosen series');
    assert.ok(some.total.cost < all.total.cost);
    // The rest of the series are exactly what is left when the chosen ones are taken out.
    const others = stackBy(entries, { ...base, by, select: all.series.filter((n) => !pick.includes(n)) });
    assert.equal(cents(some.total.cost + others.total.cost), cents(all.total.cost), `${by}: the two halves add up to everything`);
    assert.equal(some.total.total + others.total.total, all.total.total);
  }
});

test('none is none, a stale choice means all, and Other can be chosen like any series', () => {
  const none = stackBy(entries, { ...base, by: 'model', select: [] });
  assert.equal(none.total.total, 0);
  assert.ok(none.rows.every((r) => r.parts.length === 0));
  assert.ok(none.series.length > 1, 'the legend still lists them, so they can be switched on again');
  const stale = stackBy(entries, { ...base, by: 'model', select: ['a-model-that-left'] });
  assert.equal(stale.selected, null);
  const all = stackBy(entries, { ...base, by: 'model', metric: 'tokens' });
  assert.ok(all.series.includes(OTHER), 'more than six models fold into Other');
  const only = stackBy(entries, { ...base, by: 'model', metric: 'tokens', select: [OTHER] });
  assert.deepEqual([...only.selected], [OTHER]);
  const folded = all.folded;
  assert.ok(folded.length > 0);
  const row = only.rows.find((r) => r.parts.length);
  assert.deepEqual(row.parts.map((p) => p.name), [OTHER]);
  assert.ok(row.all.every((g) => folded.includes(g.name)), 'the tooltip lists the folded models it holds');
});

test('the Hosts filter is the entries the totals are made from: one host, several, none', () => {
  const full = stackBy(entries, { ...base, by: 'machine' });
  const some = entries.filter((e) => ['pc-1', 'pc-3'].includes(e.host));
  const part = stackBy(some, { ...base, by: 'machine' });
  assert.deepEqual(part.series, ['pc-1', 'pc-3']);
  const direct = sumRows(mergeReports(some).days);
  assert.equal(cents(part.total.cost), cents(direct.cost));
  assert.equal(part.total.total, direct.total);
  assert.ok(part.total.total < full.total.total);
  assert.equal(stackBy([], { ...base, by: 'machine' }).total.total, 0);
});

test('ranges: Daily 30 days, Weekly 120 days, Monthly all, Sessions all; presets count today as the last day', () => {
  assert.deepEqual(DEFAULT_RANGES, { daily: '30d', weekly: '120d', monthly: 'all', sessions: 'all' });
  assert.deepEqual(cleanSettings({}).ranges, DEFAULT_RANGES);
  assert.deepEqual(rangeBounds('30d', '2026-12-11'), ['2026-11-12', null]);
  assert.equal(rangeBounds('7d', '2026-12-11')[0], '2026-12-05');
  assert.equal(rangeBounds('1y', '2026-12-11')[0], '2025-12-12');
  assert.equal(rangeBounds('120d', '2026-12-11')[0], '2026-08-14');
  assert.deepEqual(rangeBounds('all', '2026-12-11'), [null, null]);
  const days = ['2026-11-11', '2026-11-12', '2026-12-11'].map((date) => ({ date }));
  assert.deepEqual(inRange(days, '30d', '2026-12-11').map((d) => d.date), ['2026-11-12', '2026-12-11']);
  assert.deepEqual(inRange(days, { from: '2026-11-11', to: '2026-11-12' }, '2026-12-11').map((d) => d.date), ['2026-11-11', '2026-11-12'], 'a custom range keeps both ends');
  assert.equal(rangeText('30d', '2026-12-11'), '12 Nov – 11 Dec 2026');
});

test('a custom range needs two real dates in order; the plugin refuses anything else', () => {
  assert.deepEqual(checkRange('2026-11-01', '2026-11-30'), { ok: true, range: { from: '2026-11-01', to: '2026-11-30' } });
  assert.deepEqual(checkRange('2026-11-30', '2026-11-30').ok, true, 'one day is a range');
  assert.match(checkRange('2026-12-01', '2026-11-30').error, /on or before/);
  assert.match(checkRange('', '2026-11-30').error, /both/);
  assert.match(checkRange('2026-02-30', '2026-03-01').error, /real calendar/);
  assert.match(checkRange('2026-13-01', '2026-13-02').error, /real calendar/);
  assert.match(checkRange('nope', '2026-03-01').error, /real calendar/);
  assert.equal(cleanRange({ from: '2026-02-30', to: '2026-03-01' }), null);
  assert.equal(cleanRange({ from: '2026-13-01', to: '2026-13-02' }), null);
  assert.equal(cleanRange({ from: '2026-05-02', to: '2026-05-01' }), null);
  assert.deepEqual(cleanRange({ from: '2026-05-01', to: '2026-05-02', extra: 1 }), { from: '2026-05-01', to: '2026-05-02' });
  assert.equal(cleanRange('2y'), null);
  assert.throws(() => checkChange({ ranges: { daily: { from: '2026-05-02', to: '2026-05-01' } } }), /preset, or a from and to/);
  assert.throws(() => checkChange({ ranges: { yearly: '30d' } }), /unknown view/);
});

test('the legend, ranges, host filter and Merged or Raw are kept per view and merge, never replace, each other', () => {
  const start = cleanSettings({});
  assert.deepEqual(start.legend, { machine: null, harness: null, model: null });
  assert.equal(start.hosts, null);
  assert.equal(start.modelNames, 'merged');
  const one = apply(start, checkChange({ legend: { model: ['a', 'b'] } }));
  const two = apply(one, checkChange({ legend: { harness: [] }, ranges: { daily: '7d' }, hosts: ['local:local', 'environment:env-a'], modelNames: 'raw' }));
  assert.deepEqual(two.legend, { machine: null, harness: [], model: ['a', 'b'] }, 'an empty list is "none" and is kept');
  assert.equal(two.ranges.daily, '7d');
  assert.equal(two.ranges.weekly, '120d');
  assert.deepEqual(two.hosts, ['local:local', 'environment:env-a']);
  assert.deepEqual(cleanSettings(two), two, 'what is stored reads back the same');
  assert.deepEqual(cleanSettings({ ...two, hosts: [] }).hosts, [], 'no host at all is a choice too');
  assert.throws(() => checkChange({ hosts: ['not a key'] }), /hosts/);
  assert.throws(() => checkChange({ legend: { colour: [] } }), /unknown group/);
  assert.throws(() => checkChange({ modelNames: 'fancy' }), /modelNames/);
});
