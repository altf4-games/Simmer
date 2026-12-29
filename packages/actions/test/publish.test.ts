import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BRAND, Ledger, State, Stories } from '@simmer/core';
import { type PublishInput, runPublish } from '../src/index.ts';

const T0 = Date.parse('2026-12-13T17:00:00Z');

function setup(decision: object, generate: object | null, config = 'policy: free_only\n') {
  const root = mkdtempSync(join(tmpdir(), 'simmer-publish-'));
  const dir = (n: string) => {
    const p = join(root, n);
    mkdirSync(p, { recursive: true });
    return p;
  };
  const git = (cwd: string, ...a: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd });
  const d = { config: dir('main'), state: dir('state'), work: dir('work'), out: dir('out') };
  mkdirSync(join(d.config, BRAND.configDir));
  writeFileSync(join(d.config, BRAND.configDir, 'config.yml'), config);
  for (const [p, b] of [
    [d.state, BRAND.stateBranch],
    [d.work, BRAND.workBranch],
  ] as const) {
    git(p, 'init', '-q', '-b', b);
    git(p, 'commit', '-q', '--allow-empty', '-m', 'init');
  }
  const stories = Stories.parse({
    spec_hash: `sha256:${'a'.repeat(64)}`,
    stories: [
      { id: 'S01', title: 'A', size_class: 'S', acceptance: ['tests/acceptance/a.test.ts'] },
    ],
  });
  writeFileSync(join(d.state, 'stories.json'), JSON.stringify(stories));
  const base = { run_id: 'r1', night: '2026-12-13', decided_at: new Date(T0).toISOString() };
  writeFileSync(join(d.out, 'decision.json'), JSON.stringify({ ...base, ...decision }));
  if (generate)
    writeFileSync(
      join(d.out, 'generate.json'),
      JSON.stringify({
        run_id: 'r1',
        story: 'S01',
        model: 'groq/openai/gpt-oss-20b',
        rung: 'first',
        refused: null,
        status: 200,
        headers: {},
        body_excerpt: '',
        text: null,
        usage: null,
        usd: 0,
        reservation: null,
        error: null,
        prompt_tokens: 5000,
        included_files: [],
        at: base.decided_at,
        ...generate,
      }),
    );
  const json = (f: string) => JSON.parse(readFileSync(join(d.state, f), 'utf8')) as unknown;
  return {
    run: (over: Partial<PublishInput> = {}) =>
      runPublish({
        configDir: d.config,
        stateDir: d.state,
        workDir: d.work,
        outDir: d.out,
        now: T0,
        rng: () => 0.5,
        keysPresent: ['groq'],
        ...over,
      }),
    read: () => ({
      state: State.parse(json('state.json')),
      ledger: Ledger.parse(json('ledger.json')),
      story: Stories.parse(json('stories.json')).stories[0]!,
    }),
  };
}

const attempt = { kind: 'attempt', story: 'S01', model: 'groq/openai/gpt-oss-20b', rung: 'first' };

describe('publish: failures do not loop or use up a story', () => {
  it('no connection: the model rests, the attempt is a wait with no tokens', async () => {
    const t = setup(attempt, { status: 0, error: 'request failed: ENOTFOUND' });
    await t.run();
    const { ledger, story } = t.read();
    expect(Date.parse(ledger.rows[0]!.exhausted_until!)).toBeGreaterThan(T0);
    expect(story.attempts[0]).toMatchObject({ error_kind: 'wait', tokens_in: 0 });
  });
  it('a model that times out counts towards the caps', async () => {
    const t = setup(attempt, { status: 0, error: 'request failed: timeout', timed_out: true });
    await t.run();
    expect(t.read().story.attempts[0]).toMatchObject({ error_kind: 'rejected' });
  });
  it('a ledger refusal is remembered until its reset', async () => {
    const until = new Date(T0 + 120_000).toISOString();
    const t = setup(attempt, { status: 0, refused: 'ledger refuses x', refused_until: until });
    await t.run();
    expect(t.read().ledger.rows[0]!.exhausted_until).toBe(until);
    expect(t.read().story.attempts[0]!.error_kind).toBe('wait');
  });
  it('a rejected key tells the user which secret to check', async () => {
    const t = setup(attempt, { status: 401 });
    await t.run();
    expect(t.read().state.notes.some((n) => /GROQ_API_KEY/.test(n.text))).toBe(true);
  });
  it('a crashed generate job waits 15 minutes instead of retrying at once', async () => {
    const t = setup(attempt, null);
    expect(await t.run()).toMatchObject({ continue: false });
    expect(t.read().state.next_wake).toBe(new Date(T0 + 15 * 60_000).toISOString());
  });
  it('OpenRouter: one readout covers every free model of the account', async () => {
    const model = 'openrouter/nvidia/nemotron-3.5-lightning:free';
    const t = setup(
      { ...attempt, model },
      { model, daily_requests: { used: 50, limit: 50, remaining: 0 } },
    );
    await t.run();
    const rows = t.read().ledger.rows.filter((r) => r.provider === 'openrouter');
    expect(rows.length).toBeGreaterThan(1);
    expect(rows.every((r) => r.header_readouts.rpd?.remaining === 0)).toBe(true);
  });
});

describe('publish: the user hears about it', () => {
  const github = (status: number) => ({
    token: 't',
    repo: 'o/r',
    fetchImpl: (async () => new Response('{}', { status })) as typeof fetch,
  });
  it('a refused dispatch is reported, not claimed as sent', async () => {
    const t = setup({ kind: 'park', story: 'S01', reason: 'x' }, null);
    const r = await t.run({ github: github(422) });
    expect(r).toMatchObject({ continue: false, summary: expect.stringMatching(/could not start/) });
    expect(t.read().state.notes.some((n) => /did not accept/.test(n.text))).toBe(true);
  });
  it('a pull request that cannot be opened keeps the state and says what to turn on', async () => {
    const t = setup({ kind: 'done' }, null);
    const boom = (async () => {
      throw new Error('network');
    }) as typeof fetch;
    await t.run({ github: { token: 't', repo: 'o/r', fetchImpl: boom } });
    expect(t.read().state.notes.some((n) => /Allow GitHub Actions/.test(n.text))).toBe(true);
  });
  it('80% of a money cap: one notice, once', async () => {
    const model = 'anthropic/claude-sonnet-5-6';
    const t = setup(
      { ...attempt, model },
      { model, status: 400, usd: 0.85, reservation: 'res-1' },
      'policy: paid_only\nbudget: { per_night_usd: 1, total_usd: 10, per_story_usd: 1 }\n',
    );
    const sent: string[] = [];
    const input = {
      channels: { ntfyTopic: 'topic' },
      fetchImpl: (async (_u: string, i: RequestInit) => {
        sent.push(String(i.body));
        return new Response('{}');
      }) as unknown as typeof fetch,
    };
    expect(await t.run(input)).toMatchObject({ notified: 'ntfy' });
    await t.run(input);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatch(/\$0\.85 tonight, 85% of the \$1\.00 cap/);
  });
});
