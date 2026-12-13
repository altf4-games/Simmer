import { DAY, HOUR } from '../time.ts';
import type { LimitName, ModelEntry, ProviderEntry } from './schema.ts';

export type Window =
  | { kind: 'rolling'; ms: number; uncertain: boolean }
  | { kind: 'continuous'; ms: number }
  | { kind: 'fixed_daily_tz'; tz: string }
  | { kind: 'monthly'; tz: string }
  | { kind: 'one_time' };

export type LimitUnit = 'requests' | 'tokens' | 'neurons';

export interface LimitSpec {
  name: LimitName;
  unit: LimitUnit;
  size: number;
  window: Window;
}

const UNIT: Record<LimitName, LimitUnit> = {
  rpm: 'requests',
  rpd: 'requests',
  tpm: 'tokens',
  tpd: 'tokens',
  requests_per_month: 'requests',
  neurons_per_day: 'neurons',
};

const DEFAULT_WINDOW: Record<LimitName, Window> = {
  rpm: { kind: 'continuous', ms: 60_000 },
  tpm: { kind: 'continuous', ms: 60_000 },
  rpd: { kind: 'rolling', ms: DAY, uncertain: true },
  tpd: { kind: 'rolling', ms: DAY, uncertain: true },
  requests_per_month: { kind: 'monthly', tz: 'UTC' },
  neurons_per_day: { kind: 'fixed_daily_tz', tz: 'UTC' },
};

/** Length of a limit's period, used for "per minute" vs "per day" arithmetic. */
export function nominalPeriodMs(name: LimitName): number {
  switch (name) {
    case 'rpm':
    case 'tpm':
      return 60_000;
    case 'rpd':
    case 'tpd':
    case 'neurons_per_day':
      return DAY;
    case 'requests_per_month':
      return 30 * DAY;
  }
}

export function parseResetRule(rule: string, name: LimitName): Window {
  const period = nominalPeriodMs(name);
  if (rule === 'continuous') return { kind: 'continuous', ms: period };
  if (rule === 'rolling') return { kind: 'rolling', ms: period, uncertain: false };
  if (rule === 'rolling_or_unknown') return { kind: 'rolling', ms: period, uncertain: true };
  if (rule === 'one_time') return { kind: 'one_time' };
  if (rule === 'monthly') return { kind: 'monthly', tz: 'UTC' };
  const [kind, tz] = rule.split(':', 2) as [string, string];
  if (kind === 'fixed_daily') return { kind: 'fixed_daily_tz', tz };
  if (kind === 'monthly') return { kind: 'monthly', tz };
  // Schema validation makes this unreachable; keep a safe default.
  return DEFAULT_WINDOW[name];
}

/** Every limit that applies to one model, merging model rules over provider rules over defaults. */
export function limitsFor(provider: ProviderEntry, model: ModelEntry): LimitSpec[] {
  const out: LimitSpec[] = [];
  for (const [rawName, size] of Object.entries(model.limits)) {
    const name = rawName as LimitName;
    if (size === undefined) continue;
    const rule = model.reset[name] ?? provider.reset[name];
    out.push({
      name,
      unit: UNIT[name],
      size,
      window: rule ? parseResetRule(rule, name) : DEFAULT_WINDOW[name],
    });
  }
  return out;
}

export function describeWindow(w: Window): string {
  switch (w.kind) {
    case 'rolling':
      return `rolling ${w.ms / HOUR}h${w.uncertain ? ' (reset rule unconfirmed)' : ''}`;
    case 'continuous':
      return `continuous refill over ${w.ms / 1000}s`;
    case 'fixed_daily_tz':
      return `resets daily at 00:00 ${w.tz}`;
    case 'monthly':
      return `resets monthly (${w.tz})`;
    case 'one_time':
      return 'one-time allowance, never resets';
  }
}
