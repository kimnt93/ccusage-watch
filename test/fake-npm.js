// Stands in for npm on a fake host.
//   `npm prefix -g` prints FAKE_NPM_PREFIX.
//   `npm install -g <pkg>` puts the fake ccusage in FAKE_NPM_BIN, as a global install would, but
//     fails with EACCES, as the real npm does, when FAKE_NPM_PREFIX cannot be written.
//   `npm install -g --prefix <dir> <pkg>` puts it in <dir>/bin.
// FAKE_NPM=fail makes any install fail with a 404; FAKE_NPM=secret fails with an error that holds a
// token, a password in a URL and the home folder, which the plugin must not show.
import { appendFileSync, accessSync, constants, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fakeBin } from './fake-bin.js';

const argv = process.argv.slice(2);
if (process.env.FAKE_LOG) appendFileSync(process.env.FAKE_LOG, `${JSON.stringify({ tool: 'npm', argv })}\n`);
const fail = (...lines) => {
  process.stderr.write(`${lines.map((line) => `npm error ${line}`).join('\n')}\n`);
  process.exitCode = 1;
};
const writable = (dir) => {
  try {
    accessSync(dir, constants.W_OK);
    return true;
  } catch {
    return false;
  }
};

// `npm view ccusage version` is the plugin's one registry lookup, made on the machine the Orca app
// runs on. FAKE_NPM_LATEST is the answer (default 20.1.3); FAKE_NPM_VIEW=fail | garbage | evil breaks it.
const viewMode = process.env.FAKE_NPM_VIEW;
if (argv[0] === 'view') {
  if (viewMode === 'fail') fail('code ENOTFOUND', 'network down - demo');
  else if (viewMode === 'garbage') process.stdout.write('not a version\n');
  else if (viewMode === 'evil') process.stdout.write("20.1.4'; touch /tmp/pwned; echo '\n");
  else process.stdout.write(`${process.env.FAKE_NPM_LATEST || '20.1.3'}\n`);
} else if (argv[0] === 'prefix') {
  process.stdout.write(`${process.env.FAKE_NPM_PREFIX || '/nonexistent/npm-prefix'}\n`);
} else if (process.env.FAKE_NPM === 'fail') {
  fail('code E404', '404 Not Found - demo');
} else if (process.env.FAKE_NPM === 'secret') {
  fail('code E401', 'Unable to authenticate, //registry.example/:_authToken=npm_0123456789abcdefghijklmnopqrstuv',
    'request to https://demo:hunter2@registry.example/ccusage failed', `path ${process.env.HOME}/.npmrc`);
} else {
  const at = argv.indexOf('--prefix');
  const prefix = process.env.FAKE_NPM_PREFIX;
  if (at < 0 && prefix && !writable(prefix)) {
    const dir = join(prefix, 'lib', 'node_modules', 'ccusage');
    fail('code EACCES', 'syscall mkdir', `path ${dir}`, 'errno -13', `Error: EACCES: permission denied, mkdir '${dir}'`,
      '    at demo (node:internal/demo:1:1)', 'A complete log of this run can be found in: /nonexistent/log');
  } else {
    const bin = at >= 0 ? join(argv[at + 1], 'bin') : process.env.FAKE_NPM_BIN;
    if (bin) {
      mkdirSync(bin, { recursive: true });
      // A fresh install prints the version it was asked for.
      fakeBin(bin, 'ccusage', 'fake-ccusage.js', { FAKE_CCUSAGE_VERSION: argv.at(-1).replace(/^ccusage@/, '') });
    }
    process.stdout.write('changed 1 package in 1s\n');
  }
}
