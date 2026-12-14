import { DAY } from '../time.ts';
import type { Registry } from './schema.ts';

export interface RegistryWarning {
  provider: string;
  model?: string;
  level: 'info' | 'warn';
  message: string;
}

export interface StalenessOptions {
  now: number;
  /** Entries older than this are stale. Free tiers change often, so the default is short. */
  maxAgeDays?: number;
}

/** Warnings `simmer doctor` prints: stale or low-confidence facts, unknown prices, trials. */
export function registryWarnings(registry: Registry, opts: StalenessOptions): RegistryWarning[] {
  const maxAge = (opts.maxAgeDays ?? 45) * DAY;
  const out: RegistryWarning[] = [];
  for (const p of registry) {
    const age = opts.now - Date.parse(`${p.verified.date}T00:00:00Z`);
    if (age > maxAge) {
      out.push({
        provider: p.id,
        level: 'warn',
        message: `limits last verified ${p.verified.date} (${Math.floor(age / DAY)} days ago); free tiers change often, re-check ${p.verified.source}`,
      });
    }
    if (p.verified.confidence === 'low') {
      out.push({
        provider: p.id,
        level: 'warn',
        message: `registry entry is low confidence: ${p.notes ?? 'see docs/verified-facts.md'}`,
      });
    }
    if (p.data_terms.trains_on_inputs === 'yes' || p.data_terms.trains_on_inputs === 'depends') {
      out.push({
        provider: p.id,
        level: 'warn',
        message: `may use your prompts and code for training (${p.data_terms.trains_on_inputs}, ${p.data_terms.confidence} confidence). Used only while privacy.private_code is false (the default).`,
      });
    }
    if (p.trial) {
      out.push({
        provider: p.id,
        level: 'info',
        message: `trial credit of $${p.trial.credit_usd} expires ${p.trial.expires_after_days} days after it is granted; Simmer warns 5 days ahead once it knows the grant date`,
      });
    }
    if (p.kind === 'paid_api') {
      for (const m of p.models) {
        if (m.price_usd_per_mtok === null) {
          out.push({
            provider: p.id,
            model: m.id,
            level: 'warn',
            message: 'price unknown: paid routing will refuse this model until a price is recorded',
          });
        }
      }
    }
  }
  return out;
}
