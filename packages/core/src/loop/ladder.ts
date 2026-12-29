import { suspectTest } from './suspect.ts';
import type { Config, Policy } from '../config.ts';
import type { ProviderKind } from '../registry/schema.ts';
import type { Rung, Story } from '../stories.ts';

/**
 * The escalation ladder (CLAUDE.md §5b, §7), as a pure function of story state:
 *   free retry -> stronger free -> cheap paid -> strong paid (Claude) -> split -> park
 * Rungs the policy forbids are skipped. Each rung gets one attempt, except `first` which is
 * followed by one same-model retry with the failing test output.
 */

export type LadderStep =
  | {
      action: 'attempt';
      rung: Rung;
      kinds: ProviderKind[];
      minStrength: number;
      preferStrongest: boolean;
      feedFailure: boolean;
    }
  | { action: 'split' }
  | { action: 'park'; reason: string };

const ORDER: Record<Policy, Rung[]> = {
  free_only: ['first', 'retry_same', 'stronger_free'],
  free_first: ['first', 'retry_same', 'stronger_free', 'cheap_paid', 'strong_paid'],
  paid_first: ['cheap_paid', 'retry_same', 'strong_paid'],
  paid_only: ['cheap_paid', 'retry_same', 'strong_paid'],
};

function rungKinds(rung: Rung, policy: Policy, claudeOn: boolean): ProviderKind[] {
  switch (rung) {
    case 'first':
    case 'stronger_free':
      return ['free_api'];
    case 'retry_same':
      return policy === 'paid_first' || policy === 'paid_only' ? ['paid_api'] : ['free_api'];
    case 'cheap_paid':
      return ['paid_api'];
    case 'strong_paid':
      return claudeOn ? ['paid_api', 'agent_subscription'] : ['paid_api'];
    case 'subscription':
      return ['agent_subscription'];
  }
}

export function ladderRungs(config: Config): Rung[] {
  const rungs = [...ORDER[config.policy]];
  if (
    config.claude.mode !== 'off' &&
    config.policy !== 'free_only' &&
    !rungs.includes('strong_paid')
  ) {
    rungs.push('strong_paid');
  }
  return rungs;
}

/** `skip` lists rungs the caller found no eligible model for (no key, policy, quiet hours). */
export function nextStep(
  story: Story,
  config: Config,
  skip: ReadonlySet<Rung> = new Set(),
): LadderStep {
  // Only this round counts: a manual retry starts the ladder (and its caps) again.
  // Waiting out a limit is not an attempt: six 429s in a row used to park a healthy story.
  const round = countedRound(story);
  const attempts = round.filter((a) => a.result !== 'error');
  const tokens = round.reduce((s, a) => s + a.tokens_in + a.tokens_out, 0);
  const claudeOn = config.claude.mode !== 'off';

  if (
    round.length >= config.caps.max_attempts_per_story ||
    tokens >= config.caps.max_tokens_per_story
  ) {
    return canSplit(story, config)
      ? { action: 'split' }
      : { action: 'park', reason: capReason(story, config, tokens) };
  }
  // A PARK from one model is a reason for the next rung to look; two models agreeing parks it.
  const parks = round.filter((a) => a.result === 'parked');
  if (new Set(parks.map((a) => a.model)).size >= 2) {
    const why = parks.at(-1)!.failure_excerpt?.replace(/^PARK:\s*/, '') ?? 'no reason given';
    return { action: 'park', reason: `two models said it cannot be done: ${why}` };
  }
  const blocked = round.filter((a) => a.result === 'blocked').length;
  if (blocked >= 2) {
    return {
      action: 'park',
      reason: 'the model kept proposing changes outside the allowed paths or unknown packages',
    };
  }
  const rungs = ladderRungs(config);
  const used = attempts.map((a) => a.rung);
  for (const rung of rungs) {
    if (!used.includes(rung) && !skip.has(rung)) {
      return {
        action: 'attempt',
        rung,
        kinds: rungKinds(rung, config.policy, claudeOn),
        minStrength: rung === 'stronger_free' || rung === 'strong_paid' ? 4 : 1,
        preferStrongest: rung === 'stronger_free' || rung === 'strong_paid',
        feedFailure: attempts.length > 0,
      };
    }
  }
  // Different models agreeing against one frozen test: splitting will not help, a person must look.
  const suspect = suspectTest(round);
  if (suspect) {
    return {
      action: 'park',
      reason: `the test may be wrong: ${suspect.models} models failed ${suspect.test} the same way (${suspect.assertion}). Frozen tests can only be changed by hand.`,
    };
  }
  return canSplit(story, config)
    ? { action: 'split' }
    : { action: 'park', reason: 'every rung of the ladder failed' };
}

/** Attempts of this round that count towards the per-story caps: everything except waits. */
function countedRound(story: Story): Story['attempts'] {
  return story.attempts
    .slice(story.retry_from)
    .filter((a) => !(a.result === 'error' && a.error_kind === 'wait'));
}

function depth(story: Story): number {
  // Split children carry a letter suffix: S07a is depth 1, S07ab depth 2.
  const m = /^S\d+([a-z]*)$/.exec(story.id);
  return m?.[1]?.length ?? 0;
}

export function canSplit(story: Story, config: Config): boolean {
  return (
    story.size_class !== 'XS' &&
    depth(story) < config.caps.max_split_depth &&
    story.acceptance.length >= 2
  );
}

function capReason(story: Story, config: Config, tokens: number): string {
  if (countedRound(story).length >= config.caps.max_attempts_per_story) {
    return `hit the cap of ${config.caps.max_attempts_per_story} attempts`;
  }
  return `hit the per-story token cap (${tokens} of ${config.caps.max_tokens_per_story})`;
}

/**
 * Split a story into two children by dividing its acceptance tests. The planner may later refine
 * titles; this deterministic split keeps the ladder testable and needs no model call.
 */
export function splitStory(story: Story): [Story, Story] {
  const half = Math.ceil(story.acceptance.length / 2);
  const base = {
    ...story,
    attempts: [],
    status: 'pending' as const,
    parent: story.id,
    park_reason: null,
    retry_from: 0,
  };
  const a: Story = {
    ...base,
    id: `${story.id}a`,
    title: `${story.title} (part 1)`,
    acceptance: story.acceptance.slice(0, half),
    size_class: smaller(story.size_class),
  };
  const b: Story = {
    ...base,
    id: `${story.id}b`,
    title: `${story.title} (part 2)`,
    acceptance: story.acceptance.slice(half),
    depends_on: [...story.depends_on, a.id],
    size_class: smaller(story.size_class),
  };
  return [a, b];
}

function smaller(c: Story['size_class']): Story['size_class'] {
  return c === 'L' ? 'M' : c === 'M' ? 'S' : 'XS';
}
