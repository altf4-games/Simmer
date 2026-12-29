import { z } from 'zod';
import { LimitName } from '../registry/schema.ts';

const instant = z.string().datetime({ offset: true });

export const UsageEvent = z.object({ at: instant, amount: z.number().nonnegative() });

export const WindowState = z.object({
  /** Start of the current fixed window (fixed_daily, monthly, one_time). */
  window_start: instant.nullable().default(null),
  /** Usage counted in the current fixed window. */
  used: z.number().nonnegative().default(0),
  /** Recent events for rolling and continuous windows, pruned to the window length. */
  events: z.array(UsageEvent).default([]),
});
export type WindowState = z.infer<typeof WindowState>;

export const LearnedLimit = z.object({
  size: z.number().nonnegative(),
  source: z.enum(['registry', 'header', 'learned_429']),
  at: instant,
});

export const HeaderReadout = z.object({
  limit: z.number().nonnegative().nullable(),
  remaining: z.number().nonnegative(),
  reset_at: instant.nullable(),
  at: instant,
});
export type HeaderReadout = z.infer<typeof HeaderReadout>;

export const RowStatus = z.enum(['ok', 'degraded', 'removed_suspected']);
export type RowStatus = z.infer<typeof RowStatus>;

export const LedgerRow = z.object({
  provider: z.string(),
  model: z.string(),
  scope_key: z.string().default('default'),
  limits_seen: z.partialRecord(LimitName, LearnedLimit).default({}),
  windows: z.partialRecord(LimitName, WindowState).default({}),
  header_readouts: z.partialRecord(LimitName, HeaderReadout).default({}),
  exhausted_until: instant.nullable().default(null),
  exhausted_reason: z.string().nullable().default(null),
  /** Consecutive rate-limit hits without a success in between; drives backoff. */
  consecutive_429: z.number().int().nonnegative().default(0),
  /** Consecutive outages (5xx, dropped connection, shared-pool 429) without a success in between. */
  consecutive_transient: z.number().int().nonnegative().default(0),
  last_header_snapshot: z.record(z.string(), z.string()).nullable().default(null),
  last_429_body_excerpt: z.string().nullable().default(null),
  status: RowStatus.default('ok'),
  removal_hits: z
    .array(z.object({ date: z.string(), http: z.number().int(), detail: z.string() }))
    .default([]),
  first_seen: instant,
  last_ok: instant.nullable().default(null),
});
export type LedgerRow = z.infer<typeof LedgerRow>;

export const MoneyEntry = z.object({
  at: instant,
  provider: z.string(),
  model: z.string(),
  story: z.string().nullable(),
  night: z.string(),
  usd: z.number().nonnegative(),
  /** Reserved (worst case, before the call) or actual (after the call). */
  kind: z.enum(['reserved', 'actual']),
  id: z.string(),
});
export type MoneyEntry = z.infer<typeof MoneyEntry>;

export const Ledger = z.object({
  version: z.literal(1).default(1),
  rows: z.array(LedgerRow).default([]),
  money: z.array(MoneyEntry).default([]),
  /** Subscription (agent_subscription) observation state. */
  subscription: z
    .object({
      session_exhausted_until: instant.nullable().default(null),
      weekly_exhausted_until: instant.nullable().default(null),
      last_limit_text: z.string().nullable().default(null),
      next_probe_at: instant.nullable().default(null),
      probe_failures: z.number().int().nonnegative().default(0),
    })
    .default({
      session_exhausted_until: null,
      weekly_exhausted_until: null,
      last_limit_text: null,
      next_probe_at: null,
      probe_failures: 0,
    }),
});
export type Ledger = z.infer<typeof Ledger>;

export function emptyLedger(): Ledger {
  return Ledger.parse({});
}
