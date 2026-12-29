import { describe, expect, it } from 'vitest';
import {
  admit,
  classifyHttp,
  emptyLedger,
  findRow,
  Ledger,
  recordDailyRequestReadout,
  recordHttp,
  recordModelListCheck,
  recordRefusedUntil,
  remaining,
} from '../src/ledger/index.ts';
import { fixture, half, handle, shippedRegistry } from './helpers.ts';

const reg = shippedRegistry();
const groq = handle(reg, 'groq/openai/gpt-oss-20b');
const gemini = handle(reg, 'gemini/gemini-flash-latest');
const orFree = handle(reg, 'openrouter/nvidia/nemotron-3.5-lightning:free');
const T0 = Date.parse('2026-12-13T18:00:00Z');

describe('classification from captured fixtures', () => {
  it('Groq 413 request-too-large is too_large, not a rate limit', () => {
    const f = fixture('groq/chat-too-large');
    expect(classifyHttp(f.status, f.body_excerpt, groq.provider.signals)).toBe('too_large');
  });
  it('Groq unknown model is tier_removed', () => {
    const f = fixture('groq/chat-model-not-found');
    expect(classifyHttp(f.status, f.body_excerpt, groq.provider.signals)).toBe('tier_removed');
  });
  it('Gemini NOT_FOUND is tier_removed', () => {
    const f = fixture('gemini/chat-model-not-found');
    expect(classifyHttp(f.status, f.body_excerpt, gemini.provider.signals)).toBe('tier_removed');
  });
  it('OpenRouter upstream shared-pool 429 is transient, not our quota', () => {
    const f = fixture('openrouter/chat-429-upstream-pool');
    expect(classifyHttp(f.status, f.body_excerpt, orFree.provider.signals)).toBe('transient');
  });
  it('402 is tier_removed, never a rate limit (Mistral free plan gone)', () => {
    const mistral = reg.find((p) => p.id === 'mistral')!;
    expect(classifyHttp(402, '{"code":"2314"}', mistral.signals)).toBe('tier_removed');
  });
  it('401 is auth, 5xx transient, plain 429 rate_limited', () => {
    expect(classifyHttp(401, '', groq.provider.signals)).toBe('auth');
    expect(classifyHttp(503, '', groq.provider.signals)).toBe('transient');
    expect(classifyHttp(429, 'Rate limit reached for requests', groq.provider.signals)).toBe(
      'rate_limited',
    );
  });
});

describe('Groq header semantics (captured)', () => {
  it('requests header becomes rpd, tokens header becomes tpm, with learned sizes', () => {
    const ledger = emptyLedger();
    const f = fixture('groq/chat-ok');
    const r = recordHttp(
      ledger,
      groq,
      { status: f.status, headers: f.headers, body: f.body_excerpt, tokensUsed: 86 },
      T0,
      half,
    );
    expect(r.outcome).toBe('ok');
    const row = findRow(ledger, groq)!;
    expect(row.header_readouts.rpd?.remaining).toBe(999);
    expect(row.header_readouts.rpd?.limit).toBe(1000);
    expect(row.header_readouts.tpm?.remaining).toBe(7914);
    expect(row.header_readouts.tpm?.reset_at).toBe(new Date(T0 + 644).toISOString());
    expect(row.limits_seen.tpm?.size).toBe(8000);
    expect(row.last_header_snapshot?.['x-ratelimit-limit-tokens']).toBe('8000');
  });
});

