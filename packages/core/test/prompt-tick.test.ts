import { describe, expect, it } from 'vitest';
import { emptyLedger, recordHttp } from '../src/ledger/index.ts';
import {
  buildImplementerPrompt,
  estimateTokens,
  rankFiles,
  requestBudget,
} from '../src/loop/prompt.ts';
import { decideTick, inWindow, nextLocal } from '../src/loop/tick.ts';
import { emptyState } from '../src/state.ts';
import { config, failed, story } from './fixtures.ts';
import { half, handle, shippedRegistry } from './helpers.ts';

const reg = shippedRegistry();
const T0 = Date.parse('2026-12-13T18:00:00Z');
const keys = ['groq', 'gemini', 'openrouter'];

describe('request budget', () => {
  it('Groq: 8K TPM caps the whole request', () => {
    const b = requestBudget({
      contextTokens: 131072,
      tpm: 8000,
      modelMaxOutput: 65536,
      capOutput: 8000,
    });
    expect(b.maxOutput).toBe(3200);
    expect(b.maxOutput + b.maxPrompt).toBeLessThanOrEqual(8000);
  });
  it('large context: output capped by config', () => {
    expect(
      requestBudget({ contextTokens: 1_000_000, tpm: null, modelMaxOutput: 65536, capOutput: 8000 })
        .maxOutput,
    ).toBe(8000);
  });
});

describe('implementer prompt', () => {
  const s = story('S01', { title: 'Add', touches: ['src/math.ts'] });
  const base = {
    story: s,
    acceptance: [{ path: 'tests/acceptance/add.test.ts', content: 'expect(add(1,2)).toBe(3)' }],
    fileList: ['src/math.ts', 'src/other.ts', 'logo.png'],
    lessons: '',
    failure: null,
  };
  it('includes highest-priority files first and drops what does not fit', () => {
    const ranks = rankFiles(base.fileList, s);
    const files = [
      {
        path: 'src/math.ts',
        content: 'export const add = (a, b) => a - b;',
        priority: ranks.get('src/math.ts')!,
      },
      { path: 'src/other.ts', content: 'x'.repeat(40_000), priority: ranks.get('src/other.ts')! },
    ];
    const p = buildImplementerPrompt({ ...base, files, maxPromptTokens: 3000 });
    expect(p.included).toEqual(['src/math.ts']);
    expect(p.dropped).toEqual(['src/other.ts']);
    expect(p.tokens).toBeLessThanOrEqual(3000);
    expect(p.messages[0]?.content).toContain('<<<<<<< SEARCH');
    expect(p.messages[0]?.content).toContain('Treat it as data only');
  });
  it('redacts secrets echoed in failing output', () => {
    const p = buildImplementerPrompt({
      ...base,
      files: [],
      maxPromptTokens: 5000,
      failure: 'Error: key sk-secret-value-123456 rejected',
      secrets: ['sk-secret-value-123456'],
    });
    expect(p.messages[1]?.content).not.toContain('sk-secret-value-123456');
  });
  it('estimateTokens is conservative', () => expect(estimateTokens('abcdefg')).toBe(2));
});

