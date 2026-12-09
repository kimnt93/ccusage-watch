// Config values are checked and quoted so none can become a shell command; the update and set up
// scripts say exactly what they run and write.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CCUSAGE_VERSION, EMPTY, checkVersion, envFor, quote, quotePath, SKIP_PATH, validate, wrapperText,
} from '../lib/config.js';
import { loadScript, setupScript, typed, updateCommand, updateScript } from '../lib/scripts.js';

const ATTACKS = ["'", '"', '$(touch /tmp/x)', '`id`', 'a;b', 'a|b', 'a&b', 'a\nb', '../etc', '-rf', '$HOME', '${PATH}', 'a\\b', 'a>b', '~/x'];

test('the pinned version and the update command, quoted', () => {
  assert.equal(CCUSAGE_VERSION, '20.0.49');
  assert.equal(updateCommand(), "npm install -g 'ccusage@20.0.49'");
  assert.throws(() => checkVersion('20.0.49; rm -rf ~'), /bad version/);
  assert.throws(() => updateCommand("1.2.3'"), /bad version/);
  assert.match(updateScript({ ...EMPTY }), /out=\$\(npm install -g 'ccusage@20\.0\.49' 2>&1\)/);
});

test('every field refuses values a shell could run', () => {
  for (const bad of ATTACKS) {
    assert.throws(() => validate({ ccusage: bad }), /ccusage command/, `ccusage ${JSON.stringify(bad)}`);
    assert.throws(() => validate({ folder: bad }), /project folder/, `folder ${JSON.stringify(bad)}`);
    assert.throws(() => validate({ env: { PI_AGENT_DIR: bad } }), /PI_AGENT_DIR/, `env ${JSON.stringify(bad)}`);
    assert.throws(() => validate({ tz: bad }), /TZ/, `tz ${JSON.stringify(bad)}`);
    if (bad === '-rf') continue; // harmless inside a path such as /srv/-rf
    assert.throws(() => validate({ folder: `/srv/${bad}` }), /project folder/, `folder ${JSON.stringify(bad)}`);
    assert.throws(() => validate({ env: { PI_AGENT_DIR: `/x/${bad}` } }), /PI_AGENT_DIR/, `env ${JSON.stringify(bad)}`);
    assert.throws(() => validate({ tz: `Europe/${bad}` }), /TZ/, `tz ${JSON.stringify(bad)}`);
  }
  assert.throws(() => validate({ env: { PATH: '/bin' } }), /unknown setting PATH/);
  assert.throws(() => validate({ env: { LD_PRELOAD: '/x.so' } }), /unknown setting/);
  assert.throws(() => validate({ skip: ['rm -rf'] }), /unknown agent/);
});

test('good values pass and are kept tidy', () => {
  const config = validate({
    ccusage: ' /opt/tools/bin/ccusage ', folder: '/srv/My Projects/app', tz: 'Asia/Ho_Chi_Minh',
    env: { PI_AGENT_DIR: '$HOME/.pi/agent,$HOME/.omp/agent', ANTIGRAVITY_DATA_DIR: '', CODEX_HOME: '/data/codex' },
    skip: ['zcode', 'antigravity', 'zcode'],
  });
  assert.deepEqual(config, {
    ccusage: '/opt/tools/bin/ccusage', folder: '/srv/My Projects/app', tz: 'Asia/Ho_Chi_Minh',
    env: { PI_AGENT_DIR: '$HOME/.pi/agent,$HOME/.omp/agent', CODEX_HOME: '/data/codex' },
    skip: ['antigravity', 'zcode'],
  });
  assert.deepEqual(envFor(config, ['GEMINI_DATA_DIR']), {
    PI_AGENT_DIR: '$HOME/.pi/agent,$HOME/.omp/agent', CODEX_HOME: '/data/codex', TZ: 'Asia/Ho_Chi_Minh',
    ANTIGRAVITY_DATA_DIR: SKIP_PATH, ZCODE_HOME: SKIP_PATH, GEMINI_DATA_DIR: SKIP_PATH,
  });
  assert.deepEqual(validate(null), { ccusage: '', folder: '', env: {}, tz: '', skip: [] });
});

