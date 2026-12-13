import { z } from 'zod';
import type { Rung, SizeClass, Story } from '../stories.ts';

/**
 * Priors used before there are measurements. ILLUSTRATIVE ASSUMPTIONS from CLAUDE.md §8 (about 30K
 * tokens per attempt for a typical story, about 1.8 attempts per pass), not measurements. The
 * bake-off replaces them; until then every estimate that uses them is labelled low confidence.
 */
export const PRIOR_TOKENS: Record<SizeClass, number> = {
  XS: 8_000,
  S: 15_000,
  M: 30_000,
  L: 55_000,
};
export const PRIOR_PASS: Partial<Record<Rung, number>> = {
  first: 0.45,
  retry_same: 0.3,
  stronger_free: 0.35,
  cheap_paid: 0.5,
  strong_paid: 0.65,
  subscription: 0.65,
};
/** Weight of the prior in pseudo-observations when blending with measured pass rates. */
const PRIOR_WEIGHT = 4;

export interface ObservedAttempt {
  size: SizeClass;
  model: string;
  rung: Rung;
  tokens: number;
  passed: boolean;
}

export function observations(stories: Story[]): ObservedAttempt[] {
  return stories.flatMap((s) =>
    s.attempts
      .filter((a) => a.result !== 'error')
      .map((a) => ({
        size: s.size_class,
        model: a.model,
        rung: a.rung,
        tokens: a.tokens_in + a.tokens_out,
        passed: a.result === 'pass',
      })),
  );
}

export interface Velocity {
  n: number;
  tokens: Record<SizeClass, { median: number; sigma: number; n: number }>;
  pass: Partial<Record<Rung, { p: number; n: number }>>;
}

const SIZES: SizeClass[] = ['XS', 'S', 'M', 'L'];

/** Blend measurements with priors. Below 3 observations a class keeps the prior with a wide band. */
export function velocity(obs: ObservedAttempt[]): Velocity {
  const tokens = {} as Velocity['tokens'];
  for (const c of SIZES) {
    const xs = obs
      .filter((o) => o.size === c)
      .map((o) => o.tokens)
      .filter((t) => t > 0);
    if (xs.length >= 3) {
      const logs = xs.map(Math.log);
      const mean = logs.reduce((a, b) => a + b, 0) / logs.length;
      const sd = Math.sqrt(
        logs.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, logs.length - 1),
      );
      const sorted = [...xs].sort((a, b) => a - b);
      const med = sorted[Math.floor(sorted.length / 2)]!;
      // Widen with small samples.
      tokens[c] = { median: med, sigma: Math.max(0.2, sd) * (1 + 2 / xs.length), n: xs.length };
    } else {
      // Scale a measured class to this one if we have any measurements at all.
      tokens[c] = { median: PRIOR_TOKENS[c], sigma: 0.7, n: xs.length };
    }
  }
  const pass: Velocity['pass'] = {};
  for (const [rung, prior] of Object.entries(PRIOR_PASS) as [Rung, number][]) {
    const xs = obs.filter((o) => o.rung === rung);
    const k = xs.filter((o) => o.passed).length;
    pass[rung] = { p: (k + prior * PRIOR_WEIGHT) / (xs.length + PRIOR_WEIGHT), n: xs.length };
  }
  return { n: obs.length, tokens, pass };
}

export const VelocityFile = z.object({
  updated_at: z.string(),
  attempts_observed: z.number().int().nonnegative(),
  tokens_per_attempt: z.record(z.string(), z.object({ median: z.number(), n: z.number().int() })),
  pass_rate_by_rung: z.record(z.string(), z.object({ p: z.number(), n: z.number().int() })),
  note: z.string(),
});
export type VelocityFile = z.infer<typeof VelocityFile>;

export function velocityFile(v: Velocity, now: string): VelocityFile {
  return {
    updated_at: now,
    attempts_observed: v.n,
    tokens_per_attempt: Object.fromEntries(
      Object.entries(v.tokens).map(([k, t]) => [k, { median: Math.round(t.median), n: t.n }]),
    ),
    pass_rate_by_rung: Object.fromEntries(
      Object.entries(v.pass).map(([k, x]) => [k, { p: Math.round(x.p * 1000) / 1000, n: x.n }]),
    ),
    note: 'Classes or rungs with n < 3 still lean on priors (CLAUDE.md §8); estimates using them are low confidence.',
  };
}
