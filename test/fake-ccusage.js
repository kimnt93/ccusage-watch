// Stands in for ccusage. FAKE_CCUSAGE: ok | locked (older ccusage: Antigravity fails the run until
// it is skipped) | warn (newer ccusage: one locked file skipped with a warning) | hang | evil.
// FAKE_CCUSAGE_VERSION is what --version prints; FAKE_PLACEHOLDER=1 names two models model_placeholder_* as ccusage 20.0.49 did.
// FAKE_WORLD is a JSON file of invented history; the fake then answers like ccusage does for --since and
// --until (test/replay.js). FAKE_TWEAK damages the answer to a --since call: outofrange (a day before the
// start), malformed (a day that is not a date), badtotals, negative, twice (a day listed twice), future.
// FAKE_CCUSAGE=fail exits with an error.
// FAKE_CCUSAGE_MS: a computer with a very large history, where a load answers only after this long.
// FAKE_CHILD=1: it works through a child process of its own, as the npm package does.
// FAKE_LOG records each call, the skip variables it saw, its process ids and its nice value.
import { spawn } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { readFileSync } from 'node:fs';
import { getPriority } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { ccusageOutput } from './fixtures.js';
import { render } from './replay.js';

const mode = process.env.FAKE_CCUSAGE || 'ok';
if (process.argv[2] === '--version') {
  process.stdout.write(`ccusage ${process.env.FAKE_CCUSAGE_VERSION || '20.1.3'}\n`);
  process.exit(0);
}
const skipped = process.env.ANTIGRAVITY_DATA_DIR === '/nonexistent/ccusage-watch-skip';
const child = process.env.FAKE_CHILD === '1' ? spawn('sleep', ['60'], { stdio: 'ignore' }) : null;
if (process.env.FAKE_LOG) {
  appendFileSync(process.env.FAKE_LOG, `${JSON.stringify({
    tool: 'ccusage', argv: process.argv.slice(2), skipped, mode: process.env.CCUSAGE_MODE ?? null,
    pid: process.pid, child: child?.pid ?? null, nice: getPriority(),
  })}\n`);
}
if (Number(process.env.FAKE_CCUSAGE_MS) > 0) await sleep(Number(process.env.FAKE_CCUSAGE_MS));
child?.kill();
const flag = (name) => {
  const at = process.argv.indexOf(name);
  return at < 0 ? '' : process.argv[at + 1];
};
if (mode === 'fail') {
  process.stderr.write('Error: simulated failure\n');
  process.exitCode = 1;
} else if (process.env.FAKE_WORLD && mode !== 'hang') {
  const since = flag('--since');
  const out = render(JSON.parse(readFileSync(process.env.FAKE_WORLD, 'utf8')), { since, until: flag('--until') });
  if (mode === 'warn') process.stderr.write("WARN  Skipping unreadable Antigravity database '/home/demo/x.db': Failed to inspect Antigravity database: database is locked (code 5)\n");
  const tweak = since ? process.env.FAKE_TWEAK : '';
  if (tweak === 'outofrange') out.daily.unshift({ ...out.daily[0], period: '2020-01-01' });
  if (tweak === 'malformed') out.daily[0].period = '2026-13-45';
  if (tweak === 'badtotals') out.totals.totalCost += 5;
  if (tweak === 'negative') out.daily[0].totalCost = -1;
  if (tweak === 'twice') out.daily.push({ ...out.daily[0] });
  if (tweak === 'future') out.daily.push({ ...out.daily[0], period: '2099-01-01' });
  process.stdout.write(JSON.stringify(out));
} else if (mode === 'hang') {
  setInterval(() => {}, 1_000);
} else if (mode === 'locked' && !skipped) {
  process.stderr.write("Error: CliError(\"Failed to inspect Antigravity database '/home/demo/.gemini/antigravity-cli/conversations/x.db': database is locked (code 5)\")\n");
  process.exitCode = 1;
} else {
  if (mode === 'warn') process.stderr.write("WARN  Skipping unreadable Antigravity database '/home/demo/x.db': Failed to inspect Antigravity database: database is locked (code 5)\n");
  process.stdout.write(JSON.stringify(ccusageOutput({ evil: mode === 'evil', placeholder: process.env.FAKE_PLACEHOLDER === '1' }), null, 2));
}
