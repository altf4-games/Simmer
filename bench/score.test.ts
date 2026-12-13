import { describe, expect, it } from 'vitest';
import { type RunResult, score, toMarkdown } from './score.ts';

const run = (model: string, passed: number, tokens: number, malformed = 0): RunResult => ({
  brief: 'cli-wordcount',
  worker: 'thin',
  model,
  run: 1,
  stories: 3,
  passed,
  firstTryPasses: passed,
  attempts: 4,
  malformed,
  blocked: 0,
  rateLimited: 0,
  tokensIn: tokens * 0.8,
  tokensOut: tokens * 0.2,
  wallMs: 1000,
});

describe('bake-off scoring', () => {
  it('ranks by passes per 100K tokens, not by raw pass rate', () => {
    const s = score([run('big', 3, 300_000), run('small', 2, 50_000)]);
    expect(s.map((x) => x.model)).toEqual(['small', 'big']);
    expect(s[0]!.passesPer100k).toBeCloseTo(4);
    expect(s[1]!.passesPer100k).toBeCloseTo(1);
  });

  it('breaks ties on the malformed-output rate', () => {
    const s = score([run('sloppy', 2, 100_000, 3), run('tidy', 2, 100_000, 0)]);
    expect(s.map((x) => x.model)).toEqual(['tidy', 'sloppy']);
  });

  it('aggregates several runs of one model', () => {
    const s = score([run('m', 3, 100_000), { ...run('m', 1, 100_000), run: 2 }]);
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ runs: 2, passRate: 4 / 6, tokens: 200_000 });
    expect(toMarkdown(s)).toContain('| thin | m | 2 | 67% |');
  });
});
