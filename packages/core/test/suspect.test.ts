import { describe, expect, it } from 'vitest';
import { failureSignature, suspectTest } from '../src/loop/suspect.ts';
import type { Attempt } from '../src/stories.ts';

const T = 'tests/acceptance/s03_file_count.test.ts > S03 single file prints "1 2 12 hello.txt"';
const att = (model: string, excerpt: string, tests = [T]): Attempt =>
  ({
    run: 'r',
    model,
    rung: 'first',
    tokens_in: 1,
    tokens_out: 1,
    result: 'fail',
    tests_failed: tests,
    failure_excerpt: excerpt,
    commit: null,
  }) as unknown as Attempt;

// From the live run (2026-12-13): the planner's test passed a full temp path but expected the
// bare file name; every model printed the path as given.
const live = (dir: string) =>
  `AssertionError: expected '1 2 12 /tmp/wc-cli-${dir}/hello.txt' to be '1 2 12 hello.txt' // Object.is equality\n    at /w/tests/acceptance/s03_file_count.test.ts:23:27`;

describe('suspect tests', () => {
  it('normalises temp paths, line numbers and stack frames out of the signature', () => {
    expect(failureSignature(live('CvYK0Z'))).toBe(failureSignature(live('a81QpX')));
    expect(failureSignature(live('x'))).toBe(
      "expected '1 2 12 <tmp>/hello.txt' to be '1 2 12 hello.txt'",
    );
  });

  it('flags a test when two models fail it with the same assertion', () => {
    const s = suspectTest([
      att('groq/a', live('1')),
      att('groq/b', live('2')),
      att('groq/a', live('3')),
    ]);
    expect(s).toMatchObject({ test: T, models: 2 });
    expect(s?.assertion).toContain("to be '1 2 12 hello.txt'");
  });

  it('does not flag one model repeating itself, or different failures', () => {
    expect(suspectTest([att('groq/a', live('1')), att('groq/a', live('2'))])).toBeNull();
    expect(
      suspectTest([
        att('groq/a', live('1')),
        att('groq/b', "AssertionError: expected undefined to be 'function'"),
      ]),
    ).toBeNull();
  });

  it('ignores crashes and import errors: those are the code, not the test', () => {
    const crash =
      'Error: Failed to load url ./count.js (resolved id: ./count.js) in /w/src/cli.js. Does the file exist?';
    expect(suspectTest([att('groq/a', crash), att('groq/b', crash)])).toBeNull();
    const typeErr =
      "TypeError: Cannot destructure property 'stdout' of '(intermediate value)' as it is undefined.";
    expect(suspectTest([att('groq/a', typeErr), att('groq/b', typeErr)])).toBeNull();
  });
});

import { describeDecision } from '../src/loop/tick.ts';

describe('decision text', () => {
  it('does not nest "sleeping until" when the reason came from a stored next_wake_reason', () => {
    const until = Date.parse('2026-12-14T16:30:00Z');
    const stored = 'sleeping until 2026-12-14T16:30:00.000Z: reached 80 ticks tonight';
    expect(describeDecision({ kind: 'sleep', until, reason: stored } as never)).toBe(
      'sleeping until 2026-12-14T16:30:00.000Z: reached 80 ticks tonight',
    );
  });
});
