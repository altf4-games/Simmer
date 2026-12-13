import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { z } from 'zod';
import {
  BRAND,
  Config,
  emptyLedger,
  emptyState,
  formatZodIssues,
  Ledger,
  mergeRegistries,
  parseRegistry,
  type Registry,
  State,
  Stories,
} from '@simmer/core';

/** File names on the state branch. Plain JSON and Markdown so people can read and repair them. */
export const STATE_FILES = {
  spec: 'spec.md',
  stories: 'stories.json',
  ledger: 'ledger.json',
  velocity: 'velocity.json',
  state: 'state.json',
  progress: 'progress.md',
  report: 'REPORT.md',
  /** House rules from the user's RECIPE.md, sent with every story. */
  guide: 'guide.md',
} as const;

/** Files in the user's repo (default branch) under simmer/. */
export const CONFIG_FILES = {
  config: `${BRAND.configDir}/config.yml`,
  providers: `${BRAND.configDir}/providers.yml`,
} as const;

export class StateFileError extends Error {
  readonly file: string;
  readonly issues: string[];
  constructor(file: string, issues: string[]) {
    super(
      `${file} is not valid:\n  - ${issues.join('\n  - ')}\nFix it by hand (it is plain JSON/YAML) or restore it from git history on the ${BRAND.stateBranch} branch.`,
    );
    this.name = 'StateFileError';
    this.file = file;
    this.issues = issues;
  }
}

export function readText(path: string): string | undefined {
  return existsSync(path) ? readFileSync(path, 'utf8') : undefined;
}

/** Read and validate a JSON file. Missing file returns `fallback()`; a broken file fails clearly. */
export function readJson<S extends z.ZodType>(
  path: string,
  schema: S,
  fallback: () => z.infer<S>,
): z.infer<S> {
  const text = readText(path);
  if (text === undefined) return fallback();
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new StateFileError(path, [`JSON syntax error: ${(e as Error).message}`]);
  }
  const r = schema.safeParse(raw);
  if (!r.success) throw new StateFileError(path, formatZodIssues(r.error, raw));
  return r.data;
}

/** Atomic write: temp file then rename, so a killed run never leaves half a file. */
export function writeText(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, text);
  renameSync(tmp, path);
}

export function writeJson(path: string, value: unknown): void {
  writeText(path, JSON.stringify(value, null, 2) + '\n');
}

export function loadConfig(repoDir: string): Config {
  const path = join(repoDir, CONFIG_FILES.config);
  const text = readText(path);
  if (text === undefined) return Config.parse({});
  let raw: unknown;
  try {
    raw = parseYaml(text) ?? {};
  } catch (e) {
    throw new StateFileError(path, [`YAML syntax error: ${(e as Error).message}`]);
  }
  const r = Config.safeParse(raw);
  if (!r.success) throw new StateFileError(path, formatZodIssues(r.error, raw));
  return r.data;
}

/** Shipped registry merged with the user's override (simmer/providers.yml), if any. */
export function loadRegistry(repoDir: string, shipped: string): Registry {
  const base = parseRegistry(shipped, 'built-in registry');
  const userPath = join(repoDir, CONFIG_FILES.providers);
  const user = readText(userPath);
  return user === undefined ? base : mergeRegistries(base, parseRegistry(user, userPath));
}

export interface Workspace {
  config: Config;
  registry: Registry;
  stories: Stories | null;
  ledger: Ledger;
  state: State;
  progress: string;
  spec: string | undefined;
  guide: string | undefined;
}

export function loadWorkspace(
  repoDir: string,
  stateDir: string,
  shippedRegistry: string,
): Workspace {
  const p = (f: string) => join(stateDir, f);
  return {
    config: loadConfig(repoDir),
    registry: loadRegistry(repoDir, shippedRegistry),
    stories: existsSync(p(STATE_FILES.stories))
      ? readJson(p(STATE_FILES.stories), Stories, () => null as never)
      : null,
    ledger: readJson(p(STATE_FILES.ledger), Ledger, emptyLedger),
    state: readJson(p(STATE_FILES.state), State, emptyState),
    progress: readText(p(STATE_FILES.progress)) ?? '',
    spec: readText(p(STATE_FILES.spec)),
    guide: readText(p(STATE_FILES.guide)),
  };
}

export function saveState(
  stateDir: string,
  ws: Pick<Workspace, 'stories' | 'ledger' | 'state' | 'progress'>,
): void {
  const p = (f: string) => join(stateDir, f);
  if (ws.stories) writeJson(p(STATE_FILES.stories), Stories.parse(ws.stories));
  writeJson(p(STATE_FILES.ledger), Ledger.parse(ws.ledger));
  writeJson(p(STATE_FILES.state), State.parse(ws.state));
  writeText(p(STATE_FILES.progress), ws.progress || '# Progress notes\n');
}
