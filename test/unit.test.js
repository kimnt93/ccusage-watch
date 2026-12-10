// Parsing, grouping, marker extraction, lock handling and the messages people see.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { findCcusage, lockedAgent, localEnv, missingPrices, warnings, withSkips } from '../lib/ccusage.js';
import { EMPTY, SKIP_PATH } from '../lib/config.js';
import { extract } from '../lib/extract.js';
import { pickWorktree } from '../lib/remote.js';
import { loadScript, typed } from '../lib/scripts.js';
import { normalize } from '../lib/report.js';
import { message, scrub } from '../lib/service.js';
import { parseNodes } from '../lib/hosts.js';
import { findOrca } from '../lib/orca.js';
import {
  folderName, groupDays, inRange, OTHER, stackBy, mergeReports, monthOf, periodLabel, sortSessions, sumRows,
  topModel, weekOf,
} from '../ui/group.js';
import { ccusageOutput } from './fixtures.js';

const LOCKED = "Error: CliError(\"Failed to inspect Antigravity database '/home/demo/x.db': database is locked (code 5)\")";

test('normalize keeps ccusage totals and every kind of token', () => {
  const raw = ccusageOutput();
  const report = normalize(raw);
  assert.equal(report.days.length, 4);
  const sum = sumRows(report.days);
  assert.equal(sum.total, raw.totals.totalTokens);
  assert.equal(sum.cost, raw.totals.totalCost);
  assert.equal(sum.input, raw.totals.inputTokens);
  assert.equal(sum.cacheRead, raw.totals.cacheReadTokens);
  assert.deepEqual(report.days[1].agents, ['claude', 'codex']);
  assert.deepEqual(report.days[1].models['model-b'], [10, 0.5]);
  assert.equal(report.sessionCount, 2);
  assert.equal(report.sessions[0].project, '/work/demo/beta', 'newest session first');
  assert.deepEqual(report.sessions[0].agents, ['pi']);
  assert.deepEqual(report.unpriced, ['model-free']);
});

test('normalize refuses output with no daily rows and drops bad values', () => {
  assert.throws(() => normalize({}), /no daily rows/);
  assert.throws(() => normalize(null), /no daily rows/);
  const report = normalize({ daily: [{ period: 'x' }, { period: '2026-01-01', totalTokens: -5, totalCost: 'a' }] });
  assert.equal(report.days.length, 1);
  assert.equal(report.days[0].total, 0);
  assert.equal(report.days[0].cost, 0);
});

test('weeks start on Monday and months are calendar months', () => {
  assert.equal(weekOf('2026-11-02'), '2026-11-02'); // a Monday
  assert.equal(weekOf('2026-11-08'), '2026-11-02'); // the Sunday after
  assert.equal(weekOf('2026-11-09'), '2026-11-09');
  assert.equal(weekOf('2026-01-01'), '2025-12-29'); // across a year
  assert.equal(monthOf('2026-11-30'), '2026-11');
  assert.equal(periodLabel('2026-11-02', 'weekly'), 'Week of 2 Nov 2026');
  assert.equal(periodLabel('2026-11', 'monthly'), 'Nov 2026');
});

test('grouping by week and month adds up tokens, cost, models and agents', () => {
  const { days } = normalize(ccusageOutput());
  const weeks = groupDays(days, 'weekly');
  assert.deepEqual(weeks.map((w) => w.key), ['2026-11-30', '2026-11-09', '2026-11-02']);
  const first = weeks.at(-1);
  assert.equal(first.total, days[0].total + days[1].total);
  assert.deepEqual(first.agents, ['claude', 'codex']);
  assert.deepEqual(first.models['model-a'], [1060 + 115, 1.75]);
  const months = groupDays(days, 'monthly');
  assert.deepEqual(months.map((m) => m.key), ['2026-12', '2026-11']);
  assert.equal(months[1].cost, 1.5 + 0.75 + 2);
  assert.equal(sumRows(months).total, sumRows(days).total);
  assert.equal(groupDays(days, 'daily').length, 4);
});

