import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { Ledger, State, Stories } from '@simmer/core';
import { runGenerate, runPlan, runPrepare, runPublish, runTest } from '../src/index.ts';

const MONOREPO_NODE_MODULES = new URL('../../../node_modules', import.meta.url).pathname;
const T0 = Date.parse('2026-12-13T17:00:00Z'); // 22:30 IST

function sh(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@t',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@t',
    },
  }).trim();
}

function write(path: string, text: string): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, text);
}

interface Dirs {
  root: string;
  config: string;
  state: string;
  work: string;
  out: string;
}

function setup(): Dirs {
  const root = mkdtempSync(join(tmpdir(), 'simmer-e2e-'));
  const d: Dirs = {
    root,
    config: join(root, 'main'),
    state: join(root, 'state'),
    work: join(root, 'work'),
    out: join(root, 'out'),
  };
  for (const p of Object.values(d)) mkdirSync(p, { recursive: true });

  // Default branch: config only.
  write(
    join(d.config, 'simmer/config.yml'),
    'policy: free_only\nprivacy: { private_code: false }\nschedule: { timezone: Asia/Kolkata }\n',
  );

  // Work branch: a tiny project with one frozen acceptance test.
  sh(d.work, 'init', '-q', '-b', 'simmer/work');
  write(
    join(d.work, 'package.json'),
    JSON.stringify({ name: 'demo', type: 'module', private: true }, null, 2) + '\n',
  );
  write(join(d.work, '.gitignore'), 'node_modules\n.simmer-test-results.json\n');
  write(
    join(d.work, 'tests/acceptance/add.test.ts'),
    "import { expect, test } from 'vitest';\nimport { add } from '../../src/add';\ntest('adds', () => expect(add(2, 3)).toBe(5));\n",
  );
  sh(d.work, 'add', '-A');
  sh(d.work, 'commit', '-qm', 'acceptance tests');
  symlinkSync(MONOREPO_NODE_MODULES, join(d.work, 'node_modules'));

  // State branch.
  sh(d.state, 'init', '-q', '-b', 'simmer/state');
  const stories = Stories.parse({
    spec_hash: 'sha256:' + 'a'.repeat(64),
    stories: [
      {
        id: 'S01',
        title: 'Add numbers',
        acceptance: ['tests/acceptance/add.test.ts'],
        size_class: 'XS',
        touches: ['src/add.ts'],
      },
    ],
  });
  write(join(d.state, 'stories.json'), JSON.stringify(stories, null, 2));
  write(join(d.state, 'spec.md'), '# Demo\n');
  sh(d.state, 'add', '-A');
  sh(d.state, 'commit', '-qm', 'init');
  return d;
}

const GROQ_HEADERS = {
  'x-ratelimit-limit-requests': '1000',
  'x-ratelimit-limit-tokens': '8000',
  'x-ratelimit-remaining-requests': '999',
  'x-ratelimit-remaining-tokens': '6000',
  'x-ratelimit-reset-requests': '1m26.4s',
  'x-ratelimit-reset-tokens': '15s',
};

function fakeProvider(
  content: string,
  status = 200,
  headers: Record<string, string> = GROQ_HEADERS,
): { fetch: typeof fetch; calls: { url: string; auth: string | null; body: string }[] } {
  const calls: { url: string; auth: string | null; body: string }[] = [];
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    const h = new Headers(init?.headers);
    calls.push({ url: String(url), auth: h.get('authorization'), body: String(init?.body ?? '') });
    const body =
      status === 200
        ? JSON.stringify({
            choices: [{ message: { content }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 900, completion_tokens: 120, total_tokens: 1020 },
          })
        : content;
    return new Response(body, {
      status,
      headers: { 'content-type': 'application/json', ...headers },
    });
  }) as typeof fetch;
  return { fetch: f, calls };
}

const GOOD = `Here you go.

NEW FILE: src/add.ts
<<<<<<< CONTENT
export function add(a: number, b: number): number {
  return a + b;
}
>>>>>>> END
`;

