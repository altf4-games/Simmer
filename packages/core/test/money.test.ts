import { describe, expect, it } from 'vitest';
import { Config } from '../src/config.ts';
import {
  actualUsd,
  checkBudget,
  emptyLedger,
  reserve,
  settle,
  spend,
  worstCaseUsd,
} from '../src/ledger/index.ts';

const price = { input: 3, output: 15 }; // illustrative numbers for tests only, not real prices
const budget = Config.parse({
  policy: 'paid_only',
  budget: { per_night_usd: 1, total_usd: 3, per_story_usd: 0.5 },
}).budget;
const ctx = { night: '2026-12-13', story: 'S01' };

describe('cost arithmetic', () => {
  it('worst case uses the full max output', () => {
    expect(worstCaseUsd(price, 10_000, 8_000)).toBeCloseTo(0.03 + 0.12, 10);
    expect(actualUsd(price, 10_000, 1_000)).toBeCloseTo(0.045, 10);
  });
});

describe('budget gate', () => {
  it('$0 budget refuses every paid call', () => {
    const zero = Config.parse({}).budget;
    expect(checkBudget(emptyLedger(), zero, ctx, 0.0001)).toMatchObject({
      ok: false,
      stopNight: true,
    });
  });
  it('refuses when the worst case would cross a cap', () => {
    expect(checkBudget(emptyLedger(), budget, ctx, 0.6)).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/per-story/),
    });
  });
  it('unknown cost is refused', () => {
    expect(checkBudget(emptyLedger(), budget, ctx, Number.NaN)).toMatchObject({ ok: false });
  });
  it('unsettled reservations count (a crash mid-call cannot hide spend)', () => {
    const l = emptyLedger();
    reserve(l, {
      id: 'a1',
      at: '2026-12-13T20:00:00Z',
      provider: 'anthropic',
      model: 'm',
      story: 'S01',
      night: ctx.night,
      usd: 0.4,
    });
    expect(spend(l, ctx.night, 'S01').night).toBeCloseTo(0.4);
    settle(l, 'a1', 0.1, '2026-12-13T20:00:05Z');
    expect(spend(l, ctx.night, 'S01').night).toBeCloseTo(0.1);
  });
});

describe('adversarial: denial of wallet', () => {
  function loop(maxIterations: number, perCallWorst: number, perCallActual: number) {
    const l = emptyLedger();
    let calls = 0;
    let stopped: string | null = null;
    for (let i = 0; i < maxIterations; i++) {
      const story = `S${String(i % 40).padStart(2, '0')}`; // spread across stories to dodge per-story caps
      const d = checkBudget(l, budget, { night: ctx.night, story }, perCallWorst);
      if (!d.ok) {
        if (d.stopNight) {
          stopped = d.reason;
          break;
        }
        continue;
      }
      reserve(l, {
        id: `c${i}`,
        at: '2026-12-13T20:00:00Z',
        provider: 'anthropic',
        model: 'm',
        story,
        night: ctx.night,
        usd: d.worstCase,
      });
      settle(l, `c${i}`, perCallActual, '2026-12-13T20:00:01Z');
      calls++;
    }
    return { spent: spend(l, ctx.night, null).night, calls, stopped };
  }

  it('a runaway retry loop never exceeds the cap and stops at 80%', () => {
    const r = loop(10_000, 0.05, 0.05);
    expect(r.spent).toBeLessThanOrEqual(budget.per_night_usd);
    expect(r.spent).toBeGreaterThanOrEqual(0.8 * budget.per_night_usd - 0.05);
    expect(r.stopped).toMatch(/80%/);
  });

  it('a prompt-injected "keep going" cannot raise the cap: the gate never reads model output', () => {
    // Model output is not an input to checkBudget at all; the only inputs are ledger, budget, ids
    // and price arithmetic. We simulate an attacker making every call as expensive as allowed.
    const r = loop(10_000, 0.2, 0.2);
    expect(r.spent).toBeLessThanOrEqual(budget.per_night_usd);
  });

  it('a slow drip of tiny calls is still capped', () => {
    const r = loop(100_000, 0.001, 0.001);
    expect(r.spent).toBeLessThanOrEqual(budget.per_night_usd);
    expect(r.stopped).not.toBeNull();
  });
});