test('ranges, top model, merging hosts and session sorting', () => {
  const { days, sessions } = normalize(ccusageOutput());
  assert.equal(inRange(days, '7d', '2026-12-05').length, 1);
  assert.equal(inRange(days, '30d', '2026-12-05').length, 2);
  assert.equal(inRange(days, 'all', '2026-12-01').length, 4);
  assert.equal(topModel(days), 'model-a');
  const one = normalize(ccusageOutput());
  const merged = mergeReports([{ host: 'a', report: one }, { host: 'b', report: { ...one, skipped: [{ agent: 'Antigravity', reason: 'database locked' }] } }]);
  assert.equal(merged.days.length, 4);
  assert.equal(sumRows(merged.days).total, 2 * sumRows(days).total);
  assert.equal(merged.sessions.length, 4);
  assert.equal(merged.sessionCount, 4);
  assert.deepEqual(merged.skipped, [{ agent: 'Antigravity', reason: 'database locked', host: 'b' }]);
  assert.deepEqual(sortSessions(sessions, 'cost', true).map((s) => s.cost), [2, 1.75]);
  assert.deepEqual(sortSessions(sessions, 'project', false).map((s) => folderName(s.project)), ['alpha', 'beta']);
});

function screen(lines) {
  return lines.flatMap((line) => {
    const out = [];
    for (let at = 0; at < line.length; at += 80) out.push(line.slice(at, at + 80));
    return out.length ? out : [''];
  });
}

test('extract reads the payload between markers despite welcome text, the echo and wrapping', () => {
  const body = gzipSync(JSON.stringify({ daily: [] })).toString('base64');
  const lines = screen([
    'Welcome to fish', `me@box ~> ${typed(loadScript(EMPTY))}`, 'CW_BEGIN',
    `  ${body.slice(0, 10)}  `, body.slice(10), 'CW_EXIT_0', 'CW_END', 'me@box ~> ',
  ]);
  assert.deepEqual(extract(lines), { raw: { daily: [] }, stderr: '' });
  assert.equal(extract(lines.slice(0, 4)), null, 'no end marker yet');
});

test('a block also ends at its exit line, for shells that never show the last line', () => {
  const body = gzipSync(JSON.stringify({ daily: [] })).toString('base64');
  assert.deepEqual(extract(['CW_BEGIN', body, 'CW_EXIT_0']), { raw: { daily: [] }, stderr: '' });
  assert.equal(extract(['CW_BEGIN', body]), null, 'still running');
  assert.throws(() => extract(['CW_BEGIN', 'CW_NO_CCUSAGE', 'CW_EXIT_127']), (e) => e.code === 'missing');
  assert.throws(() => extract(['CW_BEGIN', `CW_ERR ${LOCKED}`, 'CW_EXIT_1']), (e) => e.code === 'failed');
});

test('the load script sends a large payload in paced batches of long lines that a reader can keep up with', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ccusage-watch-pace-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // Random text barely compresses: about 160 KB of base64, 80 lines of 2000 characters.
  writeFileSync(join(dir, 'data.json'), JSON.stringify({ daily: [{ note: randomBytes(90_000).toString('hex') }] }));
  writeFileSync(join(dir, 'ccusage'), `#!/bin/sh\ncat '${join(dir, 'data.json')}'\n`, { mode: 0o755 });
  const child = spawn('/bin/bash', ['-c', typed(loadScript({ ...EMPTY, env: {}, skip: [] }))], {
    env: { PATH: `${dir}:/usr/bin:/bin` },
  });
  const lines = [];
  let rest = '';
  const started = Date.now();
  child.stdout.on('data', (chunk) => {
    const text = rest + chunk.toString('utf8');
    const parts = text.split('\n');
    rest = parts.pop();
    for (const line of parts) lines.push({ line, at: Date.now() - started });
  });
  await new Promise((resolve) => child.on('close', resolve));
  const payload = lines.filter(({ line }) => /^[A-Za-z0-9+/=]+$/.test(line) && line.length > 100);
  assert.ok(payload.length >= 60, `${payload.length} payload lines`);
  assert.ok(payload.every(({ line }) => line.length <= 2000));
  // Orca keeps about 256 KiB: a one-second pause after each batch of 25 lines (50 KB).
  const pauses = Math.floor((payload.length - 1) / 25);
  const elapsed = payload.at(-1).at - payload[0].at;
  assert.ok(elapsed >= pauses * 900, `${payload.length} lines took ${elapsed} ms, expected at least ${pauses} s of pauses`);
  assert.deepEqual(extract(lines.map((l) => l.line)).raw, JSON.parse(readFileSync(join(dir, 'data.json'), 'utf8')));
});

