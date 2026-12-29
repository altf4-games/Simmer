import type { Config } from '../config.ts';
import { ladderRungs } from '../loop/ladder.ts';
import { eligible } from '../loop/router.ts';
import type { Registry } from '../registry/schema.ts';
import type { Rung, Story } from '../stories.ts';
import { DAY, HOUR, iso, nextMidnight } from '../time.ts';
import type { Capacity } from './capacity.ts';
import { logNormal, mulberry32, quantile } from './rng.ts';
import type { Velocity } from './velocity.ts';

export type ConfidenceLabel = 'low' | 'medium' | 'high';

export interface EstimateInput {
  stories: Story[];
  velocity: Velocity;
  capacity: Capacity;
  config: Config;
  now: number;
  /** Tokens still available today across the tier (from the ledger). Defaults to a full day. */
  tokensLeftToday?: number;
  /** Instant the daily allowance next resets. Defaults to next UTC midnight. */
  nextReset?: number;
  /** Wall-clock minutes one attempt takes end to end (generate + test + publish). Assumption. */
  minutesPerAttempt?: number;
  /** Price per attempt token for paid rungs, USD per token, worst and typical. */
  paidUsdPerToken?: { low: number; high: number } | null;
  samples?: number;
  seed?: number;
}

export interface Estimate {
  storiesLeft: number;
  p50Finish: number | null;
  p80Finish: number | null;
  nightsP50: number | null;
  nightsP80: number | null;
  /** Expected share of remaining stories that end parked. */
  parkRate: number;
  confidence: ConfidenceLabel;
  confidenceText: string;
  usd: { low: number; high: number; cap: number } | null;
  /** Story ids likely (P50) to pass by the end of the first night. */
  firstNight: string[];
  tokensP50: number;
  assumptions: string[];
}

export function confidenceOf(
  n: number,
  usesGuesses: boolean,
  preflight: boolean,
): { label: ConfidenceLabel; text: string } {
  if (preflight || n < 3) return { label: 'low', text: 'low confidence (no measurements yet)' };
  if (n < 20 || usesGuesses)
    return { label: 'medium', text: `medium confidence (${n} attempts measured)` };
  return { label: 'high', text: `high confidence (${n} attempts measured)` };
}

/** Topological order of remaining work, file order as tie-break. */
function order(stories: Story[]): Story[] {
  const remaining = stories.filter((s) => s.status === 'pending' || s.status === 'in_progress');
  const done = new Set(
    stories.filter((s) => s.status === 'passed' || s.status === 'split').map((s) => s.id),
  );
  const out: Story[] = [];
  const pool = [...remaining];
  let guard = 0;
  while (pool.length && guard++ < 10_000) {
    const i = pool.findIndex((s) =>
      s.depends_on.every(
        (d) =>
          done.has(d) ||
          !stories.some(
            (x) => x.id === d && (x.status === 'pending' || x.status === 'in_progress'),
          ),
      ),
    );
    const pick = pool.splice(i === -1 ? 0 : i, 1)[0]!;
    out.push(pick);
    done.add(pick.id);
  }
  return out;
}

/**
 * Monte Carlo over the ladder (a Markov chain: each rung passes with its own probability) and
 * over reset epochs (when the day's tokens are spent the clock jumps to the next reset).
 */
