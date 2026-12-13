import type { Config } from '../config.ts';
import type { Ledger } from '../ledger/schema.ts';
import { effectiveLimits, findRow } from '../ledger/ledger.ts';
import { allModels } from '../registry/load.ts';
import type { Registry } from '../registry/schema.ts';
import { eligible } from '../loop/router.ts';

/**
 * Usable tokens per day for the implementer tier, from LEARNED limits where we have them:
 *   per model: min(TPD, RPD x avg tokens per request, TPM x active minutes), minus a safety margin.
 * Models within a tier are separate allowances, so they add up; tiers are not added together
 * (CLAUDE.md §8), because the same models serve several tiers.
 */
export interface Capacity {
  tokensPerDay: number;
  /** Models contributing, with their daily token figure, for the report. */
  models: { key: string; tokensPerDay: number; basis: string }[];
  /** True if any contributing number is a prior or a guess rather than a measurement. */
  usesGuesses: boolean;
}

export const SAFETY_MARGIN = 0.12;
/** Assumed when a free model's daily limits are unknown (Gemini: console only). A guess. */
export const UNKNOWN_DAILY_REQUESTS = 50;

export function dailyCapacity(
  registry: Registry,
  ledger: Ledger,
  config: Config,
  keysPresent: string[],
  avgTokensPerRequest: number,
  activeMinutesPerDay: number,
): Capacity {
  const { refs } = eligible(registry, config, {
    tier: 'implementer',
    kinds:
      config.policy === 'free_only' || config.policy === 'free_first' ? ['free_api'] : ['paid_api'],
    tokens: 0,
    minStrength: 1,
    preferStrongest: false,
    keysPresent,
  });
  const models: Capacity['models'] = [];
  let usesGuesses = false;
  for (const ref of refs) {
    const h = { provider: ref.provider, model: ref.model };
    const limits = effectiveLimits(h, findRow(ledger, h));
    const by = (n: string) => limits.find((l) => l.name === n)?.size;
    const candidates: [number, string][] = [];
    const tpd = by('tpd');
    const rpd = by('rpd');
    const tpm = by('tpm');
    if (tpd !== undefined) candidates.push([tpd, 'TPD']);
    if (rpd !== undefined) candidates.push([rpd * avgTokensPerRequest, 'RPD x tokens/request']);
    if (tpm !== undefined) candidates.push([tpm * activeMinutesPerDay, 'TPM x active minutes']);
    if (candidates.length === 0) {
      candidates.push([
        UNKNOWN_DAILY_REQUESTS * avgTokensPerRequest,
        `unknown limits, assumed ${UNKNOWN_DAILY_REQUESTS} requests/day`,
      ]);
      usesGuesses = true;
    }
    const row = findRow(ledger, h);
    if (!row || Object.keys(row.limits_seen).length === 0) usesGuesses = true;
    const [best, basis] = candidates.sort((a, b) => a[0] - b[0])[0]!;
    models.push({ key: ref.key, tokensPerDay: Math.floor(best * (1 - SAFETY_MARGIN)), basis });
  }
  return { tokensPerDay: models.reduce((s, m) => s + m.tokensPerDay, 0), models, usesGuesses };
}

export function anyFreeModels(registry: Registry): boolean {
  return allModels(registry).some((m) => m.provider.kind === 'free_api' && m.provider.routable);
}
