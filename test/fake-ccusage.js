// Stands in for ccusage. FAKE_CCUSAGE: ok | locked (older ccusage: Antigravity fails the run until
// it is skipped) | warn (newer ccusage: one locked file skipped with a warning) | hang | evil.
// FAKE_CCUSAGE_VERSION is what --version prints; FAKE_PLACEHOLDER=1 names two models model_placeholder_* as ccusage 20.0.49 did.
// FAKE_LOG records each call and the skip variables it saw.
import { appendFileSync } from 'node:fs';
import { ccusageOutput } from './fixtures.js';

const mode = process.env.FAKE_CCUSAGE || 'ok';
if (process.argv[2] === '--version') {
  process.stdout.write(`ccusage ${process.env.FAKE_CCUSAGE_VERSION || '20.1.3'}\n`);
  process.exit(0);
}
const skipped = process.env.ANTIGRAVITY_DATA_DIR === '/nonexistent/ccusage-watch-skip';
if (process.env.FAKE_LOG) {
  appendFileSync(process.env.FAKE_LOG, `${JSON.stringify({
    tool: 'ccusage', argv: process.argv.slice(2), skipped, mode: process.env.CCUSAGE_MODE ?? null,
  })}\n`);
}
if (mode === 'hang') {
  setInterval(() => {}, 1_000);
} else if (mode === 'locked' && !skipped) {
  process.stderr.write("Error: CliError(\"Failed to inspect Antigravity database '/home/demo/.gemini/antigravity-cli/conversations/x.db': database is locked (code 5)\")\n");
  process.exitCode = 1;
} else {
  if (mode === 'warn') process.stderr.write("WARN  Skipping unreadable Antigravity database '/home/demo/x.db': Failed to inspect Antigravity database: database is locked (code 5)\n");
  process.stdout.write(JSON.stringify(ccusageOutput({ evil: mode === 'evil', placeholder: process.env.FAKE_PLACEHOLDER === '1' }), null, 2));
}
