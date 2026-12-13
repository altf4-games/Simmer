import { readFileSync } from 'node:fs';
import { findModel, parseRegistry, type Registry } from '../src/registry/index.ts';
import type { ModelHandle } from '../src/ledger/index.ts';

export const ROOT = new URL('../../../', import.meta.url);

export function shippedRegistry(): Registry {
  return parseRegistry(readFileSync(new URL('registry/providers.yml', ROOT), 'utf8'));
}

export function handle(reg: Registry, key: string): ModelHandle {
  const ref = findModel(reg, key);
  if (!ref) throw new Error(`no model ${key}`);
  return { provider: ref.provider, model: ref.model };
}

export interface Fixture {
  status: number;
  headers: Record<string, string>;
  body_excerpt: string;
}

export function fixture(path: string): Fixture {
  return JSON.parse(
    readFileSync(new URL(`fixtures/headers/${path}.json`, ROOT), 'utf8'),
  ) as Fixture;
}

/** Deterministic rng for jitter. */
export const half = () => 0.5;
