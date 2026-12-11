// The Config options and harness folders: a setting at its default adds nothing, every value is
// checked by its type, the preview is the command that really runs, and no value can become a shell
// command, a second argument or a flag. Everything runs against a fake ccusage in a scratch folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EMPTY, SKIP_PATH, check, envFor, optionArgs, validate } from '../lib/config.js';
import { commandPreview, loadScript, typed } from '../lib/scripts.js';
import { ENV_NAMES, HARNESSES, OPTIONS, TYPES, harnessById } from '../lib/options.js';
import { scratch } from './helpers.js';

const BASE = 'ccusage daily --json --sections daily,session --by-agent';

// A ccusage that records what it was given, so a test can see what a shell really passed.
function fakeCcusage(dir) {
  const bin = join(dir, 'bin');
  mkdirSync(bin, { recursive: true });
  const log = join(dir, 'calls.log');
  const names = ENV_NAMES.join('|');
  writeFileSync(join(bin, 'ccusage'), `#!/bin/sh
if [ "$1" = "--version" ]; then echo "ccusage 20.1.3"; exit 0; fi
{ printf 'ARGC %s\\n' "$#"; for a in "$@"; do printf 'ARG [%s]\\n' "$a"; done; env | grep -E '^(${names})=' | sort | sed 's/^/ENV /'; } > "${log}"
echo '{}'
`);
  chmodSync(join(bin, 'ccusage'), 0o755);
  return { bin, log };
}

const sandbox = (dir, bin) => ({ HOME: join(dir, 'home'), PATH: `${bin}:/usr/bin:/bin` });

function runReal(dir, config, offline = false) {
  const { bin, log } = fakeCcusage(dir);
  mkdirSync(join(dir, 'home'), { recursive: true });
  execFileSync('/bin/bash', ['-c', typed(loadScript(config, [], offline))], { env: sandbox(dir, bin), encoding: 'utf8', timeout: 20_000 });
  return readFileSync(log, 'utf8');
}

function runPreview(dir, config, offline = false) {
  const { bin, log } = fakeCcusage(dir);
  mkdirSync(join(dir, 'home'), { recursive: true });
  execFileSync('/bin/bash', ['-c', commandPreview(config, { offline }).text], { env: sandbox(dir, bin), encoding: 'utf8', timeout: 20_000 });
  return readFileSync(log, 'utf8');
}

test('every setting at its default adds nothing: no flag, no variable', () => {
  assert.deepEqual(envFor(EMPTY), {});
  assert.deepEqual(optionArgs(EMPTY), []);
  const preview = commandPreview(EMPTY);
  assert.equal(preview.text, BASE);
  assert.deepEqual(preview.env, []);
  assert.ok(preview.words.slice(1).every((word) => word.fixed), 'every word after the program is the plugin\'s own');
  // The same when a field is given at its default: empty text, an off switch.
  const { config, errors } = check({ ccusage: '', folder: '', skip: [], options: { timezone: '', since: '', order: '', singleThread: false, telemetryOff: false, logLevel: '' }, dirs: { claude: '', pi: '', omp: '' } });
  assert.deepEqual(errors, {});
  assert.deepEqual(config, EMPTY);
});

test('a Config stored by 1.3.0 (no options, no folders) still loads', () => {
  const old = { ccusage: '/opt/demo/ccusage', folder: '/srv/demo/a', skip: ['pi', 'codex'] };
  assert.deepEqual(validate(old), { ...old, skip: ['codex', 'pi'], options: {}, dirs: {} });
});

test('the table is consistent: unique ids, variables from one allow-list, a default shown for each', () => {
  const ids = [...OPTIONS.map((o) => o.id), ...HARNESSES.map((h) => h.id)];
  assert.equal(new Set(ids).size, ids.length);
  for (const option of OPTIONS) {
    assert.ok(option.flag || option.env, option.id);
    assert.ok(!option.flag || /^--[a-z-]+$/.test(option.flag), option.flag);
    assert.ok(option.default && option.label && TYPES[option.type], option.id);
    if (option.env) assert.ok(ENV_NAMES.includes(option.env));
  }
  for (const harness of HARNESSES) {
    assert.ok(harness.default && harness.label && harness.verified, harness.id);
    if (harness.env) assert.match(harness.env, /^[A-Z][A-Z0-9_]{2,40}$/);
  }
  assert.equal(harnessById('goose').verified.startsWith('unverified'), true, 'a default nobody could prove says so');
  assert.equal(harnessById('pi').env, 'PI_AGENT_DIR');
  assert.equal(harnessById('omp').via, 'pi');
});

