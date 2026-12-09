// Stands in for npm on a fake host. FAKE_NPM=fail makes the install fail. With FAKE_NPM_BIN set, an
// install puts the fake ccusage in that folder, as a global npm install would.
import { appendFileSync } from 'node:fs';
import { fakeBin } from './fake-bin.js';

const argv = process.argv.slice(2);
if (process.env.FAKE_LOG) appendFileSync(process.env.FAKE_LOG, `${JSON.stringify({ tool: 'npm', argv })}\n`);
if (argv[0] === 'prefix') {
  process.stdout.write('/nonexistent/npm-prefix\n');
} else if (process.env.FAKE_NPM === 'fail') {
  process.stderr.write('npm error code E404\nnpm error 404 Not Found - demo\n');
  process.exitCode = 1;
} else {
  if (process.env.FAKE_NPM_BIN) fakeBin(process.env.FAKE_NPM_BIN, 'ccusage', 'fake-ccusage.js');
  process.stdout.write('changed 1 package in 1s\n');
}
