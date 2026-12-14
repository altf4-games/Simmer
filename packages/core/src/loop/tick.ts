import type { Config } from '../config.ts';
import type { Ledger } from '../ledger/schema.ts';
import { limitsFor } from '../registry/limits.ts';
import type { ModelRef } from '../registry/load.ts';
import type { Registry } from '../registry/schema.ts';
import type { State } from '../state.ts';
import { blockedByParked, nextStory, type Rung, type Story } from '../stories.ts';
import { iso, localParts, zonedTimeToInstant } from '../time.ts';
import { nextStep } from './ladder.ts';
import { requestBudget } from './prompt.ts';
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
  if (state.counters.ticks_tonight >= config.caps.max_ticks_per_night) {
    const tz = config.schedule.timezone;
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
  // Walk the ladder, skipping rungs with no eligible model at all (e.g. no paid key configured).
  for (let guard = 0; guard < 8; guard++) {
    const step = nextStep(story, config, skipped);
    if (step.action === 'split' || step.action === 'park') {
      // Only split or park when real attempts exhausted the ladder. If rungs remain but were
      // skipped for lack of an eligible model right now, wait or report instead.
      const real = nextStep(story, config);
      if (real.action === 'attempt') {
        return earliestWait
          ? { kind: 'sleep', ...earliestWait }
          : {
              kind: 'blocked',
              reason: `no eligible model for ${story.id} (check provider keys, policy and privacy settings)`,
            };
      }
      return step.action === 'split'
        ? { kind: 'split', story }
        : { kind: 'park', story, reason: step.reason };
    }

    const lastModel = [...story.attempts].reverse().find((a) => a.result !== 'error')?.model;
    const tokensGuess = PROMPT_TOKENS_BY_SIZE[story.size_class] + config.caps.max_output_tokens;
    const decision = route(
      input.registry,
      input.ledger,
      config,
      {
        tier: step.feedFailure ? 'fixer' : 'implementer',
        kinds: step.kinds,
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
      if (ref.provider.kind === 'agent_subscription') {
        const q = config.claude.quiet_hours;
        if (!inWindow(now, config.schedule.timezone, q[0], q[1])) {
          skipped.add(step.rung);
          const until = nextLocal(now, config.schedule.timezone, q[0]);
          earliestWait =
            earliestWait && earliestWait.until < until
              ? earliestWait
              : { until, reason: 'outside Claude quiet hours' };
          continue;
        }
      }
      const tpm = limitsFor(ref.provider, ref.model).find((l) => l.name === 'tpm')?.size ?? null;
      const b = requestBudget({
        contextTokens: ref.model.context_tokens,
        tpm,
        modelMaxOutput: ref.model.max_output_tokens,
        capOutput: config.caps.max_output_tokens,
      });
      return {
        kind: 'attempt',
        story,
        ref,
        rung: step.rung,
        maxOutput: b.maxOutput,
        maxPrompt: b.maxPrompt,
        feedFailure: step.feedFailure,
      };
    }
    if (decision.kind === 'wait') {
      // free_first + pay_if_cheaper: try the paid rung now instead of waiting.
      if (
        config.policy === 'free_first' &&
        config.wait_vs_pay === 'pay_if_cheaper' &&
        step.kinds.includes('free_api')
      ) {
        skipped.add(step.rung);
        earliestWait =
          earliestWait && earliestWait.until < decision.until
            ? earliestWait
            : { until: decision.until, reason: decision.reasons[0] ?? 'rate limited' };
        continue;
      }
      return {
        kind: 'sleep',
        until: decision.until,
        reason: decision.reasons[0] ?? 'every usable model is rate limited',
      };
    }
    // none: this rung has no eligible model at all. Skip it.
    skipped.add(step.rung);
  }
  return earliestWait
    ? { kind: 'sleep', ...earliestWait }
    : { kind: 'blocked', reason: 'no eligible model for any rung (check keys and policy)' };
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
