import { describe, expect, it } from 'vitest';
import { EDIT_FORMAT_INSTRUCTIONS } from '../src/edits/format.ts';
import { parkRequest } from '../src/edits/park.ts';
import { nextStep } from '../src/loop/ladder.ts';
import { config, failed, story } from './fixtures.ts';

const parked = (
  model: string,
  rung: Parameters<typeof failed>[1],
  reason = 'tests contradict',
) => ({
  ...failed(model, rung),
  result: 'parked' as const,
  failure_excerpt: `PARK: ${reason}`,
});

describe('PARK: the model may say a story cannot be done', () => {
  it('is offered in the edit format, with "do not game the tests"', () => {
    expect(EDIT_FORMAT_INSTRUCTIONS).toMatch(/PARK: /);
    expect(EDIT_FORMAT_INSTRUCTIONS).toMatch(/special-case/);
  });

  it('is recognised only as a whole answer, not inside edits', () => {
    expect(parkRequest('PARK: the two tests expect different totals for the same input')).toBe(
      'the two tests expect different totals for the same input',
    );
    expect(parkRequest('\n  park:   needs network access\n')).toBe('needs network access');
    expect(
      parkRequest('FILE: a.ts\n<<<<<<< SEARCH\nPARK: x\n=======\ny\n>>>>>>> REPLACE'),
    ).toBeNull();
    expect(parkRequest('Sure! Here is the code')).toBeNull();
    expect(parkRequest('PARK:')).toBeNull();
  });

  it('caps the reason and strips key-shaped strings', () => {
    const r = parkRequest(`PARK: ${'x'.repeat(1000)}`)!;
    expect(r.length).toBeLessThanOrEqual(300);
    expect(
      parkRequest(`PARK: use key ${['sk', 'ant', 'api03'].join('-')}-${'A'.repeat(44)}`),
    ).not.toMatch(/sk-ant-api03-A{10}/);
  });

  it('one PARK moves up the ladder with the reason; two models agreeing parks the story', () => {
    const c = config();
    let s = story('S01', { attempts: [parked('groq/a', 'first')] });
    expect(nextStep(s, c)).toMatchObject({ action: 'attempt', feedFailure: true });
    s = { ...s, attempts: [...s.attempts, parked('groq/a', 'retry_same')] };
    expect(nextStep(s, c).action).toBe('attempt'); // same model twice is not a second opinion
    s = {
      ...s,
      attempts: [...s.attempts, parked('gemini/b', 'stronger_free', 'needs a paid API')],
    };
    expect(nextStep(s, c)).toEqual({
      action: 'park',
      reason: 'two models said it cannot be done: needs a paid API',
    });
  });
});
