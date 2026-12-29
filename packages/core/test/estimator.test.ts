import { describe, expect, it } from 'vitest';
import { emptyLedger } from '../src/ledger/index.ts';
import {
  confidenceOf,
  dailyCapacity,
  estimate,
  formatEstimate,
  logNormal,
  mulberry32,
  observations,
  paidTokenPrice,
  velocity,
} from '../src/estimator/index.ts';
import type { Story } from '../src/stories.ts';
import { DAY } from '../src/time.ts';
import { config, story } from './fixtures.ts';
import { shippedRegistry } from './helpers.ts';

const T0 = Date.parse('2026-12-13T16:30:00Z'); // 22:00 IST
const reg = shippedRegistry();

function stories(n: number, size: Story['size_class'] = 'S'): Story[] {
  return Array.from({ length: n }, (_, i) =>
    story(`S${String(i + 1).padStart(2, '0')}`, {
      size_class: size,
      depends_on: i > 0 ? [`S${String(i).padStart(2, '0')}`] : [],
    }),
  );
}

describe('confidence labels', () => {
  it('pre-flight is always low', () => expect(confidenceOf(50, false, true).label).toBe('low'));
  it('labels by attempts measured', () => {
    expect(confidenceOf(2, false, false).text).toBe('low confidence (no measurements yet)');
    expect(confidenceOf(10, false, false).text).toBe('medium confidence (10 attempts measured)');
    expect(confidenceOf(40, false, false).label).toBe('high');
    expect(confidenceOf(40, true, false).label).toBe('medium');
  });
});

describe('capacity from learned limits', () => {
  it('Groq: min(TPD, RPD x tokens, TPM x minutes) per model, minus margin', () => {
    const c = dailyCapacity(reg, emptyLedger(), config(), ['groq'], 5000, 8 * 60);
    expect(c.models).toHaveLength(3);
    // TPD 200K is the binding limit; 12% safety margin.
    expect(c.models[0]?.tokensPerDay).toBe(176_000);
    expect(c.models[0]?.basis).toBe('TPD');
    expect(c.usesGuesses).toBe(true); // nothing learned yet
  });
  it('no keys, no capacity', () => {
    expect(dailyCapacity(reg, emptyLedger(), config(), [], 5000, 480).tokensPerDay).toBe(0);
  });
});

describe('estimate', () => {
  const cap = (tokensPerDay: number) => ({ tokensPerDay, models: [], usesGuesses: false });

  it('pre-flight: a range in nights, low confidence, and a first-night slice', () => {
    const e = estimate({
      stories: stories(25),
      velocity: velocity([]),
      capacity: cap(176_000),
      config: config(),
      now: T0,
    });
    expect(e.confidence).toBe('low');
    expect(e.nightsP80!).toBeGreaterThanOrEqual(e.nightsP50!);
    expect(e.p80Finish!).toBeGreaterThanOrEqual(e.p50Finish!);
    expect(e.nightsP50!).toBeGreaterThan(1);
    expect(formatEstimate(e, 'Asia/Kolkata')).toMatch(/nights?.*P50.*P80.*Low confidence/);
    expect(e.firstNight.length).toBeGreaterThan(0);
    expect(e.firstNight.length).toBeLessThan(25);
  });

  it('more capacity finishes sooner; more stories finish later', () => {
    const v = velocity([]);
    const a = estimate({
      stories: stories(20),
      velocity: v,
      capacity: cap(200_000),
      config: config(),
      now: T0,
    });
    const b = estimate({
      stories: stories(20),
      velocity: v,
      capacity: cap(800_000),
      config: config(),
      now: T0,
    });
    const c = estimate({
      stories: stories(40),
      velocity: v,
      capacity: cap(800_000),
      config: config(),
      now: T0,
    });
    expect(b.p50Finish!).toBeLessThan(a.p50Finish!);
    expect(c.p50Finish!).toBeGreaterThan(b.p50Finish!);
  });

  it('no capacity: says so instead of inventing a date', () => {
    const e = estimate({
      stories: stories(3),
      velocity: velocity([]),
      capacity: cap(0),
      config: config(),
      now: T0,
    });
    expect(e.p50Finish).toBeNull();
    expect(formatEstimate(e, 'UTC')).toMatch(/Cannot estimate/);
  });

  it('nothing left', () => {
    expect(
      estimate({
        stories: [story('S01', { status: 'passed' })],
        velocity: velocity([]),
        capacity: cap(1),
        config: config(),
        now: T0,
      }).storiesLeft,
    ).toBe(0);
  });

  it('shows a cost range and cap when paid rungs are on', () => {
    const c = config({ policy: 'free_first', budget: { per_night_usd: 2, total_usd: 10 } });
    const e = estimate({
      stories: stories(10),
      velocity: velocity([]),
      capacity: cap(500_000),
      config: c,
      now: T0,
      paidUsdPerToken: { low: 3e-6, high: 15e-6 },
    });
    expect(e.usd).not.toBeNull();
    expect(e.usd!.high).toBeGreaterThanOrEqual(e.usd!.low);
    expect(formatEstimate(e, 'UTC')).toMatch(/\$.* to \$.*\(cap \$10\.00\)/);
  });

  it('is deterministic for the same seed', () => {
    const args = {
      stories: stories(8),
      velocity: velocity([]),
      capacity: cap(300_000),
      config: config(),
      now: T0,
      seed: 7,
    };
    expect(estimate(args)).toEqual(estimate(args));
  });

  it('uses measured velocity once there are observations', () => {
    const measured = stories(3).map((s) => ({
      ...s,
      status: 'passed' as const,
      attempts: [
        {
          run: 'r',
          model: 'groq/x',
          rung: 'first' as const,
          tokens_in: 4000,
          tokens_out: 1000,
          usd: 0,
          result: 'pass' as const,
          tests_failed: [],
          failure_excerpt: null,
          error_kind: null,
          commit: 'c',
        },
      ],
    }));
    const v = velocity(observations(measured));
    expect(v.tokens.S.median).toBe(5000);
    expect(v.tokens.S.n).toBe(3);
    expect(v.pass.first!.p).toBeGreaterThan(0.45);
  });
});

