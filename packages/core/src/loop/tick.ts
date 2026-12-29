import type { Config } from '../config.ts';
import { checkBudget, worstCaseUsd } from '../ledger/money.ts';
import type { Ledger } from '../ledger/schema.ts';
import { limitsFor } from '../registry/limits.ts';
import type { ModelRef } from '../registry/load.ts';
import type { Registry } from '../registry/schema.ts';
import type { State } from '../state.ts';
import { blockedByParked, nextStory, type Rung, type Story } from '../stories.ts';
import { iso, localParts, nightOf, zonedTimeToInstant } from '../time.ts';
import { nextStep } from './ladder.ts';
import { paidInputTokens, requestBudget } from './prompt.ts';
import { route } from './router.ts';

export type TickDecision =
  | { kind: 'stopped'; reason: string }
  | { kind: 'sleep'; until: number; reason: string }
  | { kind: 'done' }
  | { kind: 'blocked'; reason: string }
  | { kind: 'split'; story: Story }
  | { kind: 'park'; story: Story; reason: string }
  | {
      kind: 'attempt';
      story: Story;
      ref: ModelRef;
      rung: Rung;
      maxOutput: number;
      maxPrompt: number;
      feedFailure: boolean;
    };

/** Rough prompt sizes by story size class, used for routing before the prompt is built. */
export const PROMPT_TOKENS_BY_SIZE: Record<Story['size_class'], number> = {
  XS: 2_500,
  S: 4_000,
  M: 8_000,
  L: 16_000,
};

export interface TickInput {
  state: State;
  stories: Story[];
  ledger: Ledger;
  registry: Registry;
  config: Config;
  keysPresent: string[];
  now: number;
}

function minutesOf(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number) as [number, number];
  return h * 60 + m;
}

/** True when local time is inside [start, end), wrapping past midnight. */
export function inWindow(now: number, tz: string, start: string, end: string): boolean {
  const p = localParts(now, tz);
  const t = p.hour * 60 + p.minute;
  const s = minutesOf(start);
  const e = minutesOf(end);
  return s <= e ? t >= s && t < e : t >= s || t < e;
}

/** Next instant the local clock reads `hhmm`. */
export function nextLocal(now: number, tz: string, hhmm: string): number {
  const p = localParts(now, tz);
  const [h, m] = hhmm.split(':').map(Number) as [number, number];
  const today = zonedTimeToInstant(tz, p.year, p.month, p.day, h, m);
  return today > now ? today : zonedTimeToInstant(tz, p.year, p.month, p.day + 1, h, m);
}

/**
 * Pure decision for one tick. The caller performs it and records the outcome. Order matters:
 * kill switch, wake time, caps, then work.
 */