describe('admission', () => {
  it('a request larger than Groq TPM can never fit and says so', () => {
    const a = admit(emptyLedger(), groq, { tokens: 30_000 }, T0);
    expect(a).toMatchObject({ ok: false, kind: 'too_large' });
  });
  it('a request larger than context is too_large', () => {
    const a = admit(emptyLedger(), orFree, { tokens: 2_000_000 }, T0);
    expect(a).toMatchObject({ ok: false, kind: 'too_large' });
  });
  it('fits when every limit has headroom', () => {
    expect(admit(emptyLedger(), groq, { tokens: 5_000 }, T0)).toEqual({ ok: true });
  });
  it('TPM sliding window blocks back-to-back large requests, then frees after 60s', () => {
    const ledger = emptyLedger();
    recordHttp(ledger, groq, { status: 200, headers: {}, body: '', tokensUsed: 6_000 }, T0, half);
    const blocked = admit(ledger, groq, { tokens: 5_000 }, T0 + 1_000);
    expect(blocked).toMatchObject({ ok: false, kind: 'wait', until: T0 + 60_000 });
    expect(admit(ledger, groq, { tokens: 5_000 }, T0 + 60_001)).toEqual({ ok: true });
  });
  it('every applicable limit must have headroom: RPD counted locally', () => {
    const ledger = emptyLedger();
    let t = T0;
    for (let i = 0; i < 50; i++) {
      t += 4_000; // 15/min, under RPM 20
      recordHttp(ledger, orFree, { status: 200, headers: {}, body: '', tokensUsed: 100 }, t, half);
    }
    expect(remaining(ledger, orFree, 'rpd', t)).toBe(0);
    const a = admit(ledger, orFree, { tokens: 100 }, t + 1);
    // OpenRouter free RPD resets at 00:00 UTC.
    expect(a).toMatchObject({ ok: false, kind: 'wait', until: Date.parse('2026-12-14T00:00:00Z') });
  });
});

describe('rate limits set exhausted_until', () => {
  it('from Retry-After when present', () => {
    const ledger = emptyLedger();
    const r = recordHttp(
      ledger,
      groq,
      { status: 429, headers: { 'retry-after': '16' }, body: 'Rate limit reached' },
      T0,
      half,
    );
    expect(r.exhaustedUntil).toBe(T0 + 16_000);
    expect(admit(ledger, groq, { tokens: 10 }, T0 + 1)).toMatchObject({
      ok: false,
      kind: 'wait',
      until: T0 + 16_000,
    });
    expect(admit(ledger, groq, { tokens: 10 }, T0 + 16_001)).toEqual({ ok: true });
  });
  it('from a header readout at zero', () => {
    const ledger = emptyLedger();
    const r = recordHttp(
      ledger,
      groq,
      {
        status: 429,
        headers: {
          'x-ratelimit-remaining-requests': '0',
          'x-ratelimit-limit-requests': '1000',
          'x-ratelimit-reset-requests': '2h',
        },
        body: 'Rate limit reached for model on requests per day (RPD)',
      },
      T0,
      half,
    );
    expect(r.exhaustedUntil).toBe(T0 + 2 * 3600_000);
  });
  it('Gemini: RetryInfo retryDelay in the body', () => {
    const body = JSON.stringify([
      {
        error: {
          code: 429,
          status: 'RESOURCE_EXHAUSTED',
          details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '37s' }],
        },
      },
    ]);
    const r = recordHttp(emptyLedger(), gemini, { status: 429, headers: {}, body }, T0, half);
    expect(r.exhaustedUntil).toBe(T0 + 37_000);
  });
  it('Gemini: a per-day 429 without a delay waits until midnight Pacific and learns the limit', () => {
    const ledger = emptyLedger();
    for (let i = 0; i < 3; i++)
      recordHttp(
        ledger,
        gemini,
        { status: 200, headers: {}, body: '', tokensUsed: 10 },
        T0 + i * 60_000,
        half,
      );
    const body =
      '{"error":{"status":"RESOURCE_EXHAUSTED","message":"Quota exceeded for metric: generate_content_free_tier_requests, limit: GenerateRequestsPerDayPerProjectPerModel"}}';
    const r = recordHttp(
      ledger,
      gemini,
      { status: 429, headers: {}, body },
      T0 + 10 * 60_000,
      half,
    );
    // 18:10Z on Dec 13 is 10:10 PST; next midnight PST is 08:00Z on Dec 14.
    expect(r.exhaustedUntil).toBe(Date.parse('2026-12-14T08:00:00Z'));
    expect(findRow(ledger, gemini)?.limits_seen.rpd).toMatchObject({
      size: 3,
      source: 'learned_429',
    });
    // After the reset the learned limit applies to the new day.
    expect(admit(ledger, gemini, { tokens: 10 }, Date.parse('2026-12-14T08:00:01Z'))).toEqual({
      ok: true,
    });
  });
  it('unknown 429 shape falls back to exponential backoff with jitter', () => {
    const ledger = emptyLedger();
    const a = recordHttp(ledger, orFree, { status: 429, headers: {}, body: 'slow down' }, T0, half);
    const b = recordHttp(ledger, orFree, { status: 429, headers: {}, body: 'slow down' }, T0, half);
    expect(a.exhaustedUntil! - T0).toBe(22_500);
    expect(b.exhaustedUntil! - T0).toBe(45_000);
  });
  it('a success resets consecutive 429s', () => {
    const ledger = emptyLedger();
    recordHttp(ledger, orFree, { status: 429, headers: {}, body: 'x' }, T0, half);
    recordHttp(
      ledger,
      orFree,
      { status: 200, headers: {}, body: '', tokensUsed: 1 },
      T0 + 60_000,
      half,
    );
    expect(findRow(ledger, orFree)?.consecutive_429).toBe(0);
  });
});