export function estimate(input: EstimateInput): Estimate {
  const samples = input.samples ?? 400;
  const rng = mulberry32(input.seed ?? 12345);
  const work = order(input.stories);
  const rungs = ladderRungs(input.config);
  const minutes = input.minutesPerAttempt ?? 4;
  const perDayTicks = input.config.caps.max_ticks_per_night;
  const minuteSigma = input.velocity.n === 0 ? 0.6 : input.velocity.n < 10 ? 0.4 : 0.25;
  const capacity = Math.max(0, input.capacity.tokensPerDay);
  const preflight = input.velocity.n === 0;
  const conf = confidenceOf(input.velocity.n, input.capacity.usesGuesses, preflight);
  const assumptions: string[] = [];
  if (input.capacity.usesGuesses)
    assumptions.push('some provider limits are registry priors or guesses, not learned values');
  if (input.velocity.n < 3)
    assumptions.push(
      'tokens per attempt and pass rates are priors (illustrative), not measurements',
    );
  assumptions.push(`about ${minutes} minutes per attempt end to end (assumption: measure it)`);

  if (work.length === 0) {
    return {
      storiesLeft: 0,
      p50Finish: input.now,
      p80Finish: input.now,
      nightsP50: 0,
      nightsP80: 0,
      parkRate: 0,
      confidence: conf.label,
      confidenceText: conf.text,
      usd: null,
      firstNight: [],
      tokensP50: 0,
      assumptions,
    };
  }
  if (capacity <= 0) {
    return {
      storiesLeft: work.length,
      p50Finish: null,
      p80Finish: null,
      nightsP50: null,
      nightsP80: null,
      parkRate: 0,
      confidence: 'low',
      confidenceText: 'low confidence (no usable provider capacity: add a key or change policy)',
      usd: null,
      firstNight: [],
      tokensP50: 0,
      assumptions,
    };
  }

  const finishes: number[] = [];
  const tokenTotals: number[] = [];
  const usdTotals: number[] = [];
  let parkedTotal = 0;
  const firstNightCount = new Map<string, number>();
  const firstMorning = input.nextReset ?? nextMidnight(input.now, 'UTC');

  for (let s = 0; s < samples; s++) {
    // Perturb capacity +/-20% per sample (limits move without notice).
    const capMul = 0.8 + rng() * 0.4;
    // Until measured, minutes per attempt and pass rates are guesses: vary them per sample, more
    // widely the less is known, so a low-confidence range is visibly wide rather than precise.
    const minsThis = logNormal(rng, minutes, minuteSigma);
    const passMul = input.velocity.n >= 10 ? 1 : 0.65 + rng() * 0.55;
    const dayCap = capacity * capMul;
    let t = input.now;
    let left = Math.min(dayCap, input.tokensLeftToday ?? dayCap);
    let ticksLeft = perDayTicks;
    let reset = input.nextReset ?? nextMidnight(input.now, 'UTC');
    let tokens = 0;
    let usd = 0;
    for (const story of work) {
      const v = input.velocity.tokens[story.size_class];
      const round = story.attempts.slice(story.retry_from).filter((a) => a.result !== 'error');
      const startRung = rungs.findIndex((r) => !round.some((a) => a.rung === r));
      let passed = false;
      for (let k = Math.max(0, startRung); k < rungs.length && !passed; k++) {
        const rung = rungs[k] as Rung;
        const need = logNormal(rng, v.median, v.sigma);
        // Jump over reset epochs until this attempt fits.
        let hops = 0;
        while ((left < need || ticksLeft <= 0) && hops++ < 400) {
          t = Math.max(t, reset);
          reset = t + DAY;
          left = dayCap;
          ticksLeft = perDayTicks;
        }
        left -= need;
        ticksLeft -= 1;
        tokens += need;
        t += minsThis * 60_000;
        if ((rung === 'cheap_paid' || rung === 'strong_paid') && input.paidUsdPerToken) {
          usd +=
            need *
            (input.paidUsdPerToken.low +
              rng() * (input.paidUsdPerToken.high - input.paidUsdPerToken.low));
        }
        const p = Math.min(0.97, (input.velocity.pass[rung]?.p ?? 0.4) * passMul);
        passed = rng() < p;
      }
      if (!passed) parkedTotal++;
      else if (t <= firstMorning)
        firstNightCount.set(story.id, (firstNightCount.get(story.id) ?? 0) + 1);
    }
    finishes.push(t);
    tokenTotals.push(tokens);
    usdTotals.push(usd);
  }
  finishes.sort((a, b) => a - b);
  tokenTotals.sort((a, b) => a - b);
  usdTotals.sort((a, b) => a - b);
  const p50 = quantile(finishes, 0.5);
  const p80 = quantile(finishes, 0.8);
  const nights = (f: number) => Math.max(1, Math.ceil((f - input.now) / DAY - 1e-9));
  const paidOn = input.config.policy !== 'free_only' && !!input.paidUsdPerToken;
  return {
    storiesLeft: work.length,
    p50Finish: Math.round(p50),
    p80Finish: Math.round(p80),
    nightsP50: p50 - input.now < 12 * HOUR ? 1 : nights(p50),
    nightsP80: p80 - input.now < 12 * HOUR ? 1 : nights(p80),
    parkRate: parkedTotal / (samples * work.length),
    confidence: conf.label,
    confidenceText: conf.text,
    usd: paidOn
      ? {
          low: quantile(usdTotals, 0.1),
          high: quantile(usdTotals, 0.9),
          cap: input.config.budget.total_usd,
        }
      : null,
    firstNight: work
      .filter((w) => (firstNightCount.get(w.id) ?? 0) / samples >= 0.5)
      .map((w) => w.id),
    tokensP50: Math.round(quantile(tokenTotals, 0.5)),
    assumptions,
  };
}

