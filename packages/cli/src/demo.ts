/**
 * A demo repository in the middle of a night: four stories passed, one failing, one parked, quota
 * partly used, a wait in progress. Used by tests and by `pnpm --filter simmer-cli demo <dir>` for
 * trying the dashboard and taking screenshots. Not part of the published bundle.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  emptyLedger,
  emptyState,
  findModel,
  parseRegistry,
  recordHttp,
  SHIPPED_REGISTRY,
} from '@simmer/core';
import { saveState } from '@simmer/actions';

export function buildDemo(dir: string, now = Date.now()): string {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const git = (cwd: string, ...a: string[]) =>
    execFileSync('git', a, { cwd, stdio: 'pipe' }).toString();
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 'demo@example.invalid');
  git(dir, 'config', 'user.name', 'demo');
  mkdirSync(join(dir, 'simmer'));
  writeFileSync(
    join(dir, 'simmer/config.yml'),
    'policy: free_only\nschedule:\n  timezone: Asia/Kolkata\n  night_starts: "22:00"\n  stop_before: "07:00"\n',
  );
  writeFileSync(join(dir, 'README.md'), '# habit tracker\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-qm', 'init');
  const state = join(dir, 'simmer-build/state');
  git(dir, 'worktree', 'add', '-q', '--detach', state);
  git(state, 'checkout', '-q', '--orphan', 'simmer/state');
  git(state, 'rm', '-rqf', '.');
  git(dir, 'branch', 'simmer/work');

  const at = (minsAgo: number) => new Date(now - minsAgo * 60_000).toISOString();
  const att = (
    model: string,
    result: 'pass' | 'fail' | 'malformed' | 'blocked',
    minsAgo: number,
    rung = 'first',
    extra = {},
  ) => ({
    run: `r${Math.round(minsAgo)}`,
    model,
    rung,
    tokens_in: 7000 + (Math.round(minsAgo * 13) % 3000),
    tokens_out: 1800 + (Math.round(minsAgo * 7) % 900),
    usd: 0,
    result,
    tests_failed:
      result === 'fail'
        ? ['tests/acceptance/streaks.test.ts > counts a streak across midnight']
        : [],
    failure_excerpt:
      result === 'fail'
        ? 'AssertionError: expected 1 to be 2\n  at streaks.test.ts:31:24\n- Expected  2\n+ Received  1'
        : null,
    commit: result === 'pass' ? (0x1a2b3c4 + minsAgo * 7919).toString(16).padStart(7, '0') : null,
    at: at(minsAgo),
    ...extra,
  });
  const S = (
    id: string,
    title: string,
    status: string,
    attempts: unknown[],
    o: Record<string, unknown> = {},
  ) => ({
    id,
    title,
    description: '',
    depends_on: [],
    acceptance: [`tests/acceptance/${id.toLowerCase()}.test.ts`],
    size_class: 'S',
    status,
    attempts,
    parent: null,
    park_reason: null,
    retry_from: 0,
    touches: [],
    ...o,
  });
  const G = 'groq/openai/gpt-oss-120b',
    g20 = 'groq/openai/gpt-oss-20b',
    GM = 'groq/qwen/qwen3.8-27b';
  const stories = {
    spec_hash: 'sha256:' + 'ab'.repeat(32),
    stories: [
      S('S01', 'Project skeleton and test harness', 'passed', [att(G, 'pass', 318)], {
        size_class: 'XS',
      }),
      S('S02', 'Habit model with validation', 'passed', [att(G, 'pass', 296)]),
      S(
        'S03',
        'SQLite storage in a temp directory',
        'passed',
        [att(g20, 'fail', 271), att(G, 'pass', 249, 'retry_same')],
        { depends_on: ['S02'] },
      ),
      S('S04', 'Check-ins: mark a habit done today', 'passed', [att(G, 'pass', 222)], {
        depends_on: ['S03'],
      }),
      S(
        'S05',
        'Streaks that survive time zones',
        'in_progress',
        [att(G, 'fail', 160), att(GM, 'fail', 64, 'retry_same')],
        {
          depends_on: ['S04'],
          size_class: 'M',
          acceptance: ['tests/acceptance/streaks.test.ts'],
          description:
            "A streak counts consecutive local days with a check-in. Days are computed in the habit owner's time zone, so a check-in at 23:50 and one at 00:10 the next day count as two days.",
        },
      ),
      S('S06', 'HTTP API: list, create, check in', 'pending', [], {
        depends_on: ['S04'],
        size_class: 'M',
      }),
      S(
        'S07',
        'Weekly summary as Markdown',
        'parked',
        [
          att(g20, 'malformed', 120),
          att(G, 'blocked', 96, 'retry_same'),
          att(G, 'blocked', 90, 'stronger_free'),
        ],
        {
          park_reason:
            'the model kept proposing changes outside the allowed paths or unknown packages',
        },
      ),
      S('S08', 'Export and import as JSON', 'pending', [], { depends_on: ['S03'] }),
      S('S09', 'Reminders at a chosen local time', 'pending', [], {
        depends_on: ['S05', 'S06'],
        size_class: 'L',
      }),
    ],
  };
  const reg = parseRegistry(SHIPPED_REGISTRY);
  const ledger = emptyLedger();
  const rng = () => 0.5;
  const groq = findModel(reg, G)!,
    groq20 = findModel(reg, g20)!,
    gem = findModel(reg, GM);
  let t = now - 330 * 60_000;
  for (let i = 0; i < 14; i++, t += 20 * 60_000) {
    recordHttp(
      ledger,
      { provider: groq.provider, model: groq.model },
      {
        status: 200,
        body: '{}',
        tokensUsed: 9800,
        headers: {
          'x-ratelimit-limit-requests': '1000',
          'x-ratelimit-remaining-requests': String(1000 - i - 1),
          'x-ratelimit-limit-tokens': '8000',
          'x-ratelimit-remaining-tokens': '7200',
          'x-ratelimit-reset-requests': '1m26s',
          'x-ratelimit-reset-tokens': '6s',
        },
      },
      t,
      rng,
    );
  }
  recordHttp(
    ledger,
    { provider: groq20.provider, model: groq20.model },
    {
      status: 429,
      body: '{"error":{"message":"Rate limit reached for model on tokens per day (TPD): Limit 200000, Used 199100"}}',
      headers: { 'retry-after': '2460' },
    },
    now - 3 * 60_000,
    rng,
  );
  if (gem)
    recordHttp(
      ledger,
      { provider: gem.provider, model: gem.model },
      { status: 200, body: '{}', tokensUsed: 11000, headers: {} },
      now - 64 * 60_000,
      rng,
    );
  const st = emptyState();
  st.started_at = at(330);
  st.last_tick_at = at(3);
  st.night_id = '2026-12-13';
  st.counters.ticks_total = 17;
  st.counters.ticks_tonight = 17;
  st.counters.nights = 1;
  st.next_wake = new Date(now + 22 * 60_000).toISOString();
  st.next_wake_reason =
    'every usable model is resting: gpt-oss-20b for its daily limit, the rest for a short backoff';
  st.pr_url = 'https://github.com/you/habit-tracker/pull/3';
  st.notes = [
    {
      at: at(90),
      level: 'action',
      text: 'S07 parked: the model kept proposing changes outside the allowed paths. Look at it with simmer story S07.',
    },
    {
      at: at(3),
      level: 'warn',
      text: 'groq/openai/gpt-oss-20b hit its daily token limit; Groq said to retry in 41 minutes.',
    },
  ];
  saveState(state, {
    stories: stories as never,
    ledger,
    state: st,
    progress: '# Progress notes\n',
  });
  git(state, 'add', '-A');
  git(state, 'commit', '-qm', 'demo state');
  return dir;
}
