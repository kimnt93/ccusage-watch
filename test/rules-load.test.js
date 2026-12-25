// The rules of a wait for a host, over many cases on the real function that decides them: when it goes
// on and how it ends. LOGIC_CASES sets the number of random cases.
import test from 'node:test';
import assert from 'node:assert/strict';
import { verdict } from '../lib/remote.js';
import { random } from './helpers.js';

const CASES = Number(process.env.LOGIC_CASES ?? 2_000);

const LIMITS = { limitMs: 1_800_000, startMs: 180_000, graceMs: 120_000 };
const now = { elapsed: 0, started: false, quiet: 0, cancelled: false };
// Limits, and moments exactly at a limit and one millisecond beside it.
function* moments(id) {
  const r = random(7);
  for (let i = 0; i < CASES; i += 1) {
    const limits = { limitMs: 1 + r.int(50), startMs: r.pick([1 + r.int(60), Infinity]), graceMs: r.pick([0, r.int(40)]) };
    const near = (value) => Math.max(0, (Number.isFinite(value) ? value : 70) + r.int(3) - 1);
    const at = {
      elapsed: r.pick([r.int(70), near(limits.limitMs), near(limits.startMs)]), started: r.int(2) === 1,
      quiet: r.pick([0, r.int(50), near(limits.graceMs)]), cancelled: r.int(4) === 0,
    };
    yield { limits, at, got: verdict(at, limits), text: `${id}: ${JSON.stringify({ limits, at })}` };
  }
}

test('LOAD-R1 a cancelled wait always ends as cancelled', () => {
  assert.equal(verdict({ ...now, cancelled: true }, LIMITS), 'cancelled');
  assert.equal(verdict({ ...now, elapsed: 2_000_000, started: true, cancelled: true }, LIMITS), 'cancelled');
  for (const { at, got, text } of moments('LOAD-R1')) assert.equal(got === 'cancelled', at.cancelled, text);
});

test('LOAD-R2 no wait goes on at or past the limit, and only a started one ends there as too long', () => {
  assert.equal(verdict({ ...now, started: true, elapsed: 1_799_999 }, LIMITS), 'wait');
  assert.equal(verdict({ ...now, started: true, elapsed: 1_800_000 }, LIMITS), 'limit');
  for (const { limits, at, got, text } of moments('LOAD-R2')) {
    if (at.elapsed >= limits.limitMs) assert.notEqual(got, 'wait', text);
    if (got === 'limit') assert.ok(at.started && at.elapsed >= limits.limitMs, text);
  }
});

test('LOAD-R3 a host that has not started by the start limit is given up; one that has started never is', () => {
  assert.equal(verdict({ ...now, elapsed: 180_000 }, LIMITS), 'no_start');
  assert.equal(verdict({ ...now, elapsed: 220_000, started: true }, LIMITS), 'wait');
  for (const { limits, at, got, text } of moments('LOAD-R3')) {
    if (!at.started && at.elapsed >= limits.startMs) assert.notEqual(got, 'wait', text);
    if (got === 'no_start') assert.ok(!at.started && at.elapsed >= Math.min(limits.startMs, limits.limitMs), text);
  }
});

test('LOAD-R4 failed reads are borne until the grace is used up, then the wait ends as lost', () => {
  assert.equal(verdict({ ...now, elapsed: 300_000, started: true, quiet: 119_999 }, LIMITS), 'wait');
  assert.equal(verdict({ ...now, elapsed: 300_000, started: true, quiet: 120_000 }, LIMITS), 'lost');
  for (const { limits, at, got, text } of moments('LOAD-R4')) {
    if (at.quiet > 0 && at.quiet >= limits.graceMs) assert.notEqual(got, 'wait', text);
    if (got === 'lost') assert.ok(at.quiet > 0 && at.quiet >= limits.graceMs, text);
  }
});

test('LOAD-R5 nothing else ends a wait', () => {
  assert.equal(verdict(now, LIMITS), 'wait');
  for (const { limits, at, got, text } of moments('LOAD-R5')) {
    const reason = at.cancelled || at.elapsed >= limits.limitMs || (!at.started && at.elapsed >= limits.startMs)
      || (at.quiet > 0 && at.quiet >= limits.graceMs);
    assert.equal(got === 'wait', !reason, text);
  }
});
