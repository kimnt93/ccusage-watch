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
import { installCommands, installText, loadScript, typed, updateScript } from '../lib/scripts.js';

const ATTACKS = ["'", '"', '$(touch /tmp/x)', '`id`', 'a;b', 'a|b', 'a&b', 'a\nb', '../etc', '-rf', '$HOME', '${PATH}', 'a\\b', 'a>b', '~/x'];

test('the pinned version and the two install commands, quoted', () => {
  assert.equal(CCUSAGE_VERSION, '20.1.3');
  assert.deepEqual(installCommands(), {
    global: "npm install -g 'ccusage@20.1.3'",
    local: "npm install -g --prefix \"$HOME/.local\" 'ccusage@20.1.3'",
  });
  assert.throws(() => checkVersion('20.1.3; rm -rf ~'), /bad version/);
  assert.throws(() => installCommands("1.2.3'"), /bad version/);
  const script = updateScript({ ...EMPTY });
  assert.match(script, /out=\$\(npm install -g 'ccusage@20\.1\.3' 2>&1 <\/dev\/null\)/);
  assert.match(script, /out=\$\(npm install -g --prefix "\$HOME\/\.local" 'ccusage@20\.1\.3' 2>&1 <\/dev\/null\)/);
  assert.doesNotMatch(script, /sudo|chmod|chown|\bsu\b/, 'no sudo, no permission change');
});

test('every host script puts ~/.local/bin on PATH itself, before anything runs', () => {
  for (const script of [loadScript({ ...EMPTY }), updateScript({ ...EMPTY })]) {
    const lines = script.split('\n');
    const at = lines.indexOf('export PATH="$HOME/.local/bin:$PATH"');
    assert.ok(at > 0, 'the line is there');
    assert.ok(at < lines.findIndex((line) => line.includes('command -v')), 'before the first lookup');
  }
});

test('the confirmation text shows both commands, the rule and the version check', () => {
  const text = installText({ ccusage: '/opt/demo/ccusage' });
  assert.match(text, /npm prefix -g.*writable by you:\nnpm install -g 'ccusage@20\.1\.3'\n/);
  assert.match(text, /otherwise \(no sudo[^\n]*\n.*--prefix "\$HOME\/\.local" 'ccusage@20\.1\.3'\n/);
  assert.match(text, /'\/opt\/demo\/ccusage' --version$/);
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
  assert.deepEqual(config, { ccusage: '/opt/tools/bin/ccusage', folder: '/srv/My Projects/app', skip: ['antigravity', 'zcode'], options: {}, dirs: {} });
  assert.deepEqual(envFor(config, ['GEMINI_DATA_DIR']), {
    ANTIGRAVITY_DATA_DIR: SKIP_PATH, ZCODE_HOME: SKIP_PATH, GEMINI_DATA_DIR: SKIP_PATH,
  });
  assert.deepEqual(validate(null), { ccusage: '', folder: '', skip: [], options: {}, dirs: {} });
});

test('a Config stored by 1.0.0 still loads: its data paths and TZ are dropped, the rest kept', () => {
  const old = {
    ccusage: 'ccusage', folder: '/srv/demo/main', tz: 'Asia/Ho_Chi_Minh',
    env: { PI_AGENT_DIR: '$HOME/.pi/agent,$HOME/.omp/agent', PATH: '/tmp' }, skip: ['antigravity'],
  };
  assert.deepEqual(validate(old), { ccusage: 'ccusage', folder: '/srv/demo/main', skip: ['antigravity'], options: {}, dirs: {} });
  assert.doesNotMatch(loadScript(validate(old)), /PI_AGENT_DIR|TZ|PATH=(?!"\$HOME\/\.local\/bin:\$PATH")/);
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
  const payload = out.split('\n').slice(2, -3).join('');
  assert.equal(execFileSync('/bin/sh', ['-c', `printf '%s' '${payload}' | base64 -d | gunzip`], { encoding: 'utf8' }).trim(), SKIP_PATH);
});
