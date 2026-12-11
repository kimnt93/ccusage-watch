// Executables that run the fakes, written outside the repository: plugin directories refuse a
// repository that contains executables.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

// env: variables the wrapper sets for the program, for example the version a fresh install prints.
export function fakeBin(dir, name, script, env = {}) {
  const bin = join(dir, name);
  const target = join(import.meta.dirname, script);
  const sets = Object.entries(env).map(([key, value]) => `export ${key}='${value}'\n`).join('');
  writeFileSync(bin, `#!/bin/sh\n${sets}exec "${process.execPath}" "${target}" "$@"\n`, { mode: 0o755 });
  return bin;
}