describe('tier removal', () => {
  it('one 404 is degraded, two on different days is removed_suspected', () => {
    const ledger = emptyLedger();
    const f = fixture('groq/chat-model-not-found');
    const r1 = recordHttp(
      ledger,
      groq,
      { status: 404, headers: {}, body: f.body_excerpt },
      T0,
      half,
    );
    expect(findRow(ledger, groq)?.status).toBe('degraded');
    expect(r1.exhaustedUntil).toBeNull();
    recordHttp(
      ledger,
      groq,
      { status: 404, headers: {}, body: f.body_excerpt },
      T0 + 3600_000,
      half,
    );
    expect(findRow(ledger, groq)?.status).toBe('degraded');
    const r3 = recordHttp(
      ledger,
      groq,
      { status: 404, headers: {}, body: f.body_excerpt },
      T0 + 86_400_000,
      half,
    );
    expect(r3.newlyRemoved).toBe(true);
    expect(admit(ledger, groq, { tokens: 1 }, T0 + 86_400_001)).toMatchObject({
      ok: false,
      kind: 'removed',
    });
  });
  it('a missing model in the model list confirms removal immediately', () => {
    const ledger = emptyLedger();
    expect(recordModelListCheck(ledger, gemini, false, T0)).toBe(true);
    expect(findRow(ledger, gemini)?.status).toBe('removed_suspected');
  });
  it('402 is never retried as a 429: Retry-After is ignored and it rests until another day', () => {
    const ledger = emptyLedger();
    const r = recordHttp(
      ledger,
      groq,
      { status: 402, headers: { 'retry-after': '5' }, body: '' },
      T0,
      half,
    );
    expect(r.outcome).toBe('tier_removed');
    const row = findRow(ledger, groq)!;
    expect(row.consecutive_429).toBe(0);
    expect(row.status).toBe('degraded');
    // Not five seconds later: the confirming look has to be on a different UTC day.
    expect(row.exhausted_until).toBe('2026-12-14T00:00:00.000Z');
  });
});

describe('failures that are not limits still take the model out of routing for a while', () => {
  const at = (status: number, body = '') => {
    const ledger = emptyLedger();
    const r = recordHttp(ledger, groq, { status, headers: {}, body }, T0, half);
    return { r, ledger, until: Date.parse(findRow(ledger, groq)!.exhausted_until!) - T0 };
  };
  it('a rejected key rests an hour, a rejected request 15 minutes', () => {
    expect(at(401).until).toBe(3600_000);
    expect(at(400).until).toBe(15 * 60_000);
    expect(at(413).until).toBe(15 * 60_000);
  });
  it('no answer at all (offline) is transient and backs off further each time', () => {
    const { r, ledger, until } = at(0);
    expect(r.outcome).toBe('transient');
    let last = until;
    for (let i = 0; i < 4; i++) {
      recordHttp(ledger, groq, { status: 0, headers: {}, body: '' }, T0, half);
      const next = Date.parse(findRow(ledger, groq)!.exhausted_until!) - T0;
      expect(next).toBeGreaterThan(last);
      last = next;
    }
    recordHttp(ledger, groq, { status: 200, headers: {}, body: '', tokensUsed: 1 }, T0, half);
    expect(findRow(ledger, groq)?.consecutive_transient).toBe(0);
  });
  it('a refusal by the proxy is remembered, and never shortens a longer wait', () => {
    const ledger = emptyLedger();
    recordRefusedUntil(ledger, groq, T0 + 60_000, 'tpm', T0);
    expect(admit(ledger, groq, { tokens: 1 }, T0)).toMatchObject({ until: T0 + 60_000 });
    recordRefusedUntil(ledger, groq, T0 + 1_000, 'rpm', T0);
    expect(admit(ledger, groq, { tokens: 1 }, T0)).toMatchObject({ until: T0 + 60_000 });
  });
});