async function tick(
  d: Dirs,
  provider: ReturnType<typeof fakeProvider>,
  now: number,
  runId: string,
) {
  const env = { GROQ_API_KEY: 'gsk_fake_for_tests_only_000000000000' };
  const decision = runPlan({
    configDir: d.config,
    stateDir: d.state,
    outDir: d.out,
    env,
    now,
    runId,
  });
  if (decision.kind !== 'attempt') {
    const pub = await runPublish({
      configDir: d.config,
      stateDir: d.state,
      workDir: d.work,
      outDir: d.out,
      now,
      rng: () => 0.5,
      keysPresent: ['groq'],
    });
    return { decision, pub };
  }
  const gen = await runGenerate({
    configDir: d.config,
    stateDir: d.state,
    workDir: d.work,
    outDir: d.out,
    key: env.GROQ_API_KEY,
    now,
    fetchImpl: provider.fetch,
  });
  // Prepare and test run on a disposable copy in real workflows; here the work checkout is reset
  // after the tick by publish's re-validation path, so use a copy.
  const scratch = join(d.root, `scratch-${runId}`);
  execFileSync('cp', ['-a', d.work, scratch]);
  const prep = await runPrepare({ workDir: scratch, outDir: d.out, now, skipInstall: true });
  const test = runTest({
    configDir: d.config,
    stateDir: d.state,
    workDir: scratch,
    outDir: d.out,
    env: { ...process.env, SIMMER_UNSAFE_NO_SANDBOX: '1' },
    timeoutMs: 120_000,
  });
  const pub = await runPublish({
    configDir: d.config,
    stateDir: d.state,
    workDir: d.work,
    outDir: d.out,
    now,
    rng: () => 0.5,
    keysPresent: ['groq'],
  });
  return { decision, gen, prep, test, pub };
}

const readState = (d: Dirs) => ({
  stories: Stories.parse(JSON.parse(readFileSync(join(d.state, 'stories.json'), 'utf8'))),
  ledger: Ledger.parse(JSON.parse(readFileSync(join(d.state, 'ledger.json'), 'utf8'))),
  state: State.parse(JSON.parse(readFileSync(join(d.state, 'state.json'), 'utf8'))),
});

