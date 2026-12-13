/**
 * Bake-off runner (CLAUDE.md sections 7 and 13, Phase 8). Runs a brief end to end with one model,
 * through the same five tick stages the workflow uses, and writes a result row per run.
 *
 *   node --conditions=source bench/bakeoff.ts --brief bench/briefs/cli-wordcount \
 *        --model groq/openai/gpt-oss-20b --runs 3
 *
 * Uses real provider keys from the environment and spends real free-tier quota. Generated code is
 * tested in Docker; without Docker the run refuses unless --unsafe-no-sandbox is given, which runs
 * model-written code directly on this machine. Never run it in required CI.
 *
 * When every limit is exhausted the run stops and records it rather than waiting for a reset.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { stringify } from 'yaml';
import { parseRegistry, SHIPPED_REGISTRY, Stories } from '@simmer/core';
import { runGenerate, runPlan, runPrepare, runPublish, runTest } from '@simmer/actions';
import { type RunResult, score, toMarkdown } from './score.ts';

const { values } = parseArgs({
  options: {
    brief: { type: 'string' },
    model: { type: 'string', multiple: true },
    runs: { type: 'string', default: '3' },
    'max-ticks': { type: 'string', default: '30' },
    out: { type: 'string', default: 'bench/results' },
    'unsafe-no-sandbox': { type: 'boolean', default: false },
  },
});
if (!values.brief || !values.model?.length) {
  console.error(
    'usage: bakeoff.ts --brief <dir> --model <provider/model> [--model ...] [--runs 3]',
  );
  process.exit(2);
}

const gitEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: 'bench',
  GIT_AUTHOR_EMAIL: 'bench@localhost',
  GIT_COMMITTER_NAME: 'bench',
  GIT_COMMITTER_EMAIL: 'bench@localhost',
};
const sh = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, env: gitEnv, stdio: 'ignore' });

/** A registry override that leaves exactly one routable model: the one under test. */
function onlyModel(key: string): string {
  const reg = parseRegistry(SHIPPED_REGISTRY);
  const p = reg.find((x) => key.startsWith(`${x.id}/`));
  if (!p) throw new Error(`unknown provider in ${key}`);
  const modelId = key.slice(p.id.length + 1);
  if (!p.models.some((m) => m.id === modelId)) throw new Error(`unknown model ${key}`);
  const raw = (JSON.parse(JSON.stringify(reg)) as typeof reg).find((x) => x.id === p.id)!;
  raw.models = raw.models.map((m) => ({ ...m, routable: m.id === modelId }));
  raw.routable = true;
  return stringify([raw]);
}

async function oneRun(briefDir: string, model: string, run: number): Promise<RunResult> {
  const root = mkdtempSync(join(tmpdir(), 'simmer-bench-'));
  const cfg = join(root, 'main');
  const state = join(root, 'state');
  const work = join(root, 'work');
  const out = join(root, 'out');
  mkdirSync(join(cfg, 'simmer'), { recursive: true });
  const provider = model.split('/')[0]!;
  writeFileSync(
    join(cfg, 'simmer/config.yml'),
    stringify({
      policy: 'free_only',
      privacy: { private_code: false },
      providers: { enabled: [provider] },
      caps: { max_ticks_per_night: 1000 },
      schedule: { timezone: 'UTC', night_starts: '00:00', stop_before: '23:59' },
    }),
  );
  writeFileSync(join(cfg, 'simmer/providers.yml'), onlyModel(model));

  cpSync(join(briefDir, 'skeleton'), work, { recursive: true });
  sh(work, 'init', '-q', '-b', 'simmer/work');
  sh(work, 'add', '-A');
  sh(work, 'commit', '-qm', 'brief skeleton and acceptance tests');
  mkdirSync(state);
  sh(state, 'init', '-q', '-b', 'simmer/state');
  cpSync(join(briefDir, 'stories.json'), join(state, 'stories.json'));
  writeFileSync(
    join(state, 'spec.md'),
    `# ${(JSON.parse(readFileSync(join(briefDir, 'brief.json'), 'utf8')) as { title: string }).title}\n`,
  );
  sh(state, 'add', '-A');
  sh(state, 'commit', '-qm', 'stories');

  const env: NodeJS.ProcessEnv = { ...process.env };
  if (values['unsafe-no-sandbox']) env.SIMMER_UNSAFE_NO_SANDBOX = '1';
  const started = Date.now();
  let rateLimited = 0;
  for (let tick = 0; tick < Number(values['max-ticks']); tick++) {
    rmSync(out, { recursive: true, force: true });
    const now = Date.now();
    const d = runPlan({
      configDir: cfg,
      stateDir: state,
      outDir: out,
      env,
      now,
      runId: `bench-${run}-${tick}`,
    });
    if (d.kind === 'attempt') {
      await runGenerate({
        configDir: cfg,
        stateDir: state,
        workDir: work,
        outDir: out,
        key: env[d.key_env ?? ''] ?? '',
        now,
        env: { CLOUDFLARE_ACCOUNT_ID: env.CLOUDFLARE_ACCOUNT_ID },
      });
      const scratch = join(out, 'workspace');
      cpSync(work, scratch, { recursive: true, filter: (s) => !s.endsWith('/node_modules') });
      const prep = await runPrepare({ workDir: scratch, outDir: out, now });
      if (prep.verdict === 'ok')
        runTest({ configDir: cfg, stateDir: state, workDir: scratch, outDir: out, env });
    }
    await runPublish({
      configDir: cfg,
      stateDir: state,
      workDir: work,
      outDir: out,
      now: Date.now(),
      pushRemote: false,
      onContinue: () => undefined,
      keysPresent: [provider],
    });
    if (d.kind === 'sleep') rateLimited++;
    if (d.kind !== 'attempt' && d.kind !== 'split' && d.kind !== 'park') break;
  }
  const stories = Stories.parse(
    JSON.parse(readFileSync(join(state, 'stories.json'), 'utf8')),
  ).stories.filter((s) => s.status !== 'split');
  const attempts = stories.flatMap((s) => s.attempts);
  const result: RunResult = {
    brief: briefDir.split('/').pop()!,
    worker: 'thin',
    model,
    run,
    stories: stories.length,
    passed: stories.filter((s) => s.status === 'passed').length,
    firstTryPasses: stories.filter((s) => s.attempts[0]?.result === 'pass').length,
    attempts: attempts.filter((a) => a.result !== 'error').length,
    malformed: attempts.filter((a) => a.result === 'malformed').length,
    blocked: attempts.filter((a) => a.result === 'blocked').length,
    rateLimited: rateLimited + attempts.filter((a) => a.result === 'error').length,
    tokensIn: attempts.reduce((n, a) => n + a.tokens_in, 0),
    tokensOut: attempts.reduce((n, a) => n + a.tokens_out, 0),
    wallMs: Date.now() - started,
  };
  rmSync(root, { recursive: true, force: true });
  return result;
}

const results: RunResult[] = [];
for (const model of values.model) {
  for (let i = 1; i <= Number(values.runs); i++) {
    const r = await oneRun(resolve(values.brief), model, i);
    console.log(
      `${model} run ${i}: ${r.passed}/${r.stories} passed, ${r.tokensIn + r.tokensOut} tokens`,
    );
    results.push(r);
  }
}
mkdirSync(values.out!, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
writeFileSync(join(values.out!, `${stamp}.json`), JSON.stringify(results, null, 2));
console.log(`\n${toMarkdown(score(results))}`);
