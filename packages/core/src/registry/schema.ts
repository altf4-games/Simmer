import { z } from 'zod';
import { isValidTimeZone } from '../time.ts';

export const Confidence = z.enum(['high', 'medium', 'low']);
export type Confidence = z.infer<typeof Confidence>;

export const ProviderKind = z.enum(['free_api', 'paid_api', 'agent_subscription']);
export type ProviderKind = z.infer<typeof ProviderKind>;

export const Tier = z.enum(['planner', 'implementer', 'fixer']);
export type Tier = z.infer<typeof Tier>;

/** Names of limits Simmer understands. The unit and default window follow from the name. */
export const LimitName = z.enum([
  'rpm',
  'rpd',
  'tpm',
  'tpd',
  'requests_per_month',
  'neurons_per_day',
]);
export type LimitName = z.infer<typeof LimitName>;

const resetRule = z.string().refine(
  (s) => {
    if (['continuous', 'rolling', 'rolling_or_unknown', 'monthly', 'one_time'].includes(s))
      return true;
    const m = /^(fixed_daily|monthly):(.+)$/.exec(s);
    return m !== null && isValidTimeZone(m[2] ?? '');
  },
  {
    message:
      'reset must be continuous | rolling | rolling_or_unknown | one_time | monthly[:<IANA tz>] | fixed_daily:<IANA tz>',
  },
);

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');

export const Verified = z.object({
  date: isoDate,
  source: z.string().min(1),
  confidence: Confidence,
});

export const Price = z.object({
  input: z.number().nonnegative(),
  output: z.number().nonnegative(),
  verified: Verified.optional(),
});
export type Price = z.infer<typeof Price>;

export const ModelEntry = z.object({
  id: z.string().min(1),
  context_tokens: z.number().int().positive().nullable().default(null),
  max_output_tokens: z.number().int().positive().nullable().default(null),
  tiers: z.array(Tier).default(['implementer']),
  /**
   * Relative coding strength, 1 (weak) to 5 (strong). A prior used by the escalation ladder's
   * "stronger model" rung until the bake-off measures passes per 100K tokens.
   */
  strength: z.number().int().min(1).max(5).default(3),
  limits: z.partialRecord(LimitName, z.number().nonnegative()).default({}),
  reset: z.partialRecord(LimitName, resetRule).default({}),
  /** USD per million tokens. `null` means unknown: paid routing refuses unknown prices. */
  price_usd_per_mtok: Price.nullable().default(null),
  routable: z.boolean().default(true),
  /**
   * Extra request fields for this model, from an allowlist (a user registry must not be able to
   * add tools, change the model or turn on streaming). Example: Groq's gpt-oss models accept
   * reasoning_effort, and at the default they can spend the whole output budget thinking.
   */
  request_params: z
    .partialRecord(
      z.enum(['reasoning_effort', 'reasoning_format', 'top_p']),
      z.union([z.string(), z.number()]),
    )
    .default({}),
  notes: z.string().optional(),
});
export type ModelEntry = z.infer<typeof ModelEntry>;

export const HeaderStyle = z.enum(['openai', 'anthropic', 'none']);

export const Signals = z.object({
  header_style: HeaderStyle.default('none'),
  /**
   * What the unsuffixed `x-ratelimit-*-requests` / `x-ratelimit-*-tokens` headers measure.
   * Groq: requests = per day, tokens = per minute. OpenAI convention: both per minute.
   */
  remaining_requests_is: LimitName.optional(),
  remaining_tokens_is: LimitName.optional(),
  exhausted_http: z.array(z.number().int()).default([429]),
  removed_http: z.array(z.number().int()).default([402, 403, 404]),
  /** Optional usage endpoint the ledger polls once per tick. */
  usage_endpoint: z.enum(['openrouter_key']).optional(),
});
export type Signals = z.infer<typeof Signals>;

export const DataTerms = z.object({
  trains_on_inputs: z.enum(['yes', 'no', 'no_without_permission', 'depends', 'unknown']),
  confidence: Confidence,
  note: z.string().optional(),
});
export type DataTerms = z.infer<typeof DataTerms>;

export const ProviderEntry = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9_-]*$/, 'lowercase id: letters, digits, - and _'),
    name: z.string().min(1),
    kind: ProviderKind,
    compat: z.enum(['openai', 'anthropic', 'claude_code_cli']),
    /** HTTPS only: the key travels in a header. Plain HTTP is allowed to this machine. */
    base_url: z
      .string()
      .url()
      .refine(
        (u) => /^https:\/\/|^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?:[:/]|$)/i.test(u),
        'must start with https:// (http:// only for localhost)',
      )
      .nullable()
      .default(null),
    /** Name of the secret / env var that holds the key. Never the key itself. */
    key_env: z
      .string()
      .regex(/^[A-Z][A-Z0-9_]*$/)
      .nullable()
      .default(null),
    scope: z.enum(['org', 'project', 'key', 'account', 'ip']),
    verified: Verified,
    routable: z.boolean().default(true),
    reset: z.partialRecord(LimitName, resetRule).default({}),
    signals: Signals.default({
      header_style: 'none',
      exhausted_http: [429],
      removed_http: [402, 403, 404],
    }),
    data_terms: DataTerms,
    trial: z
      .object({
        credit_usd: z.number().positive(),
        expires_after_days: z.number().int().positive(),
      })
      .optional(),
    models: z.array(ModelEntry).default([]),
    notes: z.string().optional(),
  })
  .superRefine((p, ctx) => {
    if (p.compat !== 'claude_code_cli' && p.base_url === null) {
      ctx.addIssue({
        code: 'custom',
        message: 'base_url is required for API providers',
        path: ['base_url'],
      });
    }
    if (p.compat !== 'claude_code_cli' && p.key_env === null) {
      ctx.addIssue({
        code: 'custom',
        message: 'key_env is required for API providers',
        path: ['key_env'],
      });
    }
    const seen = new Set<string>();
    p.models.forEach((m, i) => {
      if (seen.has(m.id)) {
        ctx.addIssue({
          code: 'custom',
          message: `duplicate model id ${m.id}`,
          path: ['models', i, 'id'],
        });
      }
      seen.add(m.id);
    });
  });
export type ProviderEntry = z.infer<typeof ProviderEntry>;

export const Registry = z.array(ProviderEntry).superRefine((ps, ctx) => {
  const seen = new Set<string>();
  ps.forEach((p, i) => {
    if (seen.has(p.id))
      ctx.addIssue({ code: 'custom', message: `duplicate provider id ${p.id}`, path: [i, 'id'] });
    seen.add(p.id);
  });
});
export type Registry = z.infer<typeof Registry>;
