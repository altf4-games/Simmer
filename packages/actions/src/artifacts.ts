import { join } from 'node:path';
import { z } from 'zod';

/**
 * Data passed between the jobs of one tick, as files in an artifact directory. Each job trusts
 * nothing it reads here: everything is zod-validated, and the publish job re-checks paths and
 * scans for keys before writing anything.
 */

export const ARTIFACTS = {
  decision: 'decision.json',
  generate: 'generate.json',
  prepare: 'prepare.json',
  test: 'test.json',
} as const;

export const Decision = z.object({
  kind: z.enum(['stopped', 'sleep', 'done', 'blocked', 'split', 'park', 'attempt', 'plan_needed']),
  reason: z.string().nullable().default(null),
  until: z.string().nullable().default(null),
  story: z.string().nullable().default(null),
  model: z.string().nullable().default(null),
  provider_kind: z.string().nullable().default(null),
  /** Name of the secret the generate job needs (never its value). */
  key_env: z.string().nullable().default(null),
  rung: z.string().nullable().default(null),
  max_output: z.number().int().nullable().default(null),
  max_prompt: z.number().int().nullable().default(null),
  feed_failure: z.boolean().default(false),
  run_id: z.string(),
  night: z.string(),
  decided_at: z.string(),
});
export type Decision = z.infer<typeof Decision>;

export const GenerateOut = z.object({
  run_id: z.string(),
  story: z.string(),
  model: z.string(),
  rung: z.string(),
  refused: z.string().nullable(),
  status: z.number().int(),
  headers: z.record(z.string(), z.string()),
  body_excerpt: z.string(),
  text: z.string().nullable(),
  usage: z.object({ input: z.number(), output: z.number(), total: z.number() }).nullable(),
  usd: z.number(),
  reservation: z.string().nullable(),
  error: z.string().nullable(),
  prompt_tokens: z.number().int(),
  included_files: z.array(z.string()),
  /** The output token limit the call was made with. */
  max_output: z.number().int().nullable().default(null),
  limit_event: z
    .object({ scope: z.string(), reset_at: z.string().nullable(), text: z.string() })
    .nullable()
    .default(null),
  at: z.string(),
});
export type GenerateOut = z.infer<typeof GenerateOut>;

export const PrepareOut = z.object({
  verdict: z.enum(['ok', 'malformed', 'blocked', 'skipped', 'park']),
  problems: z.array(z.string()),
  changed: z.array(z.string()),
  deleted: z.array(z.string()),
  dependencies: z.array(
    z.object({
      name: z.string(),
      range: z.string(),
      ok: z.boolean(),
      reason: z.string().nullable(),
    }),
  ),
  install: z.object({ ran: z.boolean(), ok: z.boolean(), log_excerpt: z.string() }),
});
export type PrepareOut = z.infer<typeof PrepareOut>;

export const TestOut = z.object({
  ran: z.boolean(),
  passed: z.boolean(),
  sandboxed: z.boolean(),
  exit_code: z.number().int(),
  failed_tests: z.array(z.string()),
  /** Truncated, key-redacted output for the next attempt and the report. */
  output_excerpt: z.string(),
  files: z.array(z.string()),
  duration_ms: z.number().int(),
  /** Tests that failed and then passed on an immediate rerun. */
  flaky: z.array(z.string()).default([]),
});
export type TestOut = z.infer<typeof TestOut>;

export function artifactPath(outDir: string, name: keyof typeof ARTIFACTS): string {
  return join(outDir, ARTIFACTS[name]);
}

/** UTC date used to group a night's work; the report converts to the user's zone. */
export function nightOf(now: number, tz: string): string {
  // A "night" is labelled by the local date at which it started: before noon belongs to yesterday.
  const local = new Date(now + offsetMs(now, tz));
  if (local.getUTCHours() < 12) local.setUTCDate(local.getUTCDate() - 1);
  return local.toISOString().slice(0, 10);
}

function offsetMs(now: number, tz: string): number {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const parts = Object.fromEntries(f.formatToParts(new Date(now)).map((p) => [p.type, p.value]));
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
  return asUtc - Math.floor(now / 1000) * 1000;
}