test('extract reports a missing ccusage, a failure with its error text, and damage', () => {
  assert.throws(() => extract(['CW_BEGIN', 'CW_NO_CCUSAGE', 'CW_END']), (e) => e.code === 'missing');
  assert.throws(() => extract(['CW_BEGIN', `CW_ERR ${LOCKED}`, 'CW_EXIT_1', 'CW_END']),
    (e) => e.code === 'failed' && lockedAgent(e.detail) === 'Antigravity');
  assert.throws(() => extract(['CW_BEGIN', 'not base64!', 'CW_EXIT_0', 'CW_END']), (e) => e.code === 'bad_output');
  assert.throws(() => extract(['CW_BEGIN', 'AAAA', 'CW_EXIT_0', 'CW_END']), (e) => e.code === 'bad_output');
  assert.throws(() => extract(['echo', 'CW_END']), /start of the output/);
  assert.throws(() => extract(['CW_BEGIN', 'CW_END']), /no exit status/);
});

test('the load script works in a real shell, with and without ccusage', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ccusage-watch-shell-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const data = JSON.stringify({ daily: [{ period: '2026-01-01' }] });
  writeFileSync(join(dir, 'ccusage'), `#!/bin/sh\nif [ "$ANTIGRAVITY_DATA_DIR" = "${SKIP_PATH}" ]; then printf '%s' '${data}'; else echo 'Failed to inspect Antigravity database: database is locked (code 5)' >&2; exit 1; fi\n`, { mode: 0o755 });
  const run = (script, path) => execFileSync('/bin/sh', ['-c', typed(script)], {
    env: { PATH: `${path}:/usr/bin:/bin` }, encoding: 'utf8',
  }).split('\n');
  const config = { ...EMPTY, env: {}, skip: [] };
  assert.throws(() => extract(run(loadScript(config), dir)), (e) => lockedAgent(e.detail) === 'Antigravity');
  assert.deepEqual(extract(run(loadScript(config, ['ANTIGRAVITY_DATA_DIR']), dir)).raw, JSON.parse(data));
  assert.deepEqual(extract(run(loadScript({ ...config, skip: ['antigravity'] }), dir)).raw, JSON.parse(data));
  assert.throws(() => extract(run(loadScript(config), join(dir, 'none'))), (e) => e.code === 'missing');
  assert.match(typed(loadScript(config)), /^echo [A-Za-z0-9+/=]+ \| base64 --decode \| bash$/);
});

test('a lock is retried once, then that agent is skipped and named', async () => {
  const seen = [];
  const result = await withSkips(async (skips) => {
    seen.push(skips);
    if (!skips.includes('ANTIGRAVITY_DATA_DIR')) throw Object.assign(new Error('x'), { detail: LOCKED });
    return { raw: { daily: [] }, stderr: '' };
  }, { sleep: async () => {} });
  assert.deepEqual(seen, [[], [], ['ANTIGRAVITY_DATA_DIR']]);
  assert.deepEqual(result.skipped, [{ agent: 'Antigravity', reason: 'database locked' }]);

  let calls = 0;
  const brief = await withSkips(async () => {
    calls += 1;
    if (calls === 1) throw Object.assign(new Error('x'), { detail: LOCKED });
    return { raw: 1, stderr: '' };
  }, { sleep: async () => {} });
  assert.deepEqual(brief, { raw: 1, skipped: [], unpriced: [] }, 'a brief lock costs one retry and skips nothing');

  await assert.rejects(withSkips(async () => {
    throw Object.assign(new Error('x'), { detail: 'Failed to inspect Mystery database: database is locked' });
  }, { sleep: async () => {} }), /Mystery: database locked/);
  await assert.rejects(withSkips(async () => { throw new Error('other'); }, { sleep: async () => {} }), /other/);
});

