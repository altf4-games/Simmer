import { parse as parseYaml } from 'yaml';
import type { z } from 'zod';
import { Registry, type ModelEntry, type ProviderEntry } from './schema.ts';

export class RegistryError extends Error {
  readonly issues: string[];
  constructor(source: string, issues: string[]) {
    super(`${source} is not a valid provider registry:\n  - ${issues.join('\n  - ')}`);
    this.name = 'RegistryError';
    this.issues = issues;
  }
}

export function formatZodIssues(error: z.ZodError, root: unknown): string[] {
  return error.issues.map((issue) => {
    const path = issue.path
      .map((p) => (typeof p === 'number' ? `[${p}]` : `.${String(p)}`))
      .join('');
    // Name the provider by id when we can, so the user can find it in the file.
    let where = path || '(root)';
    const idx = issue.path[0];
    if (typeof idx === 'number' && Array.isArray(root)) {
      const entry: unknown = root[idx];
      if (entry && typeof entry === 'object' && 'id' in entry) {
        where = `provider "${String((entry as { id: unknown }).id)}"${path.replace(/^\[\d+\]/, '')}`;
      }
    }
    return `${where}: ${issue.message}`;
  });
}

/** Parse and validate `providers.yml` text. Throws `RegistryError` with readable issues. */
export function parseRegistry(text: string, source = 'providers.yml'): Registry {
  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch (e) {
    throw new RegistryError(source, [`YAML syntax error: ${(e as Error).message}`]);
  }
  const result = Registry.safeParse(raw ?? []);
  if (!result.success) throw new RegistryError(source, formatZodIssues(result.error, raw));
  return result.data;
}

export interface ModelRef {
  provider: ProviderEntry;
  model: ModelEntry;
  /** `provider/model`, the id used in stories.json attempts and the ledger. */
  key: string;
}

export function modelKey(providerId: string, modelId: string): string {
  return `${providerId}/${modelId}`;
}

export function allModels(registry: Registry): ModelRef[] {
  return registry.flatMap((provider) =>
    provider.models.map((model) => ({ provider, model, key: modelKey(provider.id, model.id) })),
  );
}

export function findModel(registry: Registry, key: string): ModelRef | undefined {
  return allModels(registry).find((m) => m.key === key);
}

/**
 * Merge a user override registry over the shipped one: providers with the same id are
 * replaced whole, new ids are appended. Keeps the override semantics obvious.
 */
export function mergeRegistries(base: Registry, override: Registry): Registry {
  const byId = new Map(base.map((p) => [p.id, p] as const));
  for (const p of override) byId.set(p.id, p);
  return [...byId.values()];
}
