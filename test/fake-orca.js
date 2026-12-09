// Stands in for the orca CLI. It knows three hosts: this machine, a paired server "farm" with
// ccusage, and an SSH target that is not connected. FAKE_REMOTE sets what farm does: ok | missing |
// hang | noproject. A terminal's text is built the way a shell shows it: welcome text, the echoed
// command, then the output, with long lines wrapped at 80 columns.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { ccusageOutput } from './fixtures.js';

const argv = process.argv.slice(2);
const log = process.env.FAKE_LOG;
if (log) appendFileSync(log, `${JSON.stringify({ tool: 'orca', argv })}\n`);
const remote = process.env.FAKE_REMOTE ?? 'ok';
const value = (flag) => argv[argv.indexOf(flag) + 1];
const words = argv.slice(0, argv.findIndex((a) => a.startsWith('--'))).join(' ');
const reply = (result) => process.stdout.write(JSON.stringify({ id: '1', ok: true, result }));

function wrap(line, width = 80) {
  const out = [];
  for (let at = 0; at < line.length; at += width) out.push(line.slice(at, at + width));
  return out.length ? out : [''];
}

function screen(command) {
  const lines = ['Welcome to a demo shell', `demo@farm ~> ${command}`];
  if (remote === 'hang') return lines;
  lines.push('CW_BEGIN');
  if (remote === 'missing') {
    lines.push('CW_NO_CCUSAGE');
  } else {
    const body = gzipSync(JSON.stringify(ccusageOutput())).toString('base64');
    for (let at = 0; at < body.length; at += 76) lines.push(body.slice(at, at + 76));
    lines.push('CW_EXIT_0');
  }
  lines.push('CW_END', 'demo@farm ~> ');
  return lines.flatMap((line) => wrap(line));
}

const state = `${process.env.FAKE_STATE}`;
switch (words) {
  case 'host list':
    reply({ hosts: [
      { kind: 'local', name: 'this machine', id: 'local' },
      { kind: 'ssh', name: 'cold-box', id: 'ssh-1-demo', connected: false },
      { kind: 'environment', name: 'farm', id: 'env-farm' },
    ] });
    break;
  case 'worktree ps':
    reply({ worktrees: remote === 'noproject' ? [] : [
      { worktreeId: 'repo-1::/srv/demo/other', hostId: 'local', isMainWorktree: false, isArchived: false },
      { worktreeId: 'repo-1::/srv/demo/main', hostId: 'local', isMainWorktree: true, isArchived: false },
    ] });
    break;
  case 'terminal create':
    writeFileSync(state, value('--command'));
    reply({ terminal: { handle: 'term_demo_1', title: value('--title') } });
    break;
  case 'terminal read': {
    const all = screen(existsSync(state) ? readFileSync(state, 'utf8') : '');
    const from = Number(value('--cursor'));
    const limit = Number(value('--limit'));
    const tail = all.slice(from, from + limit);
    reply({ terminal: {
      handle: value('--terminal'), status: 'running', tail, truncated: false,
      limited: from + limit < all.length, nextCursor: String(from + tail.length),
      latestCursor: String(all.length), oldestCursor: '0',
    } });
    break;
  }
  case 'terminal close':
    reply({ close: { handle: value('--terminal'), ptyKilled: true } });
    break;
  case 'terminal list':
    reply({ terminals: [] });
    break;
  default:
    process.stdout.write(JSON.stringify({ id: '1', ok: false, error: { code: 'invalid_argument', message: 'unknown' } }));
}
