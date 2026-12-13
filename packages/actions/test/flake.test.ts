import { describe, expect, it } from 'vitest';
import { fileOf, flakeVerdict } from '../src/stages/test.ts';

const own = ['tests/acceptance/streaks.test.ts'];
const reg = 'tests/acceptance/habits.test.ts > lists habits';
const mine = 'tests/acceptance/streaks.test.ts > counts across midnight';

describe('flaky tests', () => {
  it('names the file of a failed test', () => {
    expect(fileOf(mine)).toBe('tests/acceptance/streaks.test.ts');
  });

  it('a regression test that passes on rerun is flaky and does not block the story', () => {
    expect(flakeVerdict([reg], [], own)).toEqual({ passed: true, flaky: [reg] });
  });

  it("the story's own test passing only on rerun is not a pass", () => {
    expect(flakeVerdict([mine], [], own)).toEqual({ passed: false, flaky: [mine] });
  });

  it('a test that fails twice is a real failure', () => {
    expect(flakeVerdict([reg, mine], [mine], own)).toEqual({ passed: false, flaky: [reg] });
  });

  it('a rerun that produced no report is a failure', () => {
    expect(flakeVerdict([reg], null, own)).toEqual({ passed: false, flaky: [] });
  });
});
