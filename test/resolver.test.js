// The model resolver is a display grouping: it changes labels and adds the costs of names that get
// the same label. It never reprices and never drops, so the totals are equal to the cent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createResolver, mergeReport, namesOf } from '../ui/models.js';
import { stackBy } from '../ui/group.js';
import { normalize } from '../lib/report.js';
import { demoState } from '../scripts/demo.js';
import { ccusageOutput } from './fixtures.js';

const cents = (value) => Math.round(value * 100);

test('a router prefix goes when what is left is a model this page knows; an unknown name keeps its prefix', () => {
  const resolve = createResolver(['gpt-5.6-sol', 'cx/gpt-5.6-sol', 'openrouter/gpt-5.6-sol', 'a/b/gpt-5.6-sol', 'cc/claude-sonnet-4-5',
    'weird/new-thing', 'new-thing-x', '[pi] ocz/gpt-6-luna', 'org/', '/lonely', 'vn-fin/ocz/glm-4.6']);
  assert.equal(resolve('cx/gpt-5.6-sol'), 'gpt-5.6-sol');
  assert.equal(resolve('openrouter/gpt-5.6-sol'), 'gpt-5.6-sol');
  assert.equal(resolve('a/b/gpt-5.6-sol'), 'gpt-5.6-sol', 'anything before the last slash');
  assert.equal(resolve('cc/claude-sonnet-4-5'), 'claude-sonnet-4-5', 'a known family, even with no bare copy on the page');
  assert.equal(resolve('vn-fin/ocz/glm-4.6'), 'glm-4.6');
  assert.equal(resolve('weird/new-thing'), 'weird/new-thing', 'an unknown prefix and an unknown name are left alone');
  assert.equal(resolve('[pi] ocz/gpt-6-luna'), '[pi] gpt-6-luna', 'the harness tag stays');
  assert.equal(resolve('org/'), 'org/');
  assert.equal(resolve('/lonely'), '/lonely');
  assert.equal(resolve('gpt-5.6-sol'), 'gpt-5.6-sol');
  assert.equal(resolve('unknown'), 'unknown');
});

test('only -high, -medium and -low fold into the model; -lite, -pro, -mini, -free and the rest never do', () => {
  const resolve = createResolver([]);
  for (const effort of ['high', 'medium', 'low']) assert.equal(resolve(`gemini-3.8-flash-${effort}`), 'gemini-3.8-flash');
  assert.equal(resolve('cx/gemini-3.8-flash-high'), 'gemini-3.8-flash', 'prefix and effort together');
  assert.equal(resolve('gpt-5.6-sol-high'), 'gpt-5.6-sol');
  for (const kept of ['gemini-3.8-flash-lite', 'gemini-3.8-pro', 'gpt-5.6-mini', 'qwen3-coder-free', 'gpt-5.6-sol-thinking', 'gpt-5.6-sol-max',
    'gpt-5.6-sol-xhigh', 'gpt-5.6-sol-minimal', 'gpt-5.6-lite', 'model-high', 'high']) {
    assert.equal(resolve(kept), kept, kept);
  }
});

const sumReport = (report) => {
  let tokens = 0;
  let cost = 0;
  for (const day of report.days) {
    for (const [, [t, c]] of Object.entries(day.models)) { tokens += t; cost += c; }
  }
  return { tokens, cost };
};

