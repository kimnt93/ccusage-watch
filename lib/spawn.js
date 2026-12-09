// Runs one program with a fixed argument list and no shell, and kills its whole process group on a
// timeout, an output over the cap, or close().
import { spawn } from 'node:child_process';

export class RunError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export function createRunner({ env = process.env } = {}) {
  const running = new Set();

  function kill(child) {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      child.kill('SIGKILL');
    }
  }

  function run(bin, argv, { timeoutMs, maxOutput }) {
    return new Promise((resolve, reject) => {
      // detached: wrappers are scripts, so a timeout has to reach their children too.
      const child = spawn(bin, argv, {
        env,
        shell: false,
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      running.add(child);
      const chunks = [];
      let size = 0;
      let errText = '';
      let failure = null;
      const abort = (error) => {
        failure ??= error;
        kill(child);
      };
      const timer = setTimeout(
        () => abort(new RunError('timeout', `no answer in ${Math.round(timeoutMs / 1000)} s`)),
        timeoutMs,
      );
      child.stdout.on('data', (chunk) => {
        size += chunk.length;
        if (size > maxOutput) abort(new RunError('too_large', 'output over the size cap'));
        else chunks.push(chunk);
      });
      child.stderr.on('data', (chunk) => {
        if (errText.length < 2000) errText += chunk.toString('utf8');
      });
      child.on('error', (error) => {
        failure ??= new RunError(error.code === 'ENOENT' ? 'missing' : 'spawn_failed', error.code ?? 'spawn failed');
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        running.delete(child);
        if (failure) return reject(failure);
        return resolve({ code, stdout: Buffer.concat(chunks).toString('utf8'), stderr: errText });
      });
    });
  }

  return {
    run,
    close: () => running.forEach(kill),
    count: () => running.size,
  };
}
