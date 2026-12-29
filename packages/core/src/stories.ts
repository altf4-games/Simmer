import { z } from 'zod';

export const SizeClass = z.enum(['XS', 'S', 'M', 'L']);
export type SizeClass = z.infer<typeof SizeClass>;

export const StoryStatus = z.enum(['pending', 'in_progress', 'passed', 'parked', 'split']);
export type StoryStatus = z.infer<typeof StoryStatus>;

export const Rung = z.enum([
  'first',
  'retry_same',
  'stronger_free',
  'cheap_paid',
  'strong_paid',
  'subscription',
]);
export type Rung = z.infer<typeof Rung>;

export const Attempt = z.object({
  run: z.string(),
  model: z.string(),
  rung: Rung.default('first'),
  tokens_in: z.number().int().nonnegative(),
  tokens_out: z.number().int().nonnegative(),
  usd: z.number().nonnegative().default(0),
  /** `parked`: the model answered PARK: <reason> (kept in failure_excerpt). */
  result: z.enum(['pass', 'fail', 'malformed', 'blocked', 'parked', 'error']),
  tests_failed: z.array(z.string()).default([]),
  /** Short failure excerpt fed to the next attempt (never secrets; scanned). */
  failure_excerpt: z.string().nullable().default(null),
  /**
   * Only for `error`: `wait` is a limit, an outage or a dropped connection (nothing wrong with the
   * story, so it never counts towards its caps); `rejected` is a request the provider will not take.
   */
  error_kind: z.enum(['wait', 'rejected']).nullable().default(null),
  commit: z.string().nullable(),
  at: z.string().datetime({ offset: true }).optional(),
});
export type Attempt = z.infer<typeof Attempt>;

export const Story = z.object({
  id: z.string().regex(/^S\d{2,}[a-z]?$/, 'story ids look like S07 or S07a'),
  title: z.string().min(1),
  description: z.string().default(''),
  depends_on: z.array(z.string()).default([]),
  acceptance: z.array(z.string()).min(1, 'every story needs at least one acceptance test'),
  size_class: SizeClass,
  status: StoryStatus.default('pending'),
  attempts: z.array(Attempt).default([]),
  parent: z.string().nullable().default(null),
  park_reason: z.string().nullable().default(null),
  /** Attempts before this index belong to an earlier round (a manual `retry`); the ladder ignores them. */
  retry_from: z.number().int().nonnegative().default(0),
  /** Files the implementer should see first (repo map hint). */
  touches: z.array(z.string()).default([]),
});
export type Story = z.infer<typeof Story>;

export const Stories = z
  .object({
    spec_hash: z.string().regex(/^sha256:[0-9a-f]{64}$/),
    stories: z.array(Story),
  })
  .superRefine((s, ctx) => {
    const ids = new Set<string>();
    s.stories.forEach((st, i) => {
      if (ids.has(st.id))
        ctx.addIssue({
          code: 'custom',
          path: ['stories', i, 'id'],
          message: `duplicate story id ${st.id}`,
        });
      ids.add(st.id);
    });
    s.stories.forEach((st, i) => {
      for (const d of st.depends_on) {
        if (!ids.has(d))
          ctx.addIssue({
            code: 'custom',
            path: ['stories', i, 'depends_on'],
            message: `${st.id} depends on unknown story ${d}`,
          });
      }
    });
    const cycle = findCycle(s.stories);
    if (cycle)
      ctx.addIssue({
        code: 'custom',
        path: ['stories'],
        message: `dependency cycle: ${cycle.join(' -> ')}`,
      });
  });
export type Stories = z.infer<typeof Stories>;

export function findCycle(stories: Pick<Story, 'id' | 'depends_on'>[]): string[] | null {
  const deps = new Map(stories.map((s) => [s.id, s.depends_on] as const));
  const state = new Map<string, 'visiting' | 'done'>();
  const stack: string[] = [];
  const visit = (id: string): string[] | null => {
    if (state.get(id) === 'done') return null;
    if (state.get(id) === 'visiting') return [...stack.slice(stack.indexOf(id)), id];
    state.set(id, 'visiting');
    stack.push(id);
    for (const d of deps.get(id) ?? []) {
      const c = visit(d);
      if (c) return c;
    }
    stack.pop();
    state.set(id, 'done');
    return null;
  };
  for (const s of stories) {
    const c = visit(s.id);
    if (c) return c;
  }
  return null;
}

/** A story's dependencies are satisfied when each is passed, or split with every child passed. */
export function isDone(stories: Story[], id: string): boolean {
  const s = stories.find((x) => x.id === id);
  if (!s) return false;
  if (s.status === 'passed') return true;
  if (s.status === 'split') {
    const kids = stories.filter((x) => x.parent === id);
    return kids.length > 0 && kids.every((k) => isDone(stories, k.id));
  }
  return false;
}

/** True if a dependency (transitively) is parked: this story cannot run until a human acts. */
export function blockedByParked(
  stories: Story[],
  story: Story,
  seen = new Set<string>(),
): string | null {
  for (const d of story.depends_on) {
    if (seen.has(d)) continue;
    seen.add(d);
    const dep = stories.find((x) => x.id === d);
    if (!dep) continue;
    if (dep.status === 'parked') return dep.id;
    const deeper = blockedByParked(stories, dep, seen);
    if (deeper) return deeper;
  }
  return null;
}

/**
 * Next runnable story: in_progress first (resume after a killed run), then pending stories whose
 * dependencies are done, in file order. A parked story never blocks independent stories.
 */
export function nextStory(stories: Story[]): Story | null {
  const inProgress = stories.find((s) => s.status === 'in_progress');
  if (inProgress) return inProgress;
  return (
    stories.find((s) => s.status === 'pending' && s.depends_on.every((d) => isDone(stories, d))) ??
    null
  );
}

export interface Progress {
  total: number;
  passed: number;
  parked: number;
  pending: number;
  blocked: number;
}

/** Counts leaf stories (split parents are replaced by their children). */
export function progress(stories: Story[]): Progress {
  const leaves = stories.filter((s) => s.status !== 'split');
  return {
    total: leaves.length,
    passed: leaves.filter((s) => s.status === 'passed').length,
    parked: leaves.filter((s) => s.status === 'parked').length,
    pending: leaves.filter((s) => s.status === 'pending' || s.status === 'in_progress').length,
    blocked: leaves.filter((s) => s.status === 'pending' && blockedByParked(stories, s) !== null)
      .length,
  };
}