describe('cost range', () => {
  const paid = {
    policy: 'paid_only',
    budget: { per_night_usd: 5, total_usd: 20, per_story_usd: 2 },
  };
  it('is absent on free_only, and without a paid key', () => {
    expect(paidTokenPrice(reg, config(), ['anthropic'])).toBeNull();
    expect(paidTokenPrice(reg, config(paid), ['groq'])).toBeNull();
  });
  it('shows a range and the cap when a paid model can run', () => {
    const c = config(paid);
    const e = estimate({
      stories: stories(3),
      velocity: velocity([]),
      capacity: { tokensPerDay: 1_000_000, models: [], usesGuesses: false },
      config: c,
      now: 0,
      paidUsdPerToken: paidTokenPrice(reg, c, ['anthropic']),
    });
    expect(e.usd!.low).toBeGreaterThan(0);
    expect(e.usd!.high).toBeGreaterThan(e.usd!.low);
    expect(formatEstimate(e, 'UTC')).toMatch(/\$\d+\.\d\d to \$\d+\.\d\d \(cap \$20\.00\)/);
  });
});

/**
 * Calibration (CLAUDE.md §8 acceptance bar): replay synthetic runs from a known "true" process.
 * After 10 attempts are observed, the estimate's P80 must contain the actual finish in >= 80%
 * of replays.
 */
describe('calibration on replayed runs', () => {
  it('P80 contains the actual finish in at least 80% of replays after 10 attempts', () => {
    const world = mulberry32(2026);
    const replays = 60;
    let covered = 0;
    for (let r = 0; r < replays; r++) {
      // A different true world per replay.
      const trueTokens = 6_000 + world() * 30_000;
      const trueSigma = 0.25 + world() * 0.35;
      const truePass = 0.25 + world() * 0.5;
      const capacityPerDay = 120_000 + world() * 400_000;
      const n = 20 + Math.floor(world() * 15);
      const minutes = 4;
      const cfg = config();
      const rungs = ['first', 'retry_same', 'stronger_free'] as const;

      // Simulate the true run; record attempts and the finish time.
      const all = stories(n);
      let t = T0;
      let left = capacityPerDay;
      let reset = T0 + DAY;
      let attemptsSeen = 0;
      let snapshot: { stories: Story[]; now: number; left: number; reset: number } | null = null;
      for (const s of all) {
        for (let k = 0; k < rungs.length; k++) {
          if (attemptsSeen === 10 && !snapshot)
            snapshot = { stories: structuredClone(all), now: t, left, reset };
          // One request can never exceed a day's allowance (it would be refused as too large).
          const need = Math.min(logNormal(world, trueTokens, trueSigma), capacityPerDay * 0.9);
          while (left < need) {
            t = Math.max(t, reset);
            reset = t + DAY;
            left = capacityPerDay;
          }
          left -= need;
          t += minutes * 60_000;
          attemptsSeen++;
          const pass = world() < truePass;
          s.attempts.push({
            run: 'r',
            model: 'm',
            rung: rungs[k]!,
            tokens_in: Math.round(need * 0.8),
            tokens_out: Math.round(need * 0.2),
            usd: 0,
            result: pass ? 'pass' : 'fail',
            tests_failed: [],
            failure_excerpt: null,
            error_kind: null,
            commit: null,
          });
          if (pass) break;
        }
        s.status = s.attempts.some((a) => a.result === 'pass') ? 'passed' : 'parked';
      }
      if (!snapshot) continue;
      // Stories finished at snapshot time keep their status; the rest are pending with the
      // attempts made so far.
      const snapStories = snapshot.stories;
      const e = estimate({
        stories: snapStories,
        velocity: velocity(observations(snapStories)),
        capacity: { tokensPerDay: capacityPerDay, models: [], usesGuesses: false },
        config: cfg,
        now: snapshot.now,
        tokensLeftToday: snapshot.left,
        nextReset: snapshot.reset,
        minutesPerAttempt: minutes,
        samples: 300,
        seed: r,
      });
      if (e.p80Finish !== null && t <= e.p80Finish) covered++;
    }
    expect(covered / replays).toBeGreaterThanOrEqual(0.8);
  });
});