test('files newer ccusage skipped with a warning are counted and named', async () => {
  const warn = (name, why) => `WARN  Skipping unreadable Antigravity database '/home/demo/${name}.db': Failed to inspect Antigravity database: ${why}`;
  const stderr = [warn('a', 'database is locked (code 5)'), warn('b', 'database is locked (code 5)'), warn('c', 'file is not a database')].join('\n');
  assert.deepEqual(warnings(stderr), [
    { agent: 'Antigravity', reason: '2 databases locked' },
    { agent: 'Antigravity', reason: '1 database unreadable' },
  ]);
  assert.deepEqual(warnings(''), []);
  const result = await withSkips(async () => ({ raw: 1, stderr }), { sleep: async () => {} });
  assert.equal(result.skipped.length, 2);
});

test('models with no price are named from the JSON and from stderr warnings', async () => {
  const stderr = 'WARN Missing pricing for demo-free-1; cost excludes this model\nWARN Missing pricing for <i>demo</i>; cost excludes this model\nWARN Missing pricing for demo-free-1; cost excludes this model';
  assert.deepEqual(missingPrices(stderr), ['demo-free-1', '<i>demo</i>']);
  assert.deepEqual(missingPrices(''), []);
  const result = await withSkips(async () => ({ raw: 1, stderr }), { sleep: async () => {} });
  assert.deepEqual(result.unpriced, ['demo-free-1', '<i>demo</i>']);
  assert.deepEqual(normalize(ccusageOutput()).unpriced, ['model-free']);
});

test('failure messages are plain and name the host; never a zero', () => {
  const host = { name: 'farm' };
  assert.equal(message(host, { code: 'missing' }), 'ccusage not installed on farm');
  assert.equal(message(host, { code: 'no_project' }), 'no project on farm to start a terminal in');
  assert.equal(message(host, { code: 'timeout', message: 'no answer in 600 s' }), 'farm did not answer in time (600 s)');
  assert.equal(message(host, { code: 'locked', message: 'Mystery: database locked' }), 'Mystery: database locked on farm');
  assert.equal(message(host, { code: 'failed', detail: '\nboom\nmore' }), 'ccusage failed on farm: boom');
});

test('hosts and workspaces are read defensively', () => {
  const hosts = parseNodes({ named: { machineName: 'm\u0007c' }, environments: { environments: [
    { id: 'env-1', name: 'a\u0007b' }, { id: '--evil', name: 'x' }, null, { name: 'no id' },
  ] } });
  assert.deepEqual(hosts.map((h) => [h.key, h.name]), [['local:local', 'm c'], ['environment:env-1', 'a b']]);
  assert.deepEqual(parseNodes().map((h) => h.name), ['this machine'], 'nothing read: this machine alone');
  assert.equal(pickWorktree([{ worktreeId: 'r::/x', path: '/x', hostId: 'local' }, { worktreeId: 'r::/y', path: '/y', hostId: 'local', isMainWorktree: true }], 'local', '/x'), 'r::/x');
  assert.equal(pickWorktree([{ worktreeId: 'r::/x', path: '/x', hostId: 'local' }], 'local', '/elsewhere'), null);
  assert.equal(pickWorktree([
    { worktreeId: 'r::/a', hostId: 'ssh-2', isMainWorktree: true },
    { worktreeId: 'r::/b', hostId: 'local', isArchived: true },
    { worktreeId: 'r::/c', hostId: 'local' },
    { worktreeId: 'r::/d', hostId: 'local', isMainWorktree: true },
  ], 'local'), 'r::/d');
  assert.equal(pickWorktree([{ worktreeId: '-x', hostId: 'local' }], 'local'), null);
});

test('nodes: this machine and each saved server once, folded by runtime, unique names', () => {
  const nodes = parseNodes({
    status: { runtime: { runtimeId: 'rt-me' } },
    named: { machineName: 'dev-box' },
    environments: { environments: [
      { id: 'env-a', name: 'farm', runtimeId: 'rt-farm' },
      { id: 'env-a', name: 'farm', runtimeId: 'rt-farm' },
      { id: 'env-b', name: 'farm-old', runtimeId: 'rt-farm' },
      { id: 'env-me', name: 'dev-box-server', runtimeId: 'rt-me' },
      { id: 'env-c', name: 'lab' },
      { id: 'env-d', name: 'lab' },
      { id: 'env-e', name: 'dev-box', runtimeId: 'rt-e' },
    ] },
  });
  assert.deepEqual(nodes.map((h) => [h.key, h.name, h.also]), [
    ['local:local', 'dev-box', ['dev-box-server']],
    ['environment:env-a', 'farm', ['farm-old']],
    ['environment:env-c', 'lab', []],
    ['environment:env-d', 'lab (2)', []],
    ['environment:env-e', 'dev-box (2)', []],
  ]);
  const unknown = parseNodes({ environments: { environments: [{ id: 'env-me', name: 'x', runtimeId: 'rt-me' }] } });
  assert.deepEqual(unknown.map((h) => h.key), ['local:local', 'environment:env-me'], 'without this runtime id nothing is folded into this machine');
});

