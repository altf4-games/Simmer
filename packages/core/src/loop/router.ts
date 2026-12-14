import type { Config } from '../config.ts';
import {
  admit,
  type Admission,
  type Ledger,
  type ModelHandle,
  remaining,
} from '../ledger/index.ts';
import { allModels, type ModelRef } from '../registry/load.ts';
import type { ProviderKind, Registry, Tier } from '../registry/schema.ts';

export interface RouteRequest {
  tier: Tier;
  kinds: ProviderKind[];
  /** Worst-case tokens: prompt + max output. */
  tokens: number;
  minStrength: number;
  preferStrongest: boolean;
  /** Model used on the previous attempt; `retry_same` passes it to stay on the same model. */
  sameAs?: string;
  /** Models that already failed this story: chosen only when nothing else can run. */
  avoid?: string[];
  /** Provider ids that have a key available in this job. */
  keysPresent: string[];
}

export interface Candidate {
  ref: ModelRef;
  admission: Admission;
  rpdLeft: number | null;
}

export type RouteDecision =
  | { kind: 'go'; ref: ModelRef }
  | { kind: 'wait'; until: number; reasons: string[] }
  | { kind: 'none'; reasons: string[] };

/** Filter by policy, keys, privacy, tier, strength and status. Explain each exclusion. */
export function eligible(
  registry: Registry,
  config: Config,
  req: RouteRequest,
): { refs: ModelRef[]; excluded: string[] } {
  const excluded: string[] = [];
  const refs = allModels(registry).filter((ref) => {
    const p = ref.provider;
    const why = (s: string) => {
      excluded.push(`${ref.key}: ${s}`);
      return false;
    };
    if (!p.routable || !ref.model.routable) return why('not routable');
    if (!req.kinds.includes(p.kind)) return why(`${p.kind} not allowed on this rung`);
    if (config.policy === 'free_only' && p.kind !== 'free_api') return why('policy free_only');
    if (p.kind === 'agent_subscription' && config.claude.mode === 'off')
      return why('claude.mode is off');
    if (config.providers.enabled.length > 0 && !config.providers.enabled.includes(p.id))
      return why('not enabled in config');
    if (p.kind !== 'agent_subscription' && !req.keysPresent.includes(p.id))
      return why(`no ${p.key_env} secret`);
    if (
      config.privacy.private_code &&
      (p.data_terms.trains_on_inputs === 'yes' || p.data_terms.trains_on_inputs === 'depends')
    ) {
      return why('may train on inputs and privacy.private_code is true');
    }
    if (!ref.model.tiers.includes(req.tier)) return why(`not a ${req.tier} model`);
    if (ref.model.strength < req.minStrength)
      return why(`strength ${ref.model.strength} < ${req.minStrength}`);
    if (p.kind === 'paid_api' && ref.model.price_usd_per_mtok === null) return why('price unknown');
    if (req.sameAs && ref.key !== req.sameAs) return false;
    return true;
  });
  return { refs, excluded };
}

/**
 * Pick a model: among admitted candidates prefer (strongest, if asked) then the most remaining
 * daily budget, then the farthest reset (CLAUDE.md §5). If none is admitted now, return the
 * earliest instant one will be.
 */
export function route(
  registry: Registry,
  ledger: Ledger,
  config: Config,
  req: RouteRequest,
  now: number,
): RouteDecision {
  const { refs, excluded } = eligible(registry, config, req);
  if (refs.length === 0)
    return { kind: 'none', reasons: excluded.length ? excluded : ['no models in registry'] };
  const cands: Candidate[] = refs.map((ref) => {
    const h: ModelHandle = { provider: ref.provider, model: ref.model };
    return {
      ref,
      admission: admit(ledger, h, { tokens: req.tokens }, now),
      rpdLeft: remaining(ledger, h, 'rpd', now),
    };
  });
  const ok = cands.filter((c) => c.admission.ok);
  if (ok.length > 0) {
    // A model that failed this story twice will likely fail it again the same way (seen live: three
    // rungs, one model, one identical mistake). Anything untried goes first.
    const tried = (c: Candidate) => (req.avoid?.includes(c.ref.key) ? 1 : 0);
    ok.sort((a, b) => {
      if (tried(a) !== tried(b)) return tried(a) - tried(b);
      if (req.preferStrongest && a.ref.model.strength !== b.ref.model.strength)
        return b.ref.model.strength - a.ref.model.strength;
      const ra = a.rpdLeft ?? Number.MAX_SAFE_INTEGER;
      const rb = b.rpdLeft ?? Number.MAX_SAFE_INTEGER;
      if (ra !== rb) return rb - ra;
      if (a.ref.model.strength !== b.ref.model.strength)
        return b.ref.model.strength - a.ref.model.strength;
      return a.ref.key.localeCompare(b.ref.key);
    });
    return { kind: 'go', ref: ok[0]!.ref };
  }
  const waits = cands
    .map((c) => c.admission)
    .filter(
      (a): a is Extract<Admission, { ok: false }> => !a.ok && a.kind === 'wait' && a.until !== null,
    );
  if (waits.length > 0) {
    const until = Math.min(...waits.map((w) => w.until!));
    return { kind: 'wait', until, reasons: waits.flatMap((w) => w.reasons) };
  }
  return {
    kind: 'none',
    reasons: cands.flatMap((c) =>
      c.admission.ok ? [] : c.admission.reasons.map((r) => `${c.ref.key}: ${r}`),
    ),
  };
}