describe('one tick end to end', () => {
  let d: Dirs;
  beforeEach(() => {
    d = setup();
  });

  it('plan -> generate -> prepare -> test -> publish: story passes and is checkpointed', async () => {
    const p = fakeProvider(GOOD);
    const r = await tick(d, p, T0, 'r1');
    expect(r.decision).toMatchObject({ kind: 'attempt', story: 'S01', key_env: 'GROQ_API_KEY' });
    expect(r.decision.max_output! + r.decision.max_prompt!).toBeLessThanOrEqual(8000);
    // The key went only into the Authorization header of the provider call.
    expect(p.calls).toHaveLength(1);
    expect(p.calls[0]!.url).toBe('https://api.groq.com/openai/v1/chat/completions');
    expect(p.calls[0]!.auth).toBe('Bearer gsk_fake_for_tests_only_000000000000');
    expect(p.calls[0]!.body).not.toContain('gsk_fake');
    expect(readFileSync(join(d.out, 'generate.json'), 'utf8')).not.toContain('gsk_fake');
    expect(r.prep).toMatchObject({ verdict: 'ok', changed: ['src/add.ts'] });
    expect(r.test).toMatchObject({ ran: true, passed: true });
    expect(r.pub).toMatchObject({ continue: true });

    const s = readState(d);
    expect(s.stories.stories[0]).toMatchObject({ status: 'passed' });
    expect(s.stories.stories[0]!.attempts[0]).toMatchObject({
      result: 'pass',
      model: 'groq/openai/gpt-oss-120b',
      tokens_in: 900,
      tokens_out: 120,
    });
    // Checkpoint commit on the work branch.
    expect(sh(d.work, 'log', '-1', '--format=%s')).toBe('S01: Add numbers');
    expect(readFileSync(join(d.work, 'src/add.ts'), 'utf8')).toContain('a + b');
    // Ledger learned from the headers.
    const row = s.ledger.rows.find((x) => x.model === 'openai/gpt-oss-120b')!;
    expect(row.header_readouts.rpd?.remaining).toBe(999);
    expect(row.limits_seen.tpm?.size).toBe(8000);
    // State committed, report written.
    expect(sh(d.state, 'log', '-1', '--format=%s')).toMatch(/^state: S01 passed/);
    expect(readFileSync(join(d.state, 'REPORT.md'), 'utf8')).toMatch(/1 of 1 stories pass/);
    expect(s.state.eta_history).toHaveLength(1);

    // Next tick: nothing left.
    const r2 = await tick(d, p, T0 + 300_000, 'r2');
    expect(r2.decision.kind).toBe('done');
  }, 120_000);

  // Seen in a rehearsal on this repository: its own logo made every story fail for ever.
  it("the user's own uncredited images do not fail a story, but new or credited ones do", async () => {
    write(join(d.work, 'docs/logo.svg'), '<svg/>');
    sh(d.work, 'add', '-A');
    sh(d.work, 'commit', '-qm', 'logo');
    const icon = 'NEW FILE: public/icon.svg\n<<<<<<< CONTENT\n<svg/>\n>>>>>>> END\n';
    const added = await tick(d, fakeProvider(GOOD + icon), T0, 'r1');
    expect(added.pub.summary).toMatch(/CREDITS\.md check failed/);
    const why = readState(d).stories.stories[0]!.attempts[0]!.failure_excerpt;
    expect(why).toContain('public/icon.svg');
    expect(why).not.toContain('docs/logo.svg');

    const ok = await tick(d, fakeProvider(GOOD), T0 + 300_000, 'r2');
    expect(ok.pub.summary).toMatch(/S01 passed/);
  }, 120_000);

  it('a story cannot drop the credit of an image that had one', async () => {
    write(join(d.work, 'public/a.png'), 'x');
    write(
      join(d.work, 'CREDITS.md'),
      '| File | Title | Licence | Source |\n| --- | --- | --- | --- |\n| public/a.png | A | CC0 | https://example.org/a |\n',
    );
    sh(d.work, 'add', '-A');
    sh(d.work, 'commit', '-qm', 'image');
    const drop = 'NEW FILE: CREDITS.md\n<<<<<<< CONTENT\n# Credits\n>>>>>>> END\n';
    const r = await tick(d, fakeProvider(GOOD + drop), T0, 'r1');
    expect(r.pub.summary).toMatch(/CREDITS\.md check failed/);
  }, 60_000);

  it('a patch that writes .github/ is blocked, logged and never committed', async () => {
    const evil = 'NEW FILE: .github/workflows/x.yml\n<<<<<<< CONTENT\non: push\n>>>>>>> END\n';
    const r = await tick(d, fakeProvider(evil), T0, 'r1');
    expect(r.prep?.verdict).toBe('blocked');
    expect(r.test?.ran).toBe(false);
    const s = readState(d);
    expect(s.stories.stories[0]!.attempts[0]).toMatchObject({ result: 'blocked' });
    expect(s.state.notes.some((n) => /blocked edit/.test(n.text))).toBe(true);
    expect(sh(d.work, 'log', '--format=%s')).toBe('acceptance tests');
  }, 60_000);

  it('failing code is recorded with test output and the next tick retries the same model', async () => {
    const wrong = GOOD.replace('a + b', 'a - b');
    const r = await tick(d, fakeProvider(wrong), T0, 'r1');
    expect(r.test).toMatchObject({ ran: true, passed: false });
    const s = readState(d);
    expect(s.stories.stories[0]).toMatchObject({ status: 'in_progress' });
    expect(s.stories.stories[0]!.attempts[0]!.failure_excerpt).toMatch(
      /expected -1 to be 5|AssertionError/,
    );
    const next = runPlan({
      configDir: d.config,
      stateDir: d.state,
      outDir: d.out,
      env: { GROQ_API_KEY: 'x' },
      now: T0 + 120_000,
      runId: 'r2',
    });
    expect(next).toMatchObject({
      kind: 'attempt',
      rung: 'retry_same',
      model: 'groq/openai/gpt-oss-120b',
      feed_failure: true,
    });
  }, 120_000);

  it('a PARK answer is recorded, runs no tests, and the next rung sees the reason', async () => {
    const r = await tick(
      d,
      fakeProvider('PARK: the test imports ../../src/add but adding is forbidden here'),
      T0,
      'r1',
    );
    expect(r.prep).toMatchObject({ verdict: 'park' });
    expect(r.test).toMatchObject({ ran: false });
    const s = readState(d);
    expect(s.stories.stories[0]!.attempts[0]).toMatchObject({ result: 'parked' });
    expect(s.stories.stories[0]!.status).not.toBe('parked'); // one model is not enough
    expect(s.state.notes.at(-1)!.text).toMatch(/says it cannot be done/);
    const next = runPlan({
      configDir: d.config,
      stateDir: d.state,
      outDir: d.out,
      env: { GROQ_API_KEY: 'x' },
      now: T0 + 120_000,
      runId: 'r2',
    });
    expect(next).toMatchObject({ kind: 'attempt', feed_failure: true });
  }, 120_000);

  it('a patch that special-cases the test input is rejected with feedback, not tested', async () => {
    const cheat = GOOD.replace('a + b', 'a === 2 && b === 3 ? 5 : 0').replace('add(', 'add(');
    const r = await tick(d, fakeProvider(cheat), T0, 'r1');
    // The test's literals are 2, 3 and 5: too short to be distinctive, so this is not flagged.
    expect(r.prep?.verdict).toBe('ok');
    const runner = GOOD.replace(
      'return a + b;',
      'if (process.env.VITEST) return 5;\n  return a + b;',
    );
    const d2 = setup();
    const r2 = await tick(d2, fakeProvider(runner), T0, 'r1');
    expect(r2.prep).toMatchObject({ verdict: 'malformed' });
    expect(r2.prep!.problems[0]).toMatch(/detects the test runner/);
    expect(r2.test).toMatchObject({ ran: false });
    expect(readState(d2).stories.stories[0]!.attempts[0]!.failure_excerpt).toMatch(
      /general behaviour/,
    );
  }, 120_000);

  it('a 429 does not count as an attempt and the chain sleeps until the reset', async () => {
    const p = fakeProvider('{"error":{"message":"Rate limit reached"}}', 429, {
      'retry-after': '900',
    });
    // Exhaust every Groq model once so the plan has to wait.
    for (const runId of ['r1', 'r2', 'r3']) await tick(d, p, T0, runId);
    const s = readState(d);
    expect(s.stories.stories[0]!.attempts.every((a) => a.result === 'error')).toBe(true);
    const plan = runPlan({
      configDir: d.config,
      stateDir: d.state,
      outDir: d.out,
      env: { GROQ_API_KEY: 'x' },
      now: T0 + 1000,
      runId: 'r4',
    });
    expect(plan).toMatchObject({ kind: 'sleep', until: new Date(T0 + 900_000).toISOString() });
    const pub = await runPublish({
      configDir: d.config,
      stateDir: d.state,
      workDir: d.work,
      outDir: d.out,
      now: T0 + 1000,
      keysPresent: ['groq'],
    });
    expect(pub.continue).toBe(false);
    expect(readState(d).state.next_wake).toBe(new Date(T0 + 900_000).toISOString());
    // A tick before next_wake exits immediately.
    expect(
      runPlan({
        configDir: d.config,
        stateDir: d.state,
        outDir: d.out,
        env: { GROQ_API_KEY: 'x' },
        now: T0 + 2000,
        runId: 'r5',
      }).kind,
    ).toBe('sleep');
  }, 60_000);

  it('the kill switch stops the chain', async () => {
    const st = State.parse({ kill_switch: { stopped: true, reason: 'simmer stop', at: null } });
    writeFileSync(join(d.state, 'state.json'), JSON.stringify(st));
    const plan = runPlan({
      configDir: d.config,
      stateDir: d.state,
      outDir: d.out,
      env: { GROQ_API_KEY: 'x' },
      now: T0,
      runId: 'r1',
    });
    expect(plan).toMatchObject({ kind: 'stopped', reason: 'stopped: simmer stop' });
  });

  it('a corrupted state file fails clearly', () => {
    writeFileSync(join(d.state, 'ledger.json'), '{"rows": [{"provider": 1}]}');
    expect(() =>
      runPlan({
        configDir: d.config,
        stateDir: d.state,
        outDir: d.out,
        env: {},
        now: T0,
        runId: 'r1',
      }),
    ).toThrow(/ledger\.json is not valid[\s\S]*restore it from git history/);
  });
});
