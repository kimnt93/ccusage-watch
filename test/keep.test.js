// The version check, Update all outdated, and "Keep ccusage latest": against a fake orca, a fake npm
// registry answer and fake hosts. Nothing here runs a real npm, npx or install.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { SEMVER, checkVersion, compareVersions } from '../lib/config.js';
import { SHAPE, planUpdates } from '../lib/keep.js';
import { LookupError, parseInstalled, parseLookup, statusOf } from '../lib/latest.js';
import { createService } from '../lib/service.js';
import { installCommands, installText } from '../lib/scripts.js';
import { fakeBin } from './fake-bin.js';
import { fleet, hostOf, npmCalls, terminals } from './helpers.js';

const HOURS = 3_600_000;
const FARM = 'environment:env-farm';
const LAB = 'environment:env-lab';
const COLD = 'environment:env-cold';
const SLOW = 'environment:env-slow';
const installs = (calls) => npmCalls(calls).filter((c) => c.argv[0] === 'install');

// Four fake servers and this machine: up to date, outdated, unreachable, and without ccusage.
const MIXED = {
  'env-farm': { ccusage: true, FAKE_CCUSAGE_VERSION: '20.0.49' },
  'env-lab': { ccusage: true },
  'env-cold': { FAKE_REMOTE: 'noproject' },
  'env-slow': { tools: [] },
};

async function check(w) {
  const first = w.handlers.check();
  assert.equal(first.kind, 'check');
  return w.done();
}

test('only a plain x.y.z reaches a command: strict semver, quoted', () => {
  for (const good of ['20.1.3', '0.0.0', '1.20.300', '9999.99999.999999']) assert.equal(checkVersion(good), good);
  const attacks = [
    "20.1.4'; touch /tmp/pwned; echo '", '20.1.3\n', ' 20.1.3', '20.1.3 ', 'v20.1.3', '20.1', '20.1.3.4', '20.1.3-beta.1', '20.1.3+build',
    '020.1.3', '20.01.3', '20.1.03', '1e3.0.0', '$(id).1.3', '`id`', '20.1.3;', '', '20,1,3', '２０.1.3', null, undefined, 20.1, {},
  ];
  for (const bad of attacks) {
    assert.throws(() => checkVersion(bad), /bad version/, JSON.stringify(bad));
    if (bad !== undefined) assert.throws(() => installCommands(bad), /bad version/);
    assert.equal(SEMVER.test(bad), false);
  }
  // The version sits inside single quotes in both commands, and the shell sees it as one word.
  assert.deepEqual(installCommands('20.1.4'), {
    global: "npm install -g 'ccusage@20.1.4'",
    local: "npm install -g --prefix \"$HOME/.local\" 'ccusage@20.1.4'",
  });
  assert.match(installText({ ccusage: '' }, '20.1.4'), /'ccusage@20\.1\.4'/);
  assert.equal(compareVersions('20.1.3', '20.0.49'), 1);
  assert.equal(compareVersions('20.0.49', '20.1.3'), -1);
  assert.equal(compareVersions('20.1.3', '20.1.3'), 0);
  assert.equal(compareVersions('9.0.0', '10.0.0'), -1, 'numbers, not text');
});

test('what npm and a host print is read as a version only when it is one', () => {
  assert.equal(parseLookup('20.1.3\n'), '20.1.3');
  for (const bad of ['', 'undefined', '20.1.3\n20.1.4', "20.1.4'; id; echo '", '20.1.4-rc.1', '<b>20.1.3</b>']) {
    assert.throws(() => parseLookup(bad), LookupError, JSON.stringify(bad));
  }
  assert.equal(parseInstalled('ccusage 20.0.49'), '20.0.49');
  assert.equal(parseInstalled('20.1.3'), '20.1.3');
  assert.equal(parseInstalled('ccusage 21.0.0-beta.1'), null, 'a pre-release is not read');
  assert.equal(parseInstalled('bash: ccusage: command not found'), null);
  assert.equal(parseInstalled(undefined), null);
});