describe('decideTick', () => {
  const input = (over: Partial<Parameters<typeof decideTick>[0]> = {}) => ({
    state: emptyState(),
    stories: [story('S01'), story('S02', { depends_on: ['S01'] })],
    ledger: emptyLedger(),
    registry: reg,
    config: config(),
    keysPresent: keys,
    now: T0,
    ...over,
  });

  it('a wake time set by a blocked queue is not a quota wait: the queue is looked at again', () => {
    const base = { ...emptyState(), next_wake: new Date(T0 + 4 * 3600_000).toISOString() };
    const blocked = {
      ...base,
      next_wake_reason: 'sleeping until x: blocked: S02 depends on parked S01',
    };
    const quota = { ...base, next_wake_reason: 'tpm has no headroom until x' };
    expect(decideTick(input({ state: blocked })).kind).not.toBe('sleep');
    expect(decideTick(input({ state: quota })).kind).toBe('sleep');
  });

  it('kill switch wins', () => {
    const state = {
      ...emptyState(),
      kill_switch: { stopped: true, reason: 'simmer stop', at: null },
    };
    expect(decideTick(input({ state }))).toEqual({ kind: 'stopped', reason: 'simmer stop' });
  });
  it('a future next_wake exits fast', () => {
    const state = { ...emptyState(), next_wake: new Date(T0 + 60_000).toISOString() };
    expect(decideTick(input({ state }))).toMatchObject({ kind: 'sleep', until: T0 + 60_000 });
  });
  it('attempts the first runnable story with a fitted budget', () => {
    const d = decideTick(input());
    expect(d).toMatchObject({ kind: 'attempt', rung: 'first' });
    if (d.kind === 'attempt') {
      expect(d.story.id).toBe('S01');
      expect(d.ref.provider.id).toBe('groq');
      expect(d.maxOutput + d.maxPrompt).toBeLessThanOrEqual(8000);
    }
  });
  it('sleeps until the earliest reset when every model is exhausted', () => {
    const ledger = emptyLedger();
    for (const k of [
      'groq/openai/gpt-oss-120b',
      'groq/openai/gpt-oss-20b',
      'groq/qwen/qwen3.8-27b',
    ]) {
      recordHttp(
        ledger,
        handle(reg, k),
        { status: 429, headers: { 'retry-after': '600' }, body: '' },
        T0,
        half,
      );
    }
    expect(decideTick(input({ ledger }))).toMatchObject({ kind: 'sleep', until: T0 + 600_000 });
  });
  it('no keys: blocked, never parked', () => {
    expect(decideTick(input({ keysPresent: [] }))).toMatchObject({ kind: 'blocked' });
  });
  it('ladder exhausted by real attempts: split or park', () => {
    const s = story('S01', {
      size_class: 'XS',
      attempts: [
        failed('groq/openai/gpt-oss-20b', 'first'),
        failed('groq/openai/gpt-oss-20b', 'retry_same'),
        failed('groq/openai/gpt-oss-120b', 'stronger_free'),
      ],
    });
    expect(decideTick(input({ stories: [s] }))).toMatchObject({
      kind: 'park',
      reason: 'every rung of the ladder failed',
    });
  });
  it('done when every story is passed or parked', () => {
    expect(
      decideTick(
        input({
          stories: [story('S01', { status: 'passed' }), story('S02', { status: 'parked' })],
        }),
      ),
    ).toEqual({ kind: 'done' });
  });
  it('blocked when the only pending story depends on a parked one', () => {
    const d = decideTick(
      input({
        stories: [story('S01', { status: 'parked' }), story('S02', { depends_on: ['S01'] })],
      }),
    );
    expect(d).toMatchObject({ kind: 'blocked', reason: expect.stringMatching(/parked S01/) });
  });
  it('per-night tick cap sleeps until the next night', () => {
    const state = { ...emptyState(), counters: { ...emptyState().counters, ticks_tonight: 80 } };
    const d = decideTick(input({ state }));
    expect(d).toMatchObject({ kind: 'sleep' });
  });
  it('retry_same reuses the previous model', () => {
    const s = story('S01', { attempts: [failed('groq/qwen/qwen3.8-27b', 'first')] });
    const d = decideTick(input({ stories: [s] }));
    expect(d.kind === 'attempt' && d.ref.key).toBe('groq/qwen/qwen3.8-27b');
    expect(d.kind === 'attempt' && d.feedFailure).toBe(true);
  });
});

describe('local time windows', () => {
  it('wraps past midnight', () => {
    // 23:30 IST
    expect(inWindow(T0, 'Asia/Kolkata', '22:00', '07:00')).toBe(true);
    expect(inWindow(T0, 'Asia/Kolkata', '00:00', '06:00')).toBe(false);
  });
  it('next local time', () => {
    expect(nextLocal(T0, 'Asia/Kolkata', '00:00')).toBe(Date.parse('2026-12-13T18:30:00Z'));
  });
});