test('Merged and Raw show the same tokens and the same cost to the cent; pricing is each original name\'s own', () => {
  const { reports } = demoState();
  const all = Object.values(reports);
  const resolve = createResolver(namesOf(all));
  let before = { tokens: 0, cost: 0 };
  let after = { tokens: 0, cost: 0 };
  let folded = 0;
  for (const report of all) {
    const merged = mergeReport(report, resolve);
    const a = sumReport(report);
    const b = sumReport(merged);
    before = { tokens: before.tokens + a.tokens, cost: before.cost + a.cost };
    after = { tokens: after.tokens + b.tokens, cost: after.cost + b.cost };
    assert.equal(b.tokens, a.tokens, 'tokens are identical');
    assert.equal(cents(b.cost), cents(a.cost), 'cost is identical to the cent');
    assert.deepEqual(merged.days.map((d) => [d.date, d.total, cents(d.cost)]), report.days.map((d) => [d.date, d.total, cents(d.cost)]), 'the day totals are untouched');
    for (const [i, day] of merged.days.entries()) {
      const raw = report.days[i];
      const split = (m) => Object.values(m).reduce((s, v) => [s[0] + v[0], s[1] + v[5]], [0, 0]);
      assert.equal(split(day.byModel)[0], split(raw.byModel)[0]);
      assert.equal(cents(split(day.byModel)[1]), cents(split(raw.byModel)[1]));
      for (const [label, from] of Object.entries(day.variants)) {
        folded += 1;
        let c = 0;
        for (const [name, [tokens, cost]] of Object.entries(from)) {
          assert.equal(cost, raw.byModel[name][5], `${name} keeps ccusage's own cost`);
          assert.equal(tokens, raw.byModel[name][0] + raw.byModel[name][1] + raw.byModel[name][2] + raw.byModel[name][3]);
          c += cost;
        }
        assert.equal(cents(c), cents(day.byModel[label][5]), `${label} is the sum of its names' own costs`);
      }
    }
    assert.ok(Object.keys(merged.days[0].models).length <= Object.keys(report.days[0].models).length);
  }
  assert.equal(after.tokens, before.tokens);
  assert.equal(cents(after.cost), cents(before.cost));
  assert.ok(folded > 0, 'the demo data does fold some names');
  const names = [...namesOf(all)];
  assert.ok(new Set(names.map(resolve)).size < names.length, 'fewer labels than names');
  // The same name at two prices stays two prices: cx/gpt-5-codex is not repriced as gpt-5-codex.
  const day = reports['local:local'].days.find((d) => d.byModel['cx/gpt-5-codex'] && d.byModel['gpt-5-codex']);
  const perToken = (name) => day.byModel[name][5] / day.byModel[name][4];
  assert.notEqual(perToken('cx/gpt-5-codex').toFixed(9), perToken('gpt-5-codex').toFixed(9));
});

test('the merged chart groups by label and keeps the folded names for the tooltip', () => {
  const { reports, now } = demoState();
  const entries = Object.entries(reports).map(([host, report]) => ({ host, report }));
  const resolve = createResolver(namesOf(Object.values(reports)));
  const options = { view: 'daily', range: 'all', today: new Date(now).toISOString().slice(0, 10), by: 'model', metric: 'cost' };
  const raw = stackBy(entries, options);
  const merged = stackBy(entries.map(({ host, report }) => ({ host, report: mergeReport(report, resolve) })), options);
  assert.ok(raw.series.includes('cx/gpt-5-codex') && !merged.series.includes('cx/gpt-5-codex'));
  assert.ok(merged.series.includes('gpt-5-codex'));
  assert.equal(cents(merged.total.cost), cents(raw.total.cost));
  assert.equal(merged.total.total, raw.total.total);
  const row = merged.rows.find((r) => r.all.some((g) => g.name === 'gpt-5-codex' && g.variants));
  const group = row.all.find((g) => g.name === 'gpt-5-codex');
  assert.deepEqual(Object.keys(group.variants).sort(), ['cx/gpt-5-codex', 'gpt-5-codex', 'openrouter/gpt-5-codex'].filter((n) => group.variants[n]));
});

test('model_placeholder_* names fold into one "unknown" bucket; tokens and cost are kept', () => {
  const plain = normalize(ccusageOutput());
  const output = normalize(ccusageOutput({ placeholder: true }));
  assert.equal(output.placeholder, true);
  assert.equal(plain.placeholder, false);
  const text = JSON.stringify(output);
  assert.doesNotMatch(text, /model_placeholder/);
  const day = output.days.find((d) => d.models.unknown);
  assert.ok(day, 'the bucket exists');
  assert.equal(day.models.unknown[0], 190, 'both placeholder rows added up (130 + 60 tokens)');
  assert.equal(Math.round(day.models.unknown[1] * 100) / 100, 0.5);
  assert.equal(day.byModel.unknown[4], 190);
  assert.equal(output.totals.total, normalize(ccusageOutput({ placeholder: true })).totals.total, 'the totals are ccusage\'s own');
});