test('macOS: the orca CLI and ccusage are found where a Mac puts them, and ccusage gets a PATH with node', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ccusage-watch-mac-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = (path) => {
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, '#!/bin/sh\n', { mode: 0o755 });
    return path;
  };
  const resources = join(dir, 'Orca.app', 'Contents', 'Resources');
  const appCli = bin(join(resources, 'bin', 'orca'));
  // A Mac app's short PATH; /usr/bin is left out here only because this test may run on Linux,
  // where /usr/bin/orca is the screen reader.
  const shortPath = { PATH: '/sbin', HOME: join(dir, 'home') };
  assert.equal(findOrca(shortPath, { platform: 'darwin', resourcesPath: resources }), appCli);
  const homeCli = bin(join(dir, 'home', '.local', 'bin', 'orca'));
  if (!existsSync('/usr/local/bin/orca') && !existsSync('/Applications/Orca.app')) {
    assert.equal(findOrca(shortPath, { platform: 'darwin', resourcesPath: null }), homeCli);
  }
  const ccusage = bin(join(dir, 'home', '.local', 'bin', 'ccusage'));
  assert.equal(findCcusage(shortPath), ccusage);
  const path = localEnv(shortPath, {}, ccusage).PATH.split(':');
  assert.equal(path[0], join(dir, 'home', '.local', 'bin'), 'ccusage\'s own folder first, where npm put node');
  assert.ok(path.includes('/opt/homebrew/bin') && path.includes('/usr/local/bin'));
  assert.equal(localEnv(shortPath, {}, ccusage).CCUSAGE_MODE, 'local');
});


const day = (date, total, cost, extra = {}) => ({ date, input: total, output: 0, cacheWrite: 0, cacheRead: 0, total, cost, models: {}, agents: [], ...extra });
const today = '2026-12-05';
const sum = (parts, key) => parts.reduce((a, p) => a + p[key], 0);

test('bars stack by machine, keep each host in the series, and fill empty days', () => {
  const { rows, series, folded, rest } = stackBy([
    { host: 'a', report: { days: [day('2026-12-01', 10, 1), day('2026-12-04', 5, 0.5)] } },
    { host: 'b', report: { days: [day('2026-12-04', 7, 2)] } },
  ], { view: 'daily', range: 'all', today, by: 'machine', metric: 'cost' });
  assert.deepEqual(rows.map((r) => [r.key, r.total, r.parts.map((p) => `${p.name}:${p.total}`)]), [
    ['2026-12-04', 12, ['b:7', 'a:5']],
    ['2026-12-03', 0, []],
    ['2026-12-02', 0, []],
    ['2026-12-01', 10, ['a:10']],
  ]);
  assert.equal(rows[0].cost, 2.5);
  assert.deepEqual(series, ['b', 'a'], 'ranked by cost over the range');
  assert.deepEqual([folded, rest], [[], null]);
  const months = stackBy([{ host: 'a', report: { days: [day('2026-11-30', 1, 0), day('2026-12-01', 2, 0)] } }], { view: 'monthly', range: 'all', today, by: 'machine', metric: 'tokens' });
  assert.deepEqual(months.rows.map((r) => [r.key, r.total]), [['2026-12', 2], ['2026-11', 1]]);
});