test('the status table: up to date, outdated, not installed, unreachable, and nothing while the latest is unknown', () => {
  const latest = '20.1.3';
  assert.equal(statusOf({ code: 'ok', version: '20.1.3', latest }), 'current');
  assert.equal(statusOf({ code: 'ok', version: '21.0.0', latest }), 'current', 'newer than npm\'s latest is not outdated');
  assert.equal(statusOf({ code: 'ok', version: '20.0.49', latest }), 'outdated');
  assert.equal(statusOf({ code: 'ok', version: null, latest }), 'outdated', 'a version that cannot be read');
  assert.equal(statusOf({ code: 'failed', version: null, latest }), 'outdated');
  assert.equal(statusOf({ code: 'missing', version: null, latest }), 'missing');
  for (const code of ['timeout', 'no_project', 'no_folder', 'cancelled', 'error']) {
    assert.equal(statusOf({ code, version: null, latest }), 'unreachable', code);
  }
  assert.equal(statusOf({ code: 'ok', version: '20.0.49', latest: null }), '');
  assert.equal(statusOf({ code: 'ok', version: '20.0.49', latest: 'x' }), '');
  assert.equal(statusOf({ version: '20.0.49', latest }), '');
});

test('Check for updates asks npm once on this machine, then lists every host with its version and status', async (t) => {
  const f = await fleet(t, MIXED, { CCUSAGE_WATCH_TIMEOUT_MS: '1500' });
  const status = await check(f);
  assert.equal(status.kind, 'check');
  assert.deepEqual(status.latest.version, '20.1.3');
  assert.deepEqual(status.hosts.map((h) => [h.name, h.version, h.status]), [
    ['this machine', '20.1.3', 'current'],
    ['farm', '20.0.49', 'outdated'],
    ['lab', '20.1.3', 'current'],
    ['cold-box', '', 'unreachable'],
    ['slow-box', '', 'missing'],
  ]);
  assert.match(hostOf(status, COLD).message, /no project on cold-box/);
  assert.equal(hostOf(status, SLOW).installable, false, 'no npm or node there');
  assert.deepEqual(f.stored.get('latest').version, '20.1.3', 'kept in the plugin\'s storage');
  // One lookup, run by npm on this machine; every host only answered `ccusage --version`.
  assert.deepEqual(npmCalls(f.calls()).map((c) => c.argv), [['view', 'ccusage', 'version']]);
  assert.equal(f.calls().filter((c) => c.tool === 'ccusage').length, 0, 'no usage was loaded');
  assert.equal(terminals(f.calls(), 'create').length, 3, 'farm, lab and slow-box; cold-box has no project; this machine runs directly');
  assert.equal(terminals(f.calls(), 'close').length, 3, 'every terminal closed');
  // The load is not a check: nothing asks npm again, and no timer does either.
  const settled = f.calls().length;
  await sleep(300);
  assert.equal(f.calls().length, settled);
});

test('a bad, failed or hijacked npm answer is refused: nothing is stored, nothing reaches a host', async (t) => {
  for (const mode of ['evil', 'garbage', 'fail']) {
    const f = await fleet(t, MIXED, { FAKE_NPM_VIEW: mode });
    const status = await check(f);
    assert.match(status.warning, /^could not ask npm for the latest ccusage: /, mode);
    assert.deepEqual(status.hosts, [], 'no host was read');
    assert.equal(f.stored.has('latest'), false);
    assert.equal(terminals(f.calls(), 'create').length, 0);
    assert.equal(existsSync('/tmp/pwned'), false);
  }
  // The text a stored value may have been tampered with is not trusted either.
  const f = await fleet(t, MIXED);
  f.stored.set('latest', { version: "20.1.4'; id; echo '", at: 1 });
  assert.equal((await f.handlers['settings.get']()).latest, null);
  const preview = await (async () => { f.handlers.refresh({ host: 'all' }); await f.done(); return f.handlers.preview({ kind: 'update', hosts: [FARM] }); })();
  assert.match(preview.title, /^Install ccusage 20\.1\.3 on farm\?/, 'falls back to the shipped version');
});

