import { z } from 'zod';
import { isValidTimeZone } from './time.ts';

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'expected HH:MM (24-hour)');
const tz = z.string().refine(isValidTimeZone, 'unknown IANA time zone');
const usd = z.number().nonnegative();

export const Policy = z.enum(['free_only', 'free_first', 'paid_first', 'paid_only']);
export type Policy = z.infer<typeof Policy>;

export const Config = z
  .object({
    /** Who pays. `free_only` never calls a paid API or a subscription. */
    policy: Policy.default('free_only'),
    /** When every free tier is exhausted: wait for resets, or pay if paying is allowed. */
    wait_vs_pay: z.enum(['wait', 'pay_if_cheaper']).default('wait'),
    budget: z
      .object({
        per_attempt_usd: usd.default(0),
        per_story_usd: usd.default(0),
        per_night_usd: usd.default(0),
        total_usd: usd.default(0),
        /** Fraction of any budget at which Simmer stops and notifies. */
        stop_at_fraction: z.number().gt(0).lte(1).default(0.8),
      })
      .default({
        per_attempt_usd: 0,
        per_story_usd: 0,
        per_night_usd: 0,
        total_usd: 0,
        stop_at_fraction: 0.8,
      }),
    caps: z
      .object({
        max_attempts_per_story: z.number().int().positive().default(6),
        max_tokens_per_story: z.number().int().positive().default(400_000),
        max_tick_minutes: z.number().int().positive().max(300).default(20),
        max_total_retries: z.number().int().positive().default(300),
        max_ticks_per_night: z.number().int().positive().default(80),
        max_nights: z.number().int().positive().default(14),
        max_open_prs: z.number().int().positive().default(1),
        max_output_tokens: z.number().int().positive().default(8_000),
        max_split_depth: z.number().int().min(0).max(3).default(1),
      })
      .default({
        max_attempts_per_story: 6,
        max_tokens_per_story: 400_000,
        max_tick_minutes: 20,
        max_total_retries: 300,
        max_ticks_per_night: 80,
        max_nights: 14,
        max_open_prs: 1,
        max_output_tokens: 8_000,
        max_split_depth: 1,
      }),
    schedule: z
      .object({
        timezone: tz.default('Asia/Kolkata'),
        /** A "night" starts at this local time; the morning report closes it. */
        night_starts: hhmm.default('22:00'),
        /** Stop starting new work at this local time (protects the user's morning quota). */
        stop_before: hhmm.default('07:00'),
      })
      .default({ timezone: 'Asia/Kolkata', night_starts: '22:00', stop_before: '07:00' }),
    claude: z
      .object({
        /** off | local (your machine, mode B) | actions (subscription token in CI, mode C). */
        mode: z.enum(['off', 'local', 'actions']).default('off'),
        /** Set only by `--i-accept-the-risk`; mode C refuses to start without it. */
        accept_actions_risk: z.boolean().default(false),
        /** Local hours when subscription mode may run, e.g. ["00:00", "06:00"]. */
        quiet_hours: z.tuple([hhmm, hhmm]).default(['00:00', '06:00']),
        min_version: z
          .string()
          .regex(/^\d+\.\d+\.\d+$/)
          .default('2.1.128'),
        max_iterations_per_night: z.number().int().positive().default(20),
      })
      .default({
        mode: 'off',
        accept_actions_risk: false,
        quiet_hours: ['00:00', '06:00'],
        min_version: '2.1.128',
        max_iterations_per_night: 20,
      }),
    privacy: z
      .object({
        /** Treat the code as private: never route it to providers that may train on inputs. */
        private_code: z.boolean().default(false),
      })
      .default({ private_code: false }),
    providers: z
      .object({
        /** Provider ids to use. Empty means every routable provider with a key present. */
        enabled: z.array(z.string()).default([]),
      })
      .default({ enabled: [] }),
    notify: z
      .object({
        relay_url: z.string().url().nullable().default(null),
        /** Names of repo secrets, never the values. */
        push_topic_secret: z.string().default('SIMMER_PUSH_TOPIC'),
        ntfy_topic_secret: z.string().default('SIMMER_NTFY_TOPIC'),
        discord_webhook_secret: z.string().default('SIMMER_DISCORD_WEBHOOK'),
      })
      .default({
        relay_url: null,
        push_topic_secret: 'SIMMER_PUSH_TOPIC',
        ntfy_topic_secret: 'SIMMER_NTFY_TOPIC',
        discord_webhook_secret: 'SIMMER_DISCORD_WEBHOOK',
      }),
  })
  .superRefine((c, ctx) => {
    const paid = c.policy !== 'free_only';
    const budgetSet = c.budget.per_night_usd > 0 && c.budget.total_usd > 0;
    if (paid && c.claude.mode === 'off' && !budgetSet) {
      ctx.addIssue({
        code: 'custom',
        path: ['budget'],
        message: `policy ${c.policy} spends money: set budget.per_night_usd and budget.total_usd (hard caps) first`,
      });
    }
    if (c.claude.mode === 'actions' && !c.claude.accept_actions_risk) {
      ctx.addIssue({
        code: 'custom',
        path: ['claude', 'mode'],
        message:
          'claude.mode "actions" (a subscription token inside CI) also needs accept_actions_risk, set with --i-accept-the-risk',
      });
    }
    if (c.claude.mode !== 'off' && c.policy === 'free_only') {
      ctx.addIssue({
        code: 'custom',
        path: ['claude', 'mode'],
        message:
          'claude.mode is set but policy is free_only, which never uses a subscription; choose free_first, paid_first or paid_only',
      });
    }
  });
export type Config = z.infer<typeof Config>;

export function defaultConfig(): Config {
  return Config.parse({});
}