const GOOD = {
  timezone: ['UTC', 'local', 'America/New_York', 'Asia/Ho_Chi_Minh', 'Etc/GMT+5'],
  since: ['2026-01-31', '20260131'],
  until: ['2026-12-31'],
  order: ['asc', 'desc'],
  mode: ['auto', 'calculate', 'display'],
  singleThread: [true],
  config: ['/etc/demo/ccusage.json'],
  telemetryOff: [true],
  logLevel: ['0', '4'],
};
const BAD = {
  timezone: ['', 'a b', 'Mars/Phobos;ls', '../x', '$(id)', 'x'.repeat(80)],
  since: ['2026-02-30', '2026-13-01', 'yesterday', '2026-1-1', '20261301', '--x'],
  until: ['2026-00-10', 'tomorrow'],
  order: ['up', 'ASC', 'asc --x'],
  mode: ['cheap', 'auto;ls'],
  singleThread: ['yes', 1, 'true'],
  config: ['relative.json', '/a/../b', '/a b/"c"', '/x$(id)', '--config'],
  telemetryOff: ['1', 'on'],
  logLevel: ['1', '9', '0; ls', 'debug'],
};

test('each option is checked by its type: good values kept, others refused with the field named', () => {
  for (const option of OPTIONS) {
    for (const good of GOOD[option.id]) {
      const { config, errors } = check({ options: { [option.id]: good } });
      assert.deepEqual(errors, {}, `${option.id}=${good}`);
      assert.equal(config.options[option.id], good);
    }
    for (const bad of BAD[option.id]) {
      if (bad === '') continue; // empty is the default, not a value
      const { config, errors } = check({ options: { [option.id]: bad } });
      assert.ok(errors[`options.${option.id}`], `${option.id}=${String(bad)} is refused`);
      assert.deepEqual(config.options, {});
    }
  }
  assert.match(check({ options: { since: '2026-05-02', until: '2026-05-01' } }).errors['options.until'], /on or after/);
  assert.deepEqual(check({ options: { nope: 'x' } }).config.options, {}, 'a name outside the table is dropped');
});

test('harness folders: one folder, a comma list where ccusage takes one, never a shell word', () => {
  assert.deepEqual(check({ dirs: { codex: '/data/demo/codex', pi: '~/.pi/agent,~/.omp/agent', copilot: '~/.copilot' } }).errors, {});
  assert.ok(check({ dirs: { copilot: '/a,/b' } }).errors['dirs.copilot'], 'a single-folder harness refuses a list');
  assert.ok(check({ dirs: { codex: Array.from({ length: 9 }, (_, i) => `/d${i}`).join(',') } }).errors['dirs.codex'], 'at most 8 folders');
  assert.ok(check({ dirs: { codex: 'relative/dir' } }).errors['dirs.codex']);
  assert.ok(check({ dirs: { codex: '/a/../b' } }).errors['dirs.codex']);
  assert.deepEqual(check({ dirs: { omp: '/somewhere/else' } }).errors, {}, 'Oh My Pi is one folder that joins pi\'s list');
  assert.ok(check({ dirs: { omp: '/a,/b' } }).errors['dirs.omp'], 'one folder only');
  assert.deepEqual(check({ dirs: { nothing: '/x' } }).config.dirs, {}, 'a harness outside the table is dropped');
});

test('Oh My Pi joins pi\'s list; a left-out agent wins; every variable comes from the allow-list', () => {
  assert.deepEqual(envFor(validate({ dirs: { omp: '~/.omp/agent' } })), { PI_AGENT_DIR: '~/.pi/agent,~/.omp/agent' });
  assert.deepEqual(envFor(validate({ dirs: { pi: '/data/pi', omp: '~/.omp/agent' } })), { PI_AGENT_DIR: '/data/pi,~/.omp/agent' });
  assert.deepEqual(envFor(validate({ dirs: { omp: '~/.omp/agent' }, skip: ['pi'] })), { PI_AGENT_DIR: SKIP_PATH });
  assert.deepEqual(envFor(validate({ dirs: { codex: '/c' }, skip: ['codex'] })), { CODEX_HOME: SKIP_PATH }, 'the skip is stronger than a folder');
  const everything = validate({
    options: { telemetryOff: true, logLevel: '0' },
    dirs: Object.fromEntries(HARNESSES.filter((h) => h.env).map((h) => [h.id, '/d'])),
  });
  for (const name of Object.keys(envFor(everything))) assert.ok(ENV_NAMES.includes(name), name);
  assert.equal(envFor(everything).CCUSAGE_TELEMETRY_DISABLED, '1');
});