test('no real npm or npx is ever started: the lookup and every install go to the fakes', async (t) => {
  const f = await fleet(t, MIXED);
  const trap = join(f.dir, 'trap');
  mkdirSync(trap);
  for (const tool of ['npm', 'npx']) writeFileSync(join(trap, tool), `#!/bin/sh\necho ${tool} >> "${join(f.dir, 'TRAPPED')}"\n`, { mode: 0o755 });
  const { createService: make } = await import('../lib/service.js');
  const env = { ...process.env, PATH: `${trap}:${process.env.PATH}` };
  const stored = new Map();
  const service = make({ env, storage: { get: async (k) => stored.get(k) ?? null, set: async (k, v) => { stored.set(k, v); } }, pollMs: 50 });
  t.after(() => service.close());
  service.check();
  while (service.running()) await sleep(25);
  service.refresh({ host: 'all' });
  while (service.running()) await sleep(25);
  const preview = await service.preview({ kind: 'update', hosts: [FARM] });
  service.run({ token: preview.token });
  while (service.running()) await sleep(25);
  assert.equal(existsSync(join(f.dir, 'TRAPPED')), false, 'the real npm and npx were never started');
  assert.ok(installs(f.calls()).length >= 1);
  for (const call of npmCalls(f.calls())) assert.ok(['view', 'prefix', 'install'].includes(call.argv[0]));
  for (const call of installs(f.calls())) assert.match(call.argv.at(-1), /^ccusage@\d+\.\d+\.\d+$/, 'always an exact version, never @latest');
  const code = ['service.js', 'latest.js', 'scripts.js', 'keep.js'].map((n) => readFileSync(new URL(`../lib/${n}`, import.meta.url), 'utf8'))
    .join('\n').split('\n').filter((line) => !line.trim().startsWith('//')).join('\n');
  assert.doesNotMatch(code, /npx|@latest/, 'no unpinned install anywhere');
});

test('Update all outdated: one confirmation lists the outdated hosts with the exact checked version, and only they change', async (t) => {
  const f = await fleet(t, {
    ...MIXED, 'env-lab': { ccusage: true, FAKE_CCUSAGE_VERSION: '20.0.49' },
  }, { FAKE_NPM_LATEST: '20.1.4', FAKE_CCUSAGE_VERSION: '20.1.4' });
  const checked = await check(f);
  const outdated = checked.hosts.filter((h) => h.status === 'outdated').map((h) => h.key);
  assert.deepEqual(outdated, [FARM, LAB]);
  const preview = await f.handlers.preview({ kind: 'update', hosts: outdated });
  assert.equal(preview.title, 'Install ccusage 20.1.4 on 2 hosts?');
  assert.match(preview.detail, /20\.1\.4 is the version npm reported at the last Check for updates/);
  assert.deepEqual(preview.items.map((i) => i.name), ['farm', 'lab']);
  for (const item of preview.items) assert.equal(item.command, installText({ ccusage: '' }, '20.1.4'));
  assert.deepEqual(installs(f.calls()), [], 'nothing was installed before the confirmation');
  f.handlers.run({ token: preview.token });
  const status = await f.done();
  assert.deepEqual(status.hosts.map((h) => [h.name, h.state]), [['farm', 'ok'], ['lab', 'ok']]);
  assert.deepEqual(installs(f.calls()).map((c) => c.argv.at(-1)), ['ccusage@20.1.4', 'ccusage@20.1.4']);
  assert.deepEqual(status.hosts.map((h) => [h.version, h.status]), [['20.1.4', 'current'], ['20.1.4', 'current']], 'the table moves on');
  assert.equal(terminals(f.calls(), 'close').length, terminals(f.calls(), 'create').length);
  // Cold-box (unreachable) and slow-box (no ccusage) would be skipped, with the reason, if they were asked for.
  const mixed = await f.handlers.preview({ kind: 'update', hosts: [FARM, COLD, SLOW] });
  assert.deepEqual(mixed.skipped.map((s) => s.key), [COLD]);
});

