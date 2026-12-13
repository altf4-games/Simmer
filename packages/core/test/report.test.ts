import { describe, expect, it } from 'vitest';
import { emptyLedger, recordModelListCheck } from '../src/ledger/index.ts';
import { appendLesson, renderReport } from '../src/report.ts';
import { emptyState } from '../src/state.ts';
import { failed, story } from './fixtures.ts';
import { handle, shippedRegistry } from './helpers.ts';

describe('morning report', () => {
  it('leads with what is not finished, lists provider removals, ends with the disclosure', () => {
    const ledger = emptyLedger();
    recordModelListCheck(
      ledger,
      handle(shippedRegistry(), 'groq/qwen/qwen3.8-27b'),
      false,
      Date.parse('2026-12-13T20:00:00Z'),
    );
    const win = {
      ...failed('groq/openai/gpt-oss-120b', 'first'),
      result: 'pass' as const,
      commit: 'abcdef1234',
      at: '2026-12-13T20:00:00Z',
    };
    const stories = [
      story('S01', { status: 'passed', attempts: [win] }),
      story('S02', {
        status: 'parked',
        park_reason: 'every rung of the ladder failed',
        attempts: [{ ...failed('groq/openai/gpt-oss-20b', 'first'), at: '2026-12-13T21:00:00Z' }],
      }),
      story('S03', { depends_on: ['S02'] }),
    ];
    const md = renderReport({
      stories,
      ledger,
      state: emptyState(),
      night: '2026-12-13',
      now: '2026-12-14T01:30:00Z',
      etaLine: '1 story left: 1 night',
      timezone: 'Asia/Kolkata',
    });
    expect(md.indexOf('## Not finished')).toBeLessThan(md.indexOf('## Finished'));
    expect(md).toMatch(/1 of 3 stories pass/);
    expect(md).toMatch(/\*\*S02 Story S02\*\*: parked\. every rung/);
    expect(md).toMatch(/S03 Story S03: waiting on parked S02/);
    expect(md).toMatch(/2 attempts, 1 passed/);
    expect(md).toMatch(/No money was spent/);
    expect(md).toMatch(/qwen3\.8-27b is \*\*probably removed.*missing from the model list/);
    expect(md).toMatch(/## AI-assistance disclosure/);
    expect(md).toMatch(/S01 Story S01 \(1 attempt, groq\/openai\/gpt-oss-120b, abcdef1\)/);
  });

  it('progress notes keep the newest lines', () => {
    let p = '';
    for (let i = 0; i < 70; i++) p = appendLesson(p, `lesson ${i}`);
    expect(p).toMatch(/- lesson 69\n$/);
    expect(p).not.toMatch(/- lesson 9\n/);
  });
});
