import { z } from 'zod';

const instant = z.string().datetime({ offset: true });

export const EtaPoint = z.object({
  at: instant,
  p50_finish: instant.nullable(),
  p80_finish: instant.nullable(),
  nights_p50: z.number().nullable(),
  nights_p80: z.number().nullable(),
  usd_low: z.number().nullable().default(null),
  usd_high: z.number().nullable().default(null),
  confidence: z.enum(['low', 'medium', 'high']),
  stories_left: z.number().int().nonnegative(),
});
export type EtaPoint = z.infer<typeof EtaPoint>;

export const State = z.object({
  version: z.literal(1).default(1),
  /** Ticks before this instant exit in seconds, so extra wake-ups are free. */
  next_wake: instant.nullable().default(null),
  next_wake_reason: z.string().nullable().default(null),
  kill_switch: z
    .object({ stopped: z.boolean(), reason: z.string().nullable(), at: instant.nullable() })
    .default({ stopped: false, reason: null, at: null }),
  counters: z
    .object({
      ticks_total: z.number().int().nonnegative().default(0),
      ticks_tonight: z.number().int().nonnegative().default(0),
      retries_total: z.number().int().nonnegative().default(0),
      nights: z.number().int().nonnegative().default(0),
      claude_iterations_tonight: z.number().int().nonnegative().default(0),
    })
    .default({
      ticks_total: 0,
      ticks_tonight: 0,
      retries_total: 0,
      nights: 0,
      claude_iterations_tonight: 0,
    }),
  night_id: z.string().nullable().default(null),
  last_tick_at: instant.nullable().default(null),
  started_at: instant.nullable().default(null),
  eta_history: z.array(EtaPoint).default([]),
  /** Night id -> last notification kind sent, so each night notifies once per kind. */
  notified: z.record(z.string(), z.string()).default({}),
  /** URL of the open pull request from the work branch, once created. */
  pr_url: z.string().nullable().default(null),
  notes: z
    .array(z.object({ at: instant, level: z.enum(['info', 'warn', 'action']), text: z.string() }))
    .default([]),
});
export type State = z.infer<typeof State>;

export function emptyState(): State {
  return State.parse({});
}