// A service of its own over the fleet's fake env, a shared store and a clock the test moves.
function serviceOf(t, f, { clock, store = new Map(), env = {} } = {}) {
  const storage = { get: async (k) => store.get(k) ?? null, set: async (k, v) => { store.set(k, structuredClone(v)); } };
  const service = createService({
    env: { ...process.env, ...env }, storage, clock, pollMs: 50, retryMs: 50, timeoutMs: 5_000,
  });
  t.after(() => service.close());
  const finish = async () => {
    for (let i = 0; i < 400; i += 1) {
      const status = service.status();
      if (!status.running) return status;
      await sleep(25);
    }
    throw new Error('never finished');
  };
  const run = async (start) => { start(); return finish(); };
  return { service, store, finish, run, check: () => run(() => service.check()), refresh: () => run(() => service.refresh({ host: 'all' })) };
}

test('one-time consent: listed with the exact command, ticked by default, asked again only for a host that appears later', async (t) => {
  const f = await fleet(t, MIXED);
  const s = serviceOf(t, f, { clock: () => 1_000 });
  assert.deepEqual(await s.service.consentGet(), { ok: true, needed: false }, 'nothing to install yet: no Check has been made');
  await s.check();
  const ask = await s.service.consentGet();
  assert.equal(ask.needed, true);
  assert.equal(ask.version, '20.1.3');
  assert.equal(ask.everyHours, 6);
  assert.deepEqual(ask.items.map((i) => [i.name, i.allowed]), [
    ['this machine', true], ['farm', true], ['lab', true], ['cold-box', true], ['slow-box', true],
  ], 'every ticked by default');
  for (const item of ask.items) assert.equal(item.command, installText({ ccusage: '' }, '20.1.3'));
  assert.deepEqual(s.store.get('consent'), undefined, 'asking stores nothing');

  // Nothing is updated before the answer, even with the switch on (the default).
  await s.refresh();
  assert.deepEqual(installs(f.calls()), []);

  // Untick lab; a made-up key in the answer is ignored.
  const keys = ask.items.map((i) => i.key).filter((key) => key !== LAB);
  assert.deepEqual(await s.service.consentSave({ token: ask.token, allowed: [...keys, 'environment:made-up'] }), {
    ok: true, consent: { decided: ask.items.map((i) => i.key), allowed: keys },
  });
  assert.deepEqual((await s.service.consentSave({ token: ask.token, allowed: keys })).refused, 'not_confirmed', 'a token works once');
  assert.deepEqual((await s.service.consentSave({ token: 'made-up', allowed: keys })).refused, 'not_confirmed');
  assert.deepEqual(await s.service.consentGet(), { ok: true, needed: false }, 'asked once; lab said no and is not asked again');

  // A host that appears later is asked about alone.
  const later = serviceOf(t, f, {
    clock: () => 2_000, store: s.store,
    env: { FAKE_ENVIRONMENTS: JSON.stringify([...JSON.parse(process.env.FAKE_ENVIRONMENTS), { id: 'env-new', name: 'new-box', runtimeId: 'rt-new' }]) },
  });
  const again = await later.service.consentGet();
  assert.deepEqual(again.items.map((i) => i.name), ['new-box']);
  assert.equal((await later.service.consentGet({ all: true })).items.length, 6, 'all: the whole list, with the stored ticks');
  assert.deepEqual((await later.service.consentGet({ all: true })).items.find((i) => i.key === LAB).allowed, false);
  assert.equal((await later.service.consentSave({ token: again.token, allowed: [] })).ok, true);
  assert.deepEqual(await later.service.consentGet(), { ok: true, needed: false });

  // The consent is for this command shape only; another shape asks again.
  s.store.set('consent', { ...s.store.get('consent'), shape: 'old-shape' });
  assert.equal((await s.service.consentGet()).items.length, 5);
  // Switch off: nothing is asked.
  await s.service.settingsSet({ keepLatest: false });
  assert.deepEqual(await s.service.consentGet(), { ok: true, needed: false });
  assert.equal(SHAPE.length, 16);
});

