import { describe, expect, it } from 'vitest';
import { emptyLedger, recordHttp } from '../src/ledger/index.ts';
import { canSplit, ladderRungs, nextStep, splitStory } from '../src/loop/ladder.ts';
import { route } from '../src/loop/router.ts';
import { config, failed, story } from './fixtures.ts';
import { half, handle, shippedRegistry } from './helpers.ts';

const reg = shippedRegistry();
const T0 = Date.parse('2026-12-13T18:00:00Z');
const paid = { policy: 'free_first', budget: { per_night_usd: 2, total_usd: 10 } };

describe('ladder', () => {
  it('free_only: first -> retry_same -> stronger_free -> split -> park', () => {
    const c = config();
    expect(ladderRungs(c)).toEqual(['first', 'retry_same', 'stronger_free']);
    let s = story('S01', { acceptance: ['a', 'b'] });
    expect(nextStep(s, c)).toMatchObject({
      action: 'attempt',
      rung: 'first',
      kinds: ['free_api'],
      feedFailure: false,
    });
    s = { ...s, attempts: [failed('groq/x', 'first')] };
    expect(nextStep(s, c)).toMatchObject({
      action: 'attempt',
      rung: 'retry_same',
      feedFailure: true,
    });
    s = { ...s, attempts: [...s.attempts, failed('groq/x', 'retry_same')] };
    expect(nextStep(s, c)).toMatchObject({
      action: 'attempt',
      rung: 'stronger_free',
      minStrength: 4,
      preferStrongest: true,
    });
    s = { ...s, attempts: [...s.attempts, failed('groq/y', 'stronger_free')] };
    expect(nextStep(s, c)).toEqual({ action: 'split' });
  });

  it('parks instead of splitting when two models fail one test the same way (suspect test)', () => {
    const c = config();
    const same = (model: string, rung: 'first' | 'retry_same' | 'stronger_free', dir: string) => ({
      ...failed(model, rung),
      tests_failed: ['tests/acceptance/s03.test.ts > prints the name'],
      failure_excerpt: `AssertionError: expected '1 2 12 /tmp/${dir}/hello.txt' to be '1 2 12 hello.txt'`,
    });
    const s = story('S03', {
      acceptance: ['a', 'b'],
      attempts: [
        same('groq/x', 'first', 'a'),
        same('groq/x', 'retry_same', 'b'),
        same('groq/y', 'stronger_free', 'c'),
      ],
    });
    const step = nextStep(s, c);
    expect(step.action).toBe('park');
    expect(step).toMatchObject({
      reason: expect.stringMatching(/^the test may be wrong: 2 models/),
    });
    expect((step as { reason: string }).reason).toContain("to be '1 2 12 hello.txt'");
  });

  it('a manual retry restarts the ladder from the first rung, history kept', () => {
    const c = config();
    let s = story('S01', { size_class: 'XS' });
    for (const r of ['first', 'retry_same', 'stronger_free'] as const)
      s = { ...s, attempts: [...s.attempts, failed('m', r)] };
    expect(nextStep(s, c).action).toBe('park');
    s = { ...s, status: 'pending', retry_from: s.attempts.length };
    expect(nextStep(s, c)).toMatchObject({ action: 'attempt', rung: 'first', feedFailure: false });
    expect(s.attempts).toHaveLength(3);
  });

  it('free_only never reaches a paid rung', () => {
    const c = config();
    let s = story('S01', { size_class: 'XS' });
    for (const r of ['first', 'retry_same', 'stronger_free'] as const)
      s = { ...s, attempts: [...s.attempts, failed('m', r)] };
    const step = nextStep(s, c);
    expect(step).toMatchObject({ action: 'park' });
  });

  it('free_first escalates to paid after the free rungs', () => {
    const c = config(paid);
    let s = story('S01');
    for (const r of ['first', 'retry_same', 'stronger_free'] as const)
      s = { ...s, attempts: [...s.attempts, failed('m', r)] };
    expect(nextStep(s, c)).toMatchObject({
      action: 'attempt',
      rung: 'cheap_paid',
      kinds: ['paid_api'],
    });
    s = { ...s, attempts: [...s.attempts, failed('m', 'cheap_paid')] };
    expect(nextStep(s, c)).toMatchObject({ action: 'attempt', rung: 'strong_paid' });
  });

  it('strong_paid includes the subscription when Claude mode is on', () => {
    const c = config({ ...paid, claude: { mode: 'local' } });
    let s = story('S01');
    for (const r of ['first', 'retry_same', 'stronger_free', 'cheap_paid'] as const)
      s = { ...s, attempts: [...s.attempts, failed('m', r)] };
    expect(nextStep(s, c)).toMatchObject({
      rung: 'strong_paid',
      kinds: ['paid_api', 'agent_subscription'],
    });
  });

  it('caps: attempts and tokens per story', () => {
    const c = config({ caps: { max_attempts_per_story: 2 } });
    const s = story('S01', {
      size_class: 'XS',
      attempts: [failed('m', 'first'), failed('m', 'retry_same')],
    });
    expect(nextStep(s, c)).toMatchObject({
      action: 'park',
      reason: expect.stringMatching(/2 attempts/),
    });
    const t = story('S02', { size_class: 'XS', attempts: [failed('m', 'first', 500_000)] });
    expect(nextStep(t, config())).toMatchObject({
      action: 'park',
      reason: expect.stringMatching(/token cap/),
    });
  });

  it('waiting out limits never uses up the caps; rejected requests do', () => {
    const wait = { ...failed('groq/x', 'first', 90_000), result: 'error', error_kind: 'wait' };
    const s = (error_kind: 'wait' | 'rejected') =>
      story('S01', {
        attempts: Array.from({ length: 12 }, () => ({ ...wait, error_kind }) as never),
      });
    expect(nextStep(s('wait'), config())).toMatchObject({ action: 'attempt', rung: 'first' });
    expect(nextStep(s('rejected'), config())).toMatchObject({ action: 'park' });
  });
  it('parks after repeated blocked (forbidden path / unknown package) attempts', () => {
    const b = { ...failed('m', 'first'), result: 'blocked' as const };
    const s = story('S01', { attempts: [b, { ...b, rung: 'retry_same' }] });
    expect(nextStep(s, config())).toMatchObject({ action: 'park' });
  });

  it('split divides acceptance tests and chains the halves', () => {
    const s = story('S07', {
      acceptance: ['t1', 't2', 't3'],
      size_class: 'M',
      depends_on: ['S03'],
    });
    expect(canSplit(s, config())).toBe(true);
    const [a, b] = splitStory(s);
    expect(a).toMatchObject({
      id: 'S07a',
      parent: 'S07',
      acceptance: ['t1', 't2'],
      size_class: 'S',
      depends_on: ['S03'],
    });
    expect(b).toMatchObject({ id: 'S07b', acceptance: ['t3'], depends_on: ['S03', 'S07a'] });
    expect(canSplit(a, config())).toBe(false); // depth 1 is the default max
  });
});

