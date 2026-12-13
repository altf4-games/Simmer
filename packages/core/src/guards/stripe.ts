/** Stripe guard: generated projects only ever see test-mode keys (CLAUDE.md §10). */

export type StripeVerdict = { ok: true; mode: 'test' | 'none' } | { ok: false; reason: string };

export function checkStripeKey(value: string | undefined | null): StripeVerdict {
  if (!value) return { ok: true, mode: 'none' };
  const v = value.trim();
  if (/^(?:sk|rk|pk)_live_/.test(v))
    return {
      ok: false,
      reason:
        'a live-mode Stripe key was provided; Simmer only accepts test-mode keys (sk_test_, pk_test_, rk_test_)',
    };
  if (/^whsec_/.test(v)) return { ok: true, mode: 'test' };
  if (/^(?:sk|rk|pk)_test_/.test(v)) return { ok: true, mode: 'test' };
  return { ok: false, reason: 'value does not look like a Stripe test key' };
}

/** Scan arbitrary text (config, env files, patches) for live keys. */
export function findLiveStripeKeys(text: string): string[] {
  return [...text.matchAll(/\b(?:sk|rk|pk)_live_[A-Za-z0-9]{8,}/g)].map(
    (m) => m[0].slice(0, 12) + '...',
  );
}