test('Keep ccusage latest updates a consented host before its load, to the checked version, and not the others', async (t) => {
  const f = await fleet(t, { ...MIXED, 'env-lab': { ccusage: true, FAKE_CCUSAGE_VERSION: '20.0.49' } }, { FAKE_NPM_LATEST: '20.1.4', FAKE_CCUSAGE_VERSION: '20.1.4' });
  const s = serviceOf(t, f, { clock: () => 5_000 });
  await s.check();
  const ask = await s.service.consentGet();
  await s.service.consentSave({ token: ask.token, allowed: [FARM] });
  const status = await s.refresh();
  const farm = hostOf(status, FARM);
  assert.equal(farm.state, 'ok');
  assert.match(farm.update, /^Keep ccusage latest: ccusage 20\.1\.4 installed on farm: /);
  assert.equal(farm.version, '20.1.4');
  assert.equal(farm.outdated, '');
  assert.deepEqual(installs(f.calls()).map((c) => c.argv.at(-1)), ['ccusage@20.1.4'], 'one install, an exact version');
  const lab = hostOf(status, LAB);
  assert.equal(lab.update, 'Keep ccusage latest is not allowed for this host');
  assert.equal(lab.outdated, 'outdated ccusage: models may show as placeholder', 'not updated, so the result says so');
  assert.equal(lab.state, 'ok', 'and it still loaded');
  assert.equal(hostOf(status, 'local:local').update, '', 'already current: nothing said');
});

test('a host is tried at most once per 6 hours, success or failure, by the clock; a failed update never blocks the load', async (t) => {
  const f = await fleet(t, { ...MIXED, 'env-farm': { ccusage: true, FAKE_CCUSAGE_VERSION: '20.0.49', FAKE_NPM: 'fail' } });
  let now = 10 * HOURS;
  const s = serviceOf(t, f, { clock: () => now });
  await s.check();
  const ask = await s.service.consentGet();
  await s.service.consentSave({ token: ask.token, allowed: [FARM] });
  const tried = () => installs(f.calls()).length;

  const first = await s.refresh();
  const farm = hostOf(first, FARM);
  assert.equal(tried(), 1);
  assert.match(farm.update, /^Keep ccusage latest: update failed, loaded with the installed version\. npm install failed on farm/);
  assert.equal(farm.state, 'ok', 'the load ran with the installed version');
  assert.equal(farm.parts > 0, true, 'and its numbers came in');
  assert.equal(farm.version, '20.0.49');
  assert.equal(farm.outdated, 'outdated ccusage: models may show as placeholder', 'the result carries the note');
  assert.deepEqual(s.store.get('attempts'), { [FARM]: now }, 'the try is stored before it runs');

  now += 1 * HOURS;
  const soon = await s.refresh();
  assert.equal(tried(), 1, 'one hour later: not tried again');
  assert.equal(hostOf(soon, FARM).update, 'not updated: tried less than 6 h ago');
  assert.equal(hostOf(soon, FARM).state, 'ok');

  now += 5 * HOURS - 1;
  await s.refresh();
  assert.equal(tried(), 1, '6 h less a millisecond: still not');

  now += 1;
  await s.refresh();
  assert.equal(tried(), 2, 'at 6 h: tried again');
  now += 6 * HOURS;
  await s.refresh();
  assert.equal(tried(), 3);
  assert.equal(terminals(f.calls(), 'close').length, terminals(f.calls(), 'create').length, 'every terminal closed');
});