describe('router', () => {
  const keys = ['groq', 'gemini', 'openrouter', 'anthropic'];
  const req = {
    tier: 'implementer' as const,
    kinds: ['free_api' as const],
    tokens: 5000,
    minStrength: 1,
    preferStrongest: false,
    keysPresent: keys,
  };

  it('private code never goes to providers that may train on inputs', () => {
    const d = route(reg, emptyLedger(), config(), req, T0);
    expect(d.kind).toBe('go');
    if (d.kind === 'go') expect(d.ref.provider.id).toBe('groq');
  });

  it('public code may use any free provider; prefers most remaining daily budget', () => {
    const c = config({ privacy: { private_code: false } });
    const d = route(reg, emptyLedger(), c, req, T0);
    // Gemini has no known RPD (treated as unbounded) so it ranks first, strongest among those.
    expect(d.kind === 'go' && d.ref.key).toBe('gemini/gemini-flash-latest');
  });

  it('requires a key', () => {
    const d = route(reg, emptyLedger(), config(), { ...req, keysPresent: [] }, T0);
    expect(d.kind).toBe('none');
  });

  it('free_only makes zero paid choices even if asked for paid kinds', () => {
    const d = route(reg, emptyLedger(), config(), { ...req, kinds: ['paid_api'] }, T0);
    expect(d.kind).toBe('none');
  });

  it('paid models with unknown price are refused', () => {
    const unpriced = reg.map((p) => ({
      ...p,
      models: p.models.map((m) => ({ ...m, price_usd_per_mtok: null })),
    }));
    const d = route(unpriced, emptyLedger(), config(paid), { ...req, kinds: ['paid_api'] }, T0);
    expect(d).toMatchObject({ kind: 'none' });
    if (d.kind === 'none') expect(d.reasons.join()).toMatch(/price unknown/);
  });

  it('when every model is rate limited, returns the earliest reset', () => {
    const ledger = emptyLedger();
    for (const k of [
      'groq/openai/gpt-oss-120b',
      'groq/openai/gpt-oss-20b',
      'groq/qwen/qwen3.8-27b',
    ]) {
      recordHttp(
        ledger,
        handle(reg, k),
        { status: 429, headers: { 'retry-after': k.includes('20b') ? '30' : '90' }, body: '' },
        T0,
        half,
      );
    }
    const d = route(reg, ledger, config(), req, T0 + 1);
    expect(d).toMatchObject({ kind: 'wait', until: T0 + 30_000 });
  });

  it('retry_same stays on the same model', () => {
    const d = route(reg, emptyLedger(), config(), { ...req, sameAs: 'groq/qwen/qwen3.8-27b' }, T0);
    expect(d.kind === 'go' && d.ref.key).toBe('groq/qwen/qwen3.8-27b');
  });

  it('stronger rung prefers the strongest eligible model', () => {
    const d = route(
      reg,
      emptyLedger(),
      config(),
      { ...req, minStrength: 4, preferStrongest: true },
      T0,
    );
    expect(d.kind === 'go' && d.ref.key).toBe('groq/openai/gpt-oss-120b');
  });

  it('stronger rung picks a model that has not failed this story yet (the cookie S03 loop)', () => {
    const tried = ['groq/openai/gpt-oss-120b'];
    const d = route(
      reg,
      emptyLedger(),
      config(),
      { ...req, preferStrongest: true, avoid: tried },
      T0,
    );
    expect(d.kind).toBe('go');
    expect(d.kind === 'go' && d.ref.key).not.toBe('groq/openai/gpt-oss-120b');
    // When the tried model is the only one strong enough, it is still used rather than nothing.
    const only = route(
      reg,
      emptyLedger(),
      config(),
      { ...req, minStrength: 4, preferStrongest: true, avoid: tried },
      T0,
    );
    expect(only.kind === 'go' && only.ref.key).toBe('groq/openai/gpt-oss-120b');
  });
});

import { Config as ConfigSchema } from '../src/config.ts';

describe('the privacy default', () => {
  it('is off, so every free tier with a key is used (OpenRouter included)', () => {
    expect(ConfigSchema.parse({}).privacy.private_code).toBe(false);
  });
});
