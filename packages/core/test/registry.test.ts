import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  allModels,
  findModel,
  limitsFor,
  mergeRegistries,
  parseRegistry,
  RegistryError,
  registryWarnings,
} from '../src/registry/index.ts';

const shipped = readFileSync(new URL('../../../registry/providers.yml', import.meta.url), 'utf8');

describe('shipped registry', () => {
  const reg = parseRegistry(shipped);

  it('parses and has the core providers', () => {
    const ids = reg.map((p) => p.id);
    expect(ids).toEqual(
      expect.arrayContaining(['groq', 'gemini', 'openrouter', 'anthropic', 'claude-code']),
    );
  });

  it('every entry has a verified date and source', () => {
    for (const p of reg) {
      expect(p.verified.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(p.verified.source.length).toBeGreaterThan(5);
    }
  });

  it('never ships an invented price: paid prices are null until recorded with a source', () => {
    for (const m of allModels(reg)) {
      if (m.model.price_usd_per_mtok !== null)
        expect(m.model.price_usd_per_mtok.verified).toBeDefined();
    }
  });

  it('Groq header semantics: requests header is per day, tokens header is per minute', () => {
    const groq = reg.find((p) => p.id === 'groq');
    expect(groq?.signals.remaining_requests_is).toBe('rpd');
    expect(groq?.signals.remaining_tokens_is).toBe('tpm');
  });

  it('Gemini daily limits reset at midnight Pacific', () => {
    const ref = findModel(reg, 'gemini/gemini-flash-latest');
    expect(ref).toBeDefined();
    const gemini = reg.find((p) => p.id === 'gemini');
    expect(gemini?.reset.rpd).toBe('fixed_daily:America/Los_Angeles');
  });

  it('normalises Groq limits into windows', () => {
    const ref = findModel(reg, 'groq/openai/gpt-oss-120b');
    expect(ref).toBeDefined();
    const limits = limitsFor(ref!.provider, ref!.model);
    const byName = Object.fromEntries(limits.map((l) => [l.name, l]));
    expect(byName.tpm?.window).toEqual({ kind: 'continuous', ms: 60_000 });
    expect(byName.rpd?.window).toMatchObject({ kind: 'rolling', uncertain: true });
    expect(byName.tpd?.size).toBe(200_000);
    expect(byName.tpm?.unit).toBe('tokens');
  });

  it('warns on paid models without prices and on training data terms', () => {
    const unpriced = reg.map((p) => ({
      ...p,
      models: p.models.map((m) => ({ ...m, price_usd_per_mtok: null })),
    }));
    const w = registryWarnings(unpriced, { now: Date.parse('2026-12-14T00:00:00Z') });
    expect(w.some((x) => x.provider === 'anthropic' && /price unknown/.test(x.message))).toBe(true);
    expect(w.some((x) => x.provider === 'gemini' && /training/.test(x.message))).toBe(true);
  });

  it('warns when stale', () => {
    const w = registryWarnings(reg, { now: Date.parse('2027-06-01T00:00:00Z') });
    expect(w.filter((x) => /last verified/.test(x.message)).length).toBe(reg.length);
  });
});

describe('invalid registries fail clearly', () => {
  const base = `
- id: x
  name: X
  kind: free_api
  compat: openai
  base_url: https://example.com/v1
  key_env: X_KEY
  scope: org
  verified: { date: 2026-12-13, source: test, confidence: low }
  data_terms: { trains_on_inputs: unknown, confidence: low }
`;
  it('accepts a minimal entry', () => {
    expect(parseRegistry(base)).toHaveLength(1);
  });
  it('names the provider in the error', () => {
    try {
      parseRegistry(base.replace('scope: org', 'scope: galaxy'));
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(RegistryError);
      expect((e as RegistryError).issues[0]).toMatch(/provider "x"\.scope/);
    }
  });
  it('rejects an unknown time zone in a reset rule', () => {
    expect(() => parseRegistry(base + '  reset: { rpd: "fixed_daily:Mars/Olympus" }\n')).toThrow(
      /reset must be/,
    );
  });
  it('rejects a missing base_url for API providers', () => {
    expect(() => parseRegistry(base.replace('  base_url: https://example.com/v1\n', ''))).toThrow(
      /base_url/,
    );
  });
  it('rejects duplicate provider ids', () => {
    expect(() => parseRegistry(base + base)).toThrow(/duplicate provider id/);
  });
  it('reports YAML syntax errors', () => {
    expect(() => parseRegistry('- id: [unclosed')).toThrow(/YAML syntax error/);
  });
  it('treats an empty file as an empty registry', () => {
    expect(parseRegistry('')).toEqual([]);
  });
});

describe('mergeRegistries', () => {
  it('user override replaces by id and appends new ids', () => {
    const reg = parseRegistry(shipped);
    const override = parseRegistry(shipped)
      .filter((p) => p.id === 'sambanova')
      .map((p) => ({ ...p, routable: true }));
    const merged = mergeRegistries(reg, override);
    expect(merged.find((p) => p.id === 'sambanova')?.routable).toBe(true);
    expect(merged).toHaveLength(reg.length);
  });
});

describe('embedded registry', () => {
  it('matches registry/providers.yml (run pnpm embed after editing)', async () => {
    const { SHIPPED_REGISTRY } = await import('../src/registry/shipped.ts');
    expect(SHIPPED_REGISTRY).toBe(shipped);
  });
});

describe('provider addresses', () => {
  const at = (url: string) => () =>
    parseRegistry(shipped.replace('https://api.groq.com/openai/v1', url));
  it('must be https, because the key travels in a header', () => {
    expect(at('http://evil.example/v1')).toThrow(/https/);
    expect(at('http://localhost.evil.example/v1')).toThrow(/https/);
    expect(at('file:///etc/passwd')).toThrow(/https/);
  });
  it('may be plain http on this machine', () => {
    expect(at('http://localhost:11434/v1')).not.toThrow();
    expect(at('http://127.0.0.1:8080/v1')).not.toThrow();
  });
});
