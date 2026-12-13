import type { Config } from '../config.ts';
import type { Price } from '../registry/schema.ts';
import type { Ledger, MoneyEntry } from './schema.ts';

/**
 * Money caps are enforced here, in code the model never sees, and again in the key-holding proxy
 * (CLAUDE.md §5b). Every check uses the WORST case: all input tokens plus `max_tokens` of output.
 */

export function worstCaseUsd(price: Price, inputTokens: number, maxOutputTokens: number): number {
  return (inputTokens * price.input + maxOutputTokens * price.output) / 1_000_000;
}

export function actualUsd(price: Price, inputTokens: number, outputTokens: number): number {
  return (inputTokens * price.input + outputTokens * price.output) / 1_000_000;
}

/** Spend that counts against caps: actual entries, plus reservations not yet settled. */
function effective(entries: MoneyEntry[]): MoneyEntry[] {
  const settled = new Set(entries.filter((e) => e.kind === 'actual').map((e) => e.id));
  return entries.filter((e) => e.kind === 'actual' || !settled.has(e.id));
}

export interface SpendSummary {
  total: number;
  night: number;
  story: number;
  byProvider: Record<string, number>;
}

export function spend(ledger: Ledger, night: string, story: string | null): SpendSummary {
  const es = effective(ledger.money);
  const byProvider: Record<string, number> = {};
  for (const e of es) byProvider[e.provider] = (byProvider[e.provider] ?? 0) + e.usd;
  return {
    total: es.reduce((s, e) => s + e.usd, 0),
    night: es.filter((e) => e.night === night).reduce((s, e) => s + e.usd, 0),
    story: story === null ? 0 : es.filter((e) => e.story === story).reduce((s, e) => s + e.usd, 0),
    byProvider,
  };
}

export type BudgetDecision =
  | { ok: true; worstCase: number; warn: string | null }
  | { ok: false; worstCase: number; reason: string; stopNight: boolean };

/**
 * May this paid attempt run? Refuses if the worst case could push ANY budget over its cap, and
 * stops the night once any budget passes `stop_at_fraction` (default 80%).
 * A cap of 0 means "no money": every paid attempt is refused.
 */
export function checkBudget(
  ledger: Ledger,
  budget: Config['budget'],
  ctx: { night: string; story: string | null },
  worstCase: number,
): BudgetDecision {
  if (!(worstCase >= 0) || !Number.isFinite(worstCase)) {
    return {
      ok: false,
      worstCase,
      reason: 'cost could not be computed (unknown price)',
      stopNight: false,
    };
  }
  const s = spend(ledger, ctx.night, ctx.story);
  const caps: [string, number, number][] = [
    ['total', budget.total_usd, s.total],
    ['per-night', budget.per_night_usd, s.night],
    ['per-story', budget.per_story_usd, s.story],
  ];
  for (const [name, cap, spent] of caps) {
    if (name === 'per-story' && cap === 0) continue; // optional
    if (cap === 0)
      return {
        ok: false,
        worstCase,
        reason: `${name} budget is $0: paid calls are off`,
        stopNight: true,
      };
    if (spent >= cap * budget.stop_at_fraction) {
      return {
        ok: false,
        worstCase,
        reason: `${name} spend $${spent.toFixed(2)} reached ${Math.round(budget.stop_at_fraction * 100)}% of the $${cap.toFixed(2)} cap`,
        stopNight: name !== 'per-story',
      };
    }
    if (spent + worstCase > cap) {
      return {
        ok: false,
        worstCase,
        reason: `worst case $${worstCase.toFixed(4)} would take ${name} spend past the $${cap.toFixed(2)} cap`,
        stopNight: false,
      };
    }
  }
  if (budget.per_attempt_usd > 0 && worstCase > budget.per_attempt_usd) {
    return {
      ok: false,
      worstCase,
      reason: `worst case $${worstCase.toFixed(4)} exceeds the per-attempt cap $${budget.per_attempt_usd}`,
      stopNight: false,
    };
  }
  const nightFrac = budget.per_night_usd > 0 ? (s.night + worstCase) / budget.per_night_usd : 0;
  return {
    ok: true,
    worstCase,
    warn:
      nightFrac >= 0.5
        ? `tonight's spend will be ${Math.round(nightFrac * 100)}% of the per-night cap`
        : null,
  };
}

/** Record a reservation before the call. Mutates `ledger`. */
export function reserve(ledger: Ledger, e: Omit<MoneyEntry, 'kind'>): void {
  ledger.money.push({ ...e, kind: 'reserved' });
}

/** Settle a reservation with the actual cost after the call. Mutates `ledger`. */
export function settle(ledger: Ledger, id: string, usd: number, at: string): void {
  const r = ledger.money.find((e) => e.id === id && e.kind === 'reserved');
  if (!r) return;
  ledger.money.push({ ...r, usd, kind: 'actual', at });
}