test('harness and model bars use ccusage\'s own per-agent and per-model figures, and add up to the day', () => {
  const report = normalize(ccusageOutput());
  const at = (by) => stackBy([{ host: 'a', report }], { view: 'daily', range: 'all', today, by, metric: 'tokens' })
    .rows.find((r) => r.key === '2026-11-03');
  const harness = at('harness');
  assert.deepEqual(harness.all.map((g) => [g.name, g.input, g.output, g.cacheWrite, g.cacheRead, g.total, g.cost]), [
    ['claude', 5, 5, 5, 100, 115, 0.25],
    ['codex', 1, 2, 3, 4, 17, 0.5],
  ], 'codex\'s total holds 7 tokens that are in no kind, as ccusage gives it');
  assert.equal(sum(harness.parts, 'total'), harness.total);
  const model = at('model');
  assert.deepEqual(model.all.map((g) => [g.name, g.total, g.cost]), [
    ['model-a', 115, 0.25], ['model-b', 10, 0.5], ['not split by model', 7, 0],
  ], 'a model has no total of its own: the 7 tokens outside every kind stay apart');
  assert.equal(sum(model.parts, 'total'), model.total);
  assert.equal(sum(model.parts, 'cost'), model.cost);
});

test('past six groups, the rest fold into Other by the chosen metric, and the tooltip keeps each one', () => {
  // Eight models: m0 has the most tokens, m7 the highest cost.
  const byModel = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`m${i}`, [0, 0, 0, 100 - i * 10, 100 - i * 10, i + 1]]));
  const total = sum(Object.values(byModel).map(([, , , , t, c]) => ({ t, c })), 't');
  const cost = sum(Object.values(byModel).map(([, , , , t, c]) => ({ t, c })), 'c');
  const report = { days: [day('2026-12-01', total, cost, { cacheRead: total, input: 0, byModel })] };
  const tokens = stackBy([{ host: 'a', report }], { view: 'daily', range: 'all', today, by: 'model', metric: 'tokens' });
  assert.deepEqual(tokens.series, ['m0', 'm1', 'm2', 'm3', 'm4', 'm5', OTHER]);
  assert.deepEqual(tokens.folded, ['m6', 'm7']);
  const other = tokens.rows[0].parts.find((p) => p.name === OTHER);
  assert.deepEqual([other.total, other.cost], [40 + 30, 7 + 8]);
  assert.equal(tokens.rows[0].all.length, 8);
  assert.deepEqual(tokens.rows[0].all.filter((g) => g.series === OTHER).map((g) => g.name), ['m6', 'm7']);
  assert.equal(tokens.rest, null, 'nothing left over: no "not split" part');

  const byCost = stackBy([{ host: 'a', report }], { view: 'daily', range: 'all', today, by: 'model', metric: 'cost' });
  assert.deepEqual(byCost.series, ['m7', 'm6', 'm5', 'm4', 'm3', 'm2', OTHER]);
  assert.deepEqual(byCost.folded, ['m1', 'm0']);
  assert.deepEqual(byCost.rows[0].all.map((g) => g.name), ['m7', 'm6', 'm5', 'm4', 'm3', 'm2', 'm1', 'm0'], 'sorted by the metric');

  const six = { days: [day('2026-12-01', 6, 6, { byModel: Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`m${i}`, [1, 0, 0, 0, 1, 1]])) })] };
  assert.deepEqual(stackBy([{ host: 'a', report: six }], { view: 'daily', range: 'all', today, by: 'model', metric: 'cost' }).folded, [], 'six fit');
});

test('npm error text shown to the person has no credentials, and is cut short', () => {
  const lines = [
    'Authorization: Bearer abc123def456', '_auth = dXNlcjpwYXNzd29yZA==', '//reg.example/:_authToken=npm_0123456789abcdefghijklmnop',
    'request to https://user:hunter2@reg.example/x failed', 'x-api-key: sk-live-abc', 'path /home/someone/.npm/_logs/x.log',
  ];
  const text = scrub(lines.join('\n'), 1000);
  for (const secret of ['abc123def456', 'dXNlcjpwYXNz', 'npm_0123456789', 'hunter2', 'sk-live-abc', 'someone']) {
    assert.ok(!text.includes(secret), `${secret} must not show`);
  }
  assert.match(text, /~\/\.npm\/_logs\/x\.log/, 'the rest of the line stays');
  assert.equal(scrub('x'.repeat(1000)).length <= 300, true);
  const started = Date.now();
  scrub('token'.repeat(2000));
  assert.ok(Date.now() - started < 200, 'no slow pattern on hostile text');
});
