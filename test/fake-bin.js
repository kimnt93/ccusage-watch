// Executables that run the fakes, written outside the repository: plugin directories refuse a
// repository that contains executables.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function fakeBin(dir, name, script) {
  const bin = join(dir, name);
  const target = join(import.meta.dirname, script);
  writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${target}" "$@"\n`, { mode: 0o755 });
  return bin;
}