export function decideTick(input: TickInput): TickDecision {
  const { state, stories, config, now } = input;
  if (state.kill_switch.stopped)
    return { kind: 'stopped', reason: state.kill_switch.reason ?? 'stopped by the user' };
  // A wake time set because the queue was blocked is not a quota wait: look at the queue again
  // (it costs no model call), so a fixed or retried story runs and a still-blocked queue says so
  // instead of counting down hours as if quota were missing.
  const blockedWake = /(?:^|: )blocked\b|depends on parked/.test(state.next_wake_reason ?? '');
  if (state.next_wake && Date.parse(state.next_wake) > now && !blockedWake) {
    return {
      kind: 'sleep',
      until: Date.parse(state.next_wake),
      reason: state.next_wake_reason ?? 'waiting for a reset',
    };
  }
  if (state.counters.nights > config.caps.max_nights)
    return { kind: 'stopped', reason: `reached the cap of ${config.caps.max_nights} nights` };
  if (state.counters.retries_total >= config.caps.max_total_retries) {
    return {
      kind: 'stopped',
      reason: `reached the cap of ${config.caps.max_total_retries} total attempts`,
    };
  }
  // The counter belongs to the night it was counted in. Publish resets it, but only after this
  // decision: without the check, the first wake of a new night slept through that night too.
  const tz = config.schedule.timezone;
  const sameNight = state.night_id === null || state.night_id === nightOf(now, tz);
  if (sameNight && state.counters.ticks_tonight >= config.caps.max_ticks_per_night) {
    return {
      kind: 'sleep',
      until: nextLocal(now, tz, config.schedule.night_starts),
      reason: `reached ${config.caps.max_ticks_per_night} ticks tonight`,
    };
  }

  const story = nextStory(stories);
  if (!story) {
    if (
      stories.every((s) => s.status === 'passed' || s.status === 'split' || s.status === 'parked')
    )
      return { kind: 'done' };
    const waiting = stories.find((s) => s.status === 'pending' && blockedByParked(stories, s));
    return {
      kind: 'blocked',
      reason: waiting
        ? `${waiting.id} depends on parked ${blockedByParked(stories, waiting)}`
        : 'no runnable story',
    };
  }

  const skipped = new Set<Rung>();
  let earliestWait: { until: number; reason: string } | null = null;
  const waitFor = (until: number, reason: string) => {
    if (!earliestWait || until < earliestWait.until) earliestWait = { until, reason };
  };
  const slept = (): TickDecision | null =>
    earliestWait ? { kind: 'sleep', ...(earliestWait as { until: number; reason: string }) } : null;
  let freeWait = false;
  let unavailable: string | null = null;
  const tried = story.attempts.slice(story.retry_from).some((a) => a.result !== 'error');

  // Walk the ladder, skipping rungs with no eligible model at all (e.g. no paid key configured).
  for (let guard = 0; guard < 8; guard++) {
    const step = nextStep(story, config, skipped);
    if (step.action === 'split' || step.action === 'park') {
      // Rungs may have been skipped for lack of a model right now. If one is only resting, wait.
      // If none can ever run and the story had real attempts, its ladder is finished: split or
      // park it so independent stories continue. A story nobody could try is a setup problem.
      const real = nextStep(story, config);
      if (real.action === 'attempt') {
        const sleep = slept();
        if (sleep) return sleep;
        if (!tried)
          return {
            kind: 'blocked',
            reason:
              unavailable ??
              `no eligible model for ${story.id} (check provider keys, policy and privacy settings)`,
          };
        if (step.action === 'park' && unavailable)
          return { kind: 'park', story, reason: `${step.reason} (${unavailable})` };
      }
      return step.action === 'split'
        ? { kind: 'split', story }
        : { kind: 'park', story, reason: step.reason };
    }

    // A free rung is resting and the user chose to wait rather than pay.
    if (freeWait && !step.kinds.includes('free_api') && !paysToSkipWaits(config)) return slept()!;

    const lastModel = [...story.attempts].reverse().find((a) => a.result !== 'error')?.model;
    const tokensGuess = PROMPT_TOKENS_BY_SIZE[story.size_class] + config.caps.max_output_tokens;
    const kinds = step.kinds.filter((k) => {
      if (k !== 'agent_subscription') return true;
      const until = subscriptionOpensAt(config, now);
      if (until === null) return true;
      waitFor(until, 'outside Claude quiet hours');
      return false;
    });
    const decision = route(
      input.registry,
      input.ledger,
      config,
      {
        tier: step.feedFailure ? 'fixer' : 'implementer',
        kinds,
        tokens: Math.min(tokensGuess, 7_000), // small requests first; the generate job fits the prompt to the model
        minStrength: step.minStrength,
        preferStrongest: step.preferStrongest,
        ...(step.rung === 'retry_same' && lastModel ? { sameAs: lastModel } : {}),
        ...(step.rung !== 'retry_same'
          ? {
              avoid: story.attempts
                .slice(story.retry_from)
                .filter((a) => a.result !== 'error' && a.result !== 'pass')
                .map((a) => a.model),
            }
          : {}),
        keysPresent: input.keysPresent,
      },
      now,
    );

    if (decision.kind === 'go') {
      const ref = decision.ref;
      const tpm = limitsFor(ref.provider, ref.model).find((l) => l.name === 'tpm')?.size ?? null;
      const b = requestBudget({
        contextTokens: ref.model.context_tokens,
        tpm,
        modelMaxOutput: ref.model.max_output_tokens,
        capOutput: config.caps.max_output_tokens,
      });
      let maxPrompt = b.maxPrompt;
      if (ref.provider.kind === 'paid_api') {
        const paid = affordablePrompt(input, ref, story.id, b);
        if ('reason' in paid) {
          skipped.add(step.rung);
          unavailable = `paid calls are off: ${paid.reason}`;
          if (paid.until !== null) waitFor(paid.until, unavailable);
          continue;
        }
        maxPrompt = paid.maxPrompt;
      }
      return {
        kind: 'attempt',
        story,
        ref,
        rung: step.rung,
        maxOutput: b.maxOutput,
        maxPrompt,
        feedFailure: step.feedFailure,
      };
    }
    if (decision.kind === 'wait') {
      const free = step.kinds.includes('free_api');
      const reason = decision.reasons[0] ?? 'every usable model is rate limited';
      waitFor(decision.until, reason);
      if (free) freeWait = true;
      // free_first + pay_if_cheaper: try the paid rung now instead of waiting. A retry on a model
      // that rests for long goes to another model: sleep only when every usable one is exhausted.
      const longRetry = step.rung === 'retry_same' && decision.until - now > RETRY_SAME_PATIENCE_MS;
      if ((free && paysToSkipWaits(config)) || longRetry) {
        skipped.add(step.rung);
        continue;
      }
      return slept()!;
    }
    // none: this rung has no eligible model at all. Skip it.
    skipped.add(step.rung);
  }
  return (
    slept() ?? {
      kind: 'blocked',
      reason: 'no eligible model for any rung (check keys and policy)',
    }
  );
}