/**
 * What one attempt token costs on the paid models this setup may use, as a range: the cheapest
 * model with little output to the dearest with a lot. Null when no paid model can run.
 */
export function paidTokenPrice(
  registry: Registry,
  config: Config,
  keysPresent: string[],
): { low: number; high: number } | null {
  if (config.policy === 'free_only') return null;
  const prices = eligible(registry, config, {
    tier: 'implementer',
    kinds: ['paid_api'],
    tokens: 0,
    minStrength: 0,
    preferStrongest: false,
    keysPresent,
  }).refs.flatMap((r) => r.model.price_usd_per_mtok ?? []);
  if (!prices.length) return null;
  const mix = (p: { input: number; output: number }, out: number) =>
    (p.input * (1 - out) + p.output * out) / 1_000_000;
  return {
    low: Math.min(...prices.map((p) => mix(p, 0.1))),
    high: Math.max(...prices.map((p) => mix(p, 0.5))),
  };
}

/** One honest line for the CLI. Always a range and a confidence label. */
export function formatEstimate(e: Estimate, tz: string): string {
  if (e.storiesLeft === 0) return 'Nothing left to build.';
  if (e.p50Finish === null || e.p80Finish === null) return `Cannot estimate: ${e.confidenceText}.`;
  const fmt = (t: number) =>
    new Intl.DateTimeFormat('en-GB', {
      timeZone: tz,
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(t));
  const nights =
    e.nightsP50 === e.nightsP80
      ? `${e.nightsP50} night${e.nightsP50 === 1 ? '' : 's'}`
      : `${e.nightsP50} to ${e.nightsP80} nights`;
  const money = e.usd
    ? `, $${e.usd.low.toFixed(2)} to $${e.usd.high.toFixed(2)} (cap $${e.usd.cap.toFixed(2)})`
    : '';
  const park =
    e.parkRate >= 0.05
      ? ` About ${Math.round(e.parkRate * 100)}% of stories may be parked for you to finish.`
      : '';
  return `${e.storiesLeft} stories left: ${nights}${money}, likely done between ${fmt(e.p50Finish)} (P50) and ${fmt(e.p80Finish)} (P80). ${e.confidenceText[0]!.toUpperCase()}${e.confidenceText.slice(1)}.${park}`;
}

export function etaPoint(e: Estimate, now: number) {
  return {
    at: iso(now),
    p50_finish: e.p50Finish === null ? null : iso(e.p50Finish),
    p80_finish: e.p80Finish === null ? null : iso(e.p80Finish),
    nights_p50: e.nightsP50,
    nights_p80: e.nightsP80,
    usd_low: e.usd?.low ?? null,
    usd_high: e.usd?.high ?? null,
    confidence: e.confidence,
    stories_left: e.storiesLeft,
  };
}