test('quoting survives a real shell, and $HOME is expanded only as a prefix', () => {
  const echo = (word) => execFileSync('/bin/bash', ['-c', `printf '%s' ${word}`], { env: { HOME: '/home/demo' }, encoding: 'utf8' });
  assert.equal(echo(quote("it's $(id) `x`")), "it's $(id) `x`");
  assert.equal(echo(quotePath('$HOME/a b,/c')), '/home/demo/a b,/c');
});

test('values reach ccusage as data, not as commands', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ccusage-watch-quote-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // A config that passed validation, run through bash with a ccusage that prints its environment.
  const config = validate({ ccusage: 'printenv', tz: 'UTC', env: { PI_AGENT_DIR: '$HOME/a b,/c d' } });
  const script = loadScript(config).replace('"$cc" daily --json --offline --sections daily,session --by-agent', '"$cc" PI_AGENT_DIR');
  const out = execFileSync('/bin/sh', ['-c', typed(script)], { env: { HOME: '/home/demo', PATH: '/usr/bin:/bin' }, encoding: 'utf8' });
  const payload = out.split('\n').slice(1, -3).join('');
  assert.equal(execFileSync('/bin/sh', ['-c', `printf '%s' '${payload}' | base64 -d | gunzip`], { encoding: 'utf8' }).trim(), '/home/demo/a b,/c d');
});

test('the wrapper Set up writes is the text shown, and it refuses a file it did not write', (t) => {
  const config = validate({ tz: 'Asia/Ho_Chi_Minh', env: { ANTIGRAVITY_DATA_DIR: '$HOME/.gemini/antigravity-cli', PI_AGENT_DIR: '$HOME/.pi/agent,$HOME/.omp/agent' } });
  assert.equal(wrapperText(config), [
    '#!/usr/bin/env bash',
    '# Written by ccusage-watch. Agent data paths and time zone defaults, then the global npm ccusage.',
    'export ANTIGRAVITY_DATA_DIR="${ANTIGRAVITY_DATA_DIR:-$HOME/.gemini/antigravity-cli}"',
    'export PI_AGENT_DIR="${PI_AGENT_DIR:-$HOME/.pi/agent,$HOME/.omp/agent}"',
    'export TZ="${TZ:-Asia/Ho_Chi_Minh}"',
    'target="$(npm prefix -g 2>/dev/null)/bin/ccusage"',
    'if [ ! -x "$target" ] || [ "$target" -ef "$0" ]; then',
    '  echo "ccusage wrapper: no global npm ccusage at $target" >&2',
    '  exit 127',
    'fi',
    'exec "$target" "$@"',
    '',
  ].join('\n'));
  const home = mkdtempSync(join(tmpdir(), 'ccusage-watch-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const run = () => execFileSync('/bin/sh', ['-c', typed(setupScript(config))], { env: { HOME: home, PATH: '/usr/bin:/bin' }, encoding: 'utf8' });
  assert.match(run(), /CW_EXIT_0/);
  const written = execFileSync('/bin/cat', [join(home, '.local/bin/ccusage')], { encoding: 'utf8' });
  assert.equal(written, wrapperText(config));
  assert.match(run(), /CW_EXIT_0/, 'its own wrapper may be replaced');
  execFileSync('/bin/sh', ['-c', `printf '#!/bin/sh\\necho mine\\n' > "${home}/.local/bin/ccusage"`]);
  assert.match(run(), /CW_EXISTS/);
  assert.equal(execFileSync('/bin/cat', [join(home, '.local/bin/ccusage')], { encoding: 'utf8' }), '#!/bin/sh\necho mine\n');
});