describe('OpenRouter /key usage readout (captured shape)', () => {
  it('feeds rpd readout with reset at next UTC midnight', () => {
    const ledger = emptyLedger();
    recordDailyRequestReadout(ledger, orFree, { used: 50, limit: 50, remaining: 0 }, T0);
    expect(admit(ledger, orFree, { tokens: 1 }, T0)).toMatchObject({
      ok: false,
      until: Date.parse('2026-12-14T00:00:00Z'),
    });
  });
});

describe('ledger.json round trip', () => {
  it('survives JSON serialisation and zod validation', () => {
    const ledger = emptyLedger();
    recordHttp(
      ledger,
      groq,
      { status: 200, headers: fixture('groq/chat-ok').headers, body: '', tokensUsed: 10 },
      T0,
      half,
    );
    const again = Ledger.parse(JSON.parse(JSON.stringify(ledger)));
    expect(again).toEqual(ledger);
  });
  it('rejects a corrupted file clearly', () => {
    const r = Ledger.safeParse({ rows: [{ provider: 'x' }] });
    expect(r.success).toBe(false);
  });
});

describe('Claude subscription limits', () => {
  it('a session or weekly limit blocks admission until its reset; the later one wins', () => {
    const reg = shippedRegistry();
    const h = handle(reg, 'claude-code/default');
    const ledger = emptyLedger();
    const now = Date.parse('2026-12-13T20:00:00Z');
    expect(admit(ledger, h, { tokens: 1 }, now).ok).toBe(true);
    ledger.subscription.session_exhausted_until = '2026-12-13T22:15:00Z';
    let a = admit(ledger, h, { tokens: 1 }, now);
    expect(a).toMatchObject({ ok: false, kind: 'wait', until: Date.parse('2026-12-13T22:15:00Z') });
    ledger.subscription.weekly_exhausted_until = '2026-12-15T00:00:00Z';
    a = admit(ledger, h, { tokens: 1 }, now);
    expect(a).toMatchObject({ ok: false, until: Date.parse('2026-12-15T00:00:00Z') });
    // Free-tier models are unaffected by the subscription's state.
    expect(admit(ledger, handle(reg, 'groq/openai/gpt-oss-120b'), { tokens: 1 }, now).ok).toBe(
      true,
    );
  });
});

describe("Groq's output-tokens-per-minute limit (seen live 2026-12-13)", () => {
  const body =
    '{"error":{"message":"Request too large for model `qwen/qwen3.8-27b` in organization `org_x` service tier `on_demand` on output tokens per minute (OTPM): Limit 1000, Requested 3064. The request\'s expected output tokens exceed the enforced limit; reduce max_tokens","type":"tokens","code":"rate_limit_exceeded"}}';
  it('is a short wait, not "too large": the same request passed seconds later', () => {
    const signals = { headers: {}, exhausted_http: [429], removed_http: [402, 403, 404] };
    expect(classifyHttp(429, body, signals as never)).toBe('rate_limited');
    // The input-side wording still means the request can never fit.
    expect(
      classifyHttp(
        413,
        'Request too large for model on tokens per minute (TPM): Limit 8000, Requested 9100',
        signals as never,
      ),
    ).toBe('too_large');
  });
});