const CONFIGS = {
  defaults: {},
  options: { options: { timezone: 'Asia/Ho_Chi_Minh', since: '2026-01-01', until: '20261231', order: 'desc', mode: 'calculate', singleThread: true, config: '/etc/demo/ccusage.json' } },
  env: { options: { telemetryOff: true, logLevel: '4' }, dirs: { codex: '/data/demo/codex', claude: '/a/b,/c d', amp: '~/amp' } },
  pi: { dirs: { pi: '/data/pi', omp: '~/.omp/agent' }, skip: ['gemini', 'codex'] },
  program: { ccusage: '/opt/demo/bin/ccusage' },
};

test('the command preview is the command that really runs: same arguments, same variables', (t) => {
  for (const [name, input] of Object.entries(CONFIGS)) {
    for (const offline of [false, true]) {
      const config = validate(input);
      const real = runReal(scratch(t), config.ccusage ? { ...config, ccusage: 'ccusage' } : config, offline);
      const shown = runPreview(scratch(t), config.ccusage ? { ...config, ccusage: 'ccusage' } : config, offline);
      assert.equal(shown, real, `${name}, offline ${offline}`);
      assert.match(real, /^ARGC \d+\nARG \[daily\]\nARG \[--json\]/);
    }
  }
  const text = commandPreview(validate(CONFIGS.options), { offline: true });
  assert.equal(text.text, `${BASE} --offline --timezone 'Asia/Ho_Chi_Minh' --since '2026-01-01' --until '20261231' --order 'desc' --mode 'calculate' --single-thread --config '/etc/demo/ccusage.json'`);
  assert.deepEqual(text.words.map((w) => w.fixed), [false, true, true, true, true, true, true, false, false, false, false, false, false, false, false, false, false, false, false, false],
    'the plugin\'s own words are marked fixed, Config\'s are not');
});

const ATTACKS = (marker) => [
  `$(touch ${marker})`, `\`touch ${marker}\``, `'; touch ${marker}; '`, `"; touch ${marker}; "`, `a; touch ${marker}`,
  `a | touch ${marker}`, `a && touch ${marker}`, `a\ntouch ${marker}`, `a\r\ntouch ${marker}`, `\${IFS}touch ${marker}`,
  '--evil', '-rf', '--config=/etc/passwd', 'a b', "it's", '"', '\\', '$HOME', '${PATH}', '~root/x', '*', '/tmp/*', '/a/../b',
  'x\nCW_END\nCW_EXIT_0', '\u0000', '‮', '/a/b\u0000c', '=', 'FOO=bar',
];

test('attack strings never reach a shell as code, a second argument or a flag (checked, then run in real bash)', (t) => {
  const dir = scratch(t);
  const marker = join(dir, 'pwned');
  const fields = [
    ...OPTIONS.map((o) => (value) => ({ options: { [o.id]: value } })),
    ...HARNESSES.map((h) => (value) => ({ dirs: { [h.id]: value } })),
    (value) => ({ ccusage: value }), (value) => ({ folder: value }), (value) => ({ skip: [value] }),
  ];
  let accepted = 0;
  for (const attack of ATTACKS(marker)) {
    for (const make of fields) {
      const { config, errors } = check(make(attack));
      if (Object.keys(errors).length) continue;
      accepted += 1;
      // A value that passed is data: run the real script and the preview in bash with it.
      const sandboxed = { ...config, ccusage: '' };
      for (const run of [runReal, runPreview]) {
        const log = run(scratch(t), sandboxed);
        assert.equal(existsSync(marker), false, `${JSON.stringify(attack)} ran something`);
        const argc = Number(/^ARGC (\d+)/.exec(log)[1]);
        const expected = commandPreview(sandboxed).words.length - 1;
        assert.equal(argc, expected, `${JSON.stringify(attack)} became an extra argument`);
      }
    }
  }
  assert.ok(accepted > 0, 'the loop did check some accepted values too');
  // A value starting with - is never accepted where a flag could take it for itself.
  for (const flagLike of ['--evil', '-rf']) {
    for (const o of OPTIONS.filter((x) => x.flag && x.type !== 'bool')) {
      assert.ok(check({ options: { [o.id]: flagLike } }).errors[`options.${o.id}`], `${o.id} ${flagLike}`);
    }
  }
  assert.equal(existsSync(marker), false);
});

test('a plain ccusage name or absolute path only; nothing else can be the program', () => {
  for (const bad of ['ccusage --x', 'cc;ls', '$(id)', 'a/b', '', '--help']) {
    if (bad === '') continue;
    assert.ok(check({ ccusage: bad }).errors.ccusage, bad);
  }
  assert.deepEqual(check({ ccusage: '/opt/demo/ccusage' }).errors, {});
});
