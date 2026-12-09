// Config values are checked and quoted so none can become a shell command; the update script says
// exactly what it runs, and the load script runs ccusage with --offline only when asked.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CCUSAGE_VERSION, EMPTY, checkVersion, envFor, quote, SKIP_PATH, validate,
} from '../lib/config.js';
import { loadScript, typed, updateCommand, updateScript } from '../lib/scripts.js';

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
    if (bad === '-rf') continue; // harmless inside a path such as /srv/-rf
    assert.throws(() => validate({ folder: `/srv/${bad}` }), /project folder/, `folder ${JSON.stringify(bad)}`);
  }
  assert.throws(() => validate({ skip: ['rm -rf'] }), /unknown agent/);
});

test('good values pass and are kept tidy; only left-out agents become variables', () => {
  const config = validate({
    ccusage: ' /opt/tools/bin/ccusage ', folder: '/srv/My Projects/app', skip: ['zcode', 'antigravity', 'zcode'],
  });
  assert.deepEqual(config, { ccusage: '/opt/tools/bin/ccusage', folder: '/srv/My Projects/app', skip: ['antigravity', 'zcode'] });
  assert.deepEqual(envFor(config, ['GEMINI_DATA_DIR']), {
    ANTIGRAVITY_DATA_DIR: SKIP_PATH, ZCODE_HOME: SKIP_PATH, GEMINI_DATA_DIR: SKIP_PATH,
  });
  assert.deepEqual(validate(null), { ccusage: '', folder: '', skip: [] });
});

test('a Config stored by 1.0.0 still loads: its data paths and TZ are dropped, the rest kept', () => {
  const old = {
    ccusage: 'ccusage', folder: '/srv/demo/main', tz: 'Asia/Ho_Chi_Minh',
    env: { PI_AGENT_DIR: '$HOME/.pi/agent,$HOME/.omp/agent', PATH: '/tmp' }, skip: ['antigravity'],
  };
  assert.deepEqual(validate(old), { ccusage: 'ccusage', folder: '/srv/demo/main', skip: ['antigravity'] });
  assert.doesNotMatch(loadScript(validate(old)), /PI_AGENT_DIR|TZ|PATH=/);
});

test('quoting survives a real shell', () => {
  const echo = (word) => execFileSync('/bin/bash', ['-c', `printf '%s' ${word}`], { env: { HOME: '/home/demo' }, encoding: 'utf8' });
  assert.equal(echo(quote("it's $(id) `x`")), "it's $(id) `x`");
});

test('the load script runs the plain ccusage call, and adds --offline only when asked', () => {
  const plain = '"$cc" daily --json --sections daily,session --by-agent |';
  assert.ok(loadScript({ ...EMPTY }).includes(plain));
  assert.doesNotMatch(loadScript({ ...EMPTY }), /--offline|NO_COLOR|CCUSAGE_MODE|npm_config/);
  assert.ok(loadScript({ ...EMPTY }, [], true).includes('"$cc" daily --json --sections daily,session --by-agent --offline |'));
});

test('values reach ccusage as data, not as commands', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ccusage-watch-quote-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // A config that passed validation, run through bash with a ccusage that prints its environment.
  const config = validate({ ccusage: 'printenv', skip: ['pi'] });
  const script = loadScript(config).replace('"$cc" daily --json --sections daily,session --by-agent', '"$cc" PI_AGENT_DIR');
  const out = execFileSync('/bin/sh', ['-c', typed(script)], { env: { HOME: '/home/demo', PATH: '/usr/bin:/bin' }, encoding: 'utf8' });
  const payload = out.split('\n').slice(1, -3).join('');
  assert.equal(execFileSync('/bin/sh', ['-c', `printf '%s' '${payload}' | base64 -d | gunzip`], { encoding: 'utf8' }).trim(), SKIP_PATH);
});
