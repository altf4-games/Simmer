import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  Config,
  emptyLedger,
  findModel,
  type ModelRef,
  parseRegistry,
  SHIPPED_REGISTRY,
  spend,
} from '@simmer/core';
import { callModel, readDailyRequests } from '../src/proxy.ts';

const NOW = Date.parse('2026-12-13T18:00:00Z');
const reg = parseRegistry(SHIPPED_REGISTRY);
const anthropic = reg.find((p) => p.id === 'anthropic')!;
// Illustrative price for the arithmetic, not a real one.
const paid: ModelRef = {
  key: 'anthropic/test',
  provider: anthropic,
  model: {
    ...anthropic.models[0]!,
    price_usd_per_mtok: {
      input: 1,
      output: 100,
      verified: { date: '2026-12-13', source: 'test', confidence: 'low' },
    },
  },
};
const config = Config.parse({
  policy: 'paid_only',
  budget: { per_night_usd: 5, total_usd: 5, per_story_usd: 5 },
});

function call(fetchImpl: typeof fetch, over: Partial<Parameters<typeof callModel>[0]> = {}) {
  const ledger = emptyLedger();
  return callModel({
    ref: paid,
    messages: [{ role: 'user', content: 'x'.repeat(400) }],
    maxTokens: 1000,
    key: 'test-key',
    ledger,
    config,
    night: '2026-12-13',
    story: 'S01',
    now: NOW,
    fetchImpl,
    ...over,
  }).then((out) => ({ out, spent: spend(ledger, '2026-12-13', 'S01').total }));
}

const reply = (status: number, body: string) =>
  (async () => new Response(body, { status })) as typeof fetch;

describe('money is counted whatever happens to the call', () => {
  it('a broken connection counts the worst case: the provider may have billed it', async () => {
    const { out, spent } = await call((async () => {
      throw new Error('socket hang up');
    }) as typeof fetch);
    expect(out).toMatchObject({ ok: false, status: 0 });
    expect(out.usd).toBeGreaterThanOrEqual(0.1); // 1000 output tokens at $100/M
    expect(spent).toBe(out.usd);
  });
  it('a body that breaks off mid-read does not throw, and counts too', async () => {
    const body = new ReadableStream({ pull: (c) => c.error(new Error('terminated')) });
    const { out } = await call((async () => new Response(body, { status: 200 })) as typeof fetch);
    expect(out).toMatchObject({ ok: false, status: 0, error: expect.stringMatching(/terminated/) });
    expect(out.usd).toBeGreaterThan(0);
  });
  it('a request turned away before any work costs nothing', async () => {
    for (const status of [400, 401, 429, 529])
      expect((await call(reply(status, '{"error":{}}'))).spent).toBe(0);
  });
  it('a finished call costs its measured usage', async () => {
    const { spent } = await call(
      reply(
        200,
        JSON.stringify({
          content: [{ type: 'text', text: 'ok' }],
          usage: { input_tokens: 1000, output_tokens: 10 },
        }),
      ),
    );
    expect(spent).toBeCloseTo(0.002, 10);
  });
});

describe('refusals', () => {
  it('say when the call could go through, so the same model is not picked again', async () => {
    const ref = findModel(reg, 'groq/openai/gpt-oss-20b')!;
    const ledger = emptyLedger();
    const { recordRefusedUntil } = await import('@simmer/core');
    recordRefusedUntil(ledger, ref, NOW + 60_000, 'test', NOW);
    const { out } = await call(reply(200, '{}'), { ref, ledger, config: Config.parse({}) });
    expect(out).toMatchObject({ refusedUntil: NOW + 60_000 });
    expect(out.refused).toMatch(/ledger refuses/);
  });
});

describe('OpenRouter daily readout', () => {
  it('parses the captured /key answer and survives failures', async () => {
    const f = JSON.parse(
      readFileSync(
        new URL('../../../fixtures/headers/openrouter/key.json', import.meta.url),
        'utf8',
      ),
    ) as { body_excerpt: string };
    const urls: string[] = [];
    const ok = (async (u: string) => {
      urls.push(u);
      return new Response(f.body_excerpt);
    }) as unknown as typeof fetch;
    expect(await readDailyRequests('https://openrouter.ai/api/v1', 'k', ok)).toEqual({
      used: 0,
      limit: 50,
      remaining: 50,
    });
    expect(urls).toEqual(['https://openrouter.ai/api/v1/key']);
    expect(await readDailyRequests('https://x', 'k', reply(500, 'no'))).toBeNull();
    expect(await readDailyRequests('https://x', 'k', reply(200, '<html>'))).toBeNull();
  });
});