test('the switch off, a missing Check or a host that was not reached means no unattended install', async (t) => {
  const f = await fleet(t, { ...MIXED, 'env-lab': { ccusage: true, FAKE_CCUSAGE_VERSION: '20.0.49' } });
  const s = serviceOf(t, f, { clock: () => 7_000 });
  // No Check yet: the switch is on and the host would be allowed, but no version is known.
  s.store.set('consent', { shape: SHAPE, decided: [FARM, LAB], allowed: [FARM, LAB] });
  await s.refresh();
  assert.deepEqual(installs(f.calls()), [], 'no version from a Check: nothing to install');
  await s.check();
  await s.service.settingsSet({ keepLatest: false });
  await s.refresh();
  assert.deepEqual(installs(f.calls()), [], 'switched off');
  await s.service.settingsSet({ keepLatest: true });
  f.set('env-farm', { FAKE_REMOTE: 'noproject' });
  f.set('env-lab', { FAKE_REMOTE: 'noproject' });
  await s.check();
  await s.refresh();
  assert.deepEqual(installs(f.calls()), [], 'not reached: never written to');
  // A host with no ccusage is never given one unattended.
  s.store.set('consent', { shape: SHAPE, decided: [SLOW], allowed: [SLOW] });
  f.set('env-slow', { tools: ['npm', 'node'], ...Object.fromEntries([['FAKE_HOST_PATH', f.servers['env-slow'].FAKE_HOST_PATH]]) });
  await s.refresh();
  assert.deepEqual(installs(f.calls()), []);
});

test('the update decision, by host: every condition on its own', () => {
  const hosts = [{ key: 'local:local' }, { key: FARM }, { key: LAB }, { key: COLD }, { key: SLOW }];
  const base = {
    keepLatest: true, latest: '20.1.3', hosts, now: 100 * HOURS, attempts: {}, blocked: new Set(),
    consent: { shape: SHAPE, decided: hosts.map((h) => h.key), allowed: hosts.map((h) => h.key) },
    versions: new Map([[FARM, { code: 'ok', version: '20.0.49' }], [LAB, { code: 'ok', version: '20.1.3' }], [SLOW, { code: 'missing' }]]),
  };
  const plan = (change = {}) => Object.fromEntries([...planUpdates({ ...base, ...change })].map(([k, v]) => [k, v.version ?? v.why]));
  assert.deepEqual(plan(), {
    'local:local': '20.1.3', [FARM]: '20.1.3', [LAB]: '', [COLD]: '20.1.3', [SLOW]: '',
  });
  assert.equal(plan({ keepLatest: false })[FARM], '');
  assert.equal(plan({ latest: null })[FARM], '');
  assert.equal(plan({ latest: "20.1.3'; id" })[FARM], '');
  assert.equal(plan({ blocked: new Set([FARM]) })[FARM], '');
  assert.equal(plan({ consent: { ...base.consent, shape: 'x' } }).farm, undefined);
  assert.equal(plan({ consent: { ...base.consent, allowed: [LAB] } })[FARM], 'Keep ccusage latest is not allowed for this host');
  assert.equal(plan({ consent: { ...base.consent, decided: [], allowed: [] } })[FARM], 'Keep ccusage latest: no consent for this host yet');
  assert.equal(plan({ attempts: { [FARM]: base.now - 6 * HOURS + 1 } })[FARM], 'not updated: tried less than 6 h ago');
  assert.equal(plan({ attempts: { [FARM]: base.now - 6 * HOURS } })[FARM], '20.1.3');
});

test('a result from an outdated host says so, and so does placeholder output, even with no Check', async (t) => {
  const f = await fleet(t, {
    ...MIXED, 'env-farm': { ccusage: true, FAKE_CCUSAGE_VERSION: '20.0.49' }, 'env-lab': { ccusage: true, FAKE_PLACEHOLDER: '1' },
  });
  const before = await (async () => { f.handlers.refresh({ host: 'all' }); return f.done(); })();
  assert.equal(hostOf(before, FARM).outdated, '', 'the latest is not known: a plain old version says nothing');
  assert.equal(hostOf(before, LAB).outdated, 'outdated ccusage: models may show as placeholder', 'the placeholder output itself says it');
  await check(f);
  f.handlers.refresh({ host: 'all' });
  const after = await f.done();
  assert.equal(hostOf(after, FARM).outdated, 'outdated ccusage: models may show as placeholder');
  assert.equal(hostOf(after, 'local:local').outdated, '');
  const lab = f.take(after, LAB);
  assert.equal(JSON.stringify(lab).includes('model_placeholder'), false, 'no placeholder name leaves the worker');
  assert.ok(lab.days.some((d) => d.models.unknown), 'their tokens are in "unknown"');
});