/** A per-minute refill is worth waiting for to retry on the same model; a daily one is not. */
const RETRY_SAME_PATIENCE_MS = 5 * 60_000;

function paysToSkipWaits(config: Config): boolean {
  return config.policy === 'free_first' && config.wait_vs_pay === 'pay_if_cheaper';
}

/**
 * When the subscription may next run, or null for now. It runs inside `claude.quiet_hours`, and
 * never between `stop_before` and `night_starts`, so the user's morning window stays theirs.
 */
export function subscriptionOpensAt(config: Config, now: number): number | null {
  const { timezone: tz, stop_before, night_starts } = config.schedule;
  const [from, to] = config.claude.quiet_hours;
  const open = (t: number) =>
    inWindow(t, tz, from, to) &&
    (stop_before === night_starts || !inWindow(t, tz, stop_before, night_starts));
  if (open(now)) return null;
  const next = [nextLocal(now, tz, from), nextLocal(now, tz, night_starts)].filter(open);
  return next.length ? Math.min(...next) : nextLocal(now, tz, from);
}

/**
 * The largest prompt whose worst-case cost fits every money cap, or why no paid call can run. The
 * proxy checks again before sending; deciding here keeps the chain from asking it over and over.
 */
function affordablePrompt(
  input: TickInput,
  ref: ModelRef,
  storyId: string,
  b: { maxOutput: number; maxPrompt: number },
): { maxPrompt: number } | { reason: string; until: number | null } {
  const { config, ledger, now } = input;
  const tz = config.schedule.timezone;
  const night = nightOf(now, tz);
  const price = ref.model.price_usd_per_mtok!;
  let last = '';
  for (const share of [1, 0.5, 0.25, 0.125]) {
    const maxPrompt = Math.floor(b.maxPrompt * share);
    if (share < 1 && maxPrompt < 4_000) break;
    const worst = worstCaseUsd(price, paidInputTokens(maxPrompt), b.maxOutput);
    const d = checkBudget(ledger, config.budget, { night, story: storyId }, worst);
    if (d.ok) return { maxPrompt };
    last = d.reason;
  }
  // A new night brings a new per-night budget; the total and per-story ones never come back.
  const fresh = nextLocal(now, tz, '12:00');
  const later = checkBudget(
    ledger,
    config.budget,
    { night: nightOf(fresh, tz), story: storyId },
    worstCaseUsd(price, paidInputTokens(Math.min(b.maxPrompt, 4_000)), b.maxOutput),
  );
  return { reason: last, until: later.ok ? fresh : null };
}

export function describeDecision(d: TickDecision): string {
  switch (d.kind) {
    case 'stopped':
      return `stopped: ${d.reason}`;
    case 'sleep':
      // A stored next_wake_reason is itself a description: do not nest "sleeping until" twice.
      return `sleeping until ${iso(d.until)}: ${d.reason.replace(/^(?:sleeping until \S+: )+/, '')}`;
    case 'done':
      return 'all stories finished';
    case 'blocked':
      return `blocked: ${d.reason}`;
    case 'split':
      return `splitting ${d.story.id}`;
    case 'park':
      return `parking ${d.story.id}: ${d.reason}`;
    case 'attempt':
      return `attempting ${d.story.id} with ${d.ref.key} (${d.rung})`;
  }
}
